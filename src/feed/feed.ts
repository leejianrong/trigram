import { activate, deactivate, failed, initial, loaded, type Item } from "./itemState";
import { sourceHost, type FeedItem } from "./manifest";
import type { SharedViewer } from "./viewer";
import { icon } from "../ui/icons";
import { aiBadge } from "../ui/badge";
import { sound } from "./sound";
import { postIdFromPath, postUrl } from "../share";
import { pageFromPath, pathForTab, tabForKind, tabFromPath, TABS, type Tab } from "./tabs";

interface Slot {
  data: FeedItem;
  el: HTMLElement;
  item: Item;
  abort: AbortController | null;
}

export interface LoadRecord {
  id: string;
  format: FeedItem["format"];
  bytes: number;
  /** Activation to interactive: fetch + parse + GPU upload. */
  ms: number;
}

/** Right-hand action column. Like and Comment call the API; the rest only explain themselves without accounts (see shell.ts toast). */
const actions = () =>
  [["like", "Like", ""], ["comment", "Comment", ""], ["save", "Save", "Saving"], ["share", "Share", ""], ["more", "More", "More options"]]
    .map(([name, label, soon]) => `<button type="button" class="action" aria-label="${label}"${soon ? ` data-soon="${soon}"` : ""}>${icon(name as Parameters<typeof icon>[0])}</button>`)
    .join("");

/** What this session knows about a post's like: `server` is the last confirmed value, `liked` what the button shows. Counts are unknown until the API has answered once. */
interface LikeState { server: boolean; liked: boolean; count: number | null; busy: boolean }

const toast = (message: string) => window.dispatchEvent(new CustomEvent("trigram:toast", { detail: message }));

/** Share the post's permalink: the phone's share sheet where there is one, otherwise copy it. */
async function sharePost(item: FeedItem): Promise<void> {
  const url = postUrl(location.origin, item.id);
  try {
    if (navigator.share) await navigator.share({ title: item.title, url });
    else {
      await navigator.clipboard.writeText(url);
      toast("Link copied");
    }
  } catch (e) {
    if ((e as Error).name !== "AbortError") toast("Could not share the link");
  }
}

/**
 * `loadViewer` brings in the 3D engine (three.js + Spark, about 1 MB gzipped). It starts after the first poster has loaded (or 800 ms),
 * so the poster path is just the small app shell, the manifest and one image.
 */
export function mountFeed(root: HTMLElement, items: FeedItem[], loadViewer: () => Promise<SharedViewer>): { viewerReady: Promise<SharedViewer>; slots: Slot[]; loads: LoadRecord[]; firstPosterMs: () => number | null; enterActive: () => boolean; leaveActive: () => void; reveal: (el: HTMLElement) => void; showTab: (tab: Tab) => void; currentTab: () => Tab; openPost: (id: string, keepUrl?: boolean) => boolean; addItems: (more: FeedItem[], at: number) => Slot[]; removeItems: (pred: (d: FeedItem) => boolean) => number; watch: (cb: (item: FeedItem) => void) => void } {
  const loads: LoadRecord[] = [];
  let firstPoster: number | null = null;
  let viewer!: SharedViewer;
  let viewerUp = false;
  let startEngine!: () => void;
  const viewerReady = new Promise<SharedViewer>((resolve, reject) => {
    let started = false;
    startEngine = () => {
      if (started) return;
      started = true;
      loadViewer().then((v) => { viewer = v; viewerUp = true; resolve(v); }, reject);
    };
  });
  viewerReady.catch(() => {}); // failures surface per item (setActive), not as an unhandled rejection
  setTimeout(() => startEngine(), 800);
  const likes = new Map<string, LikeState>();
  const slots: Slot[] = [];
  const makeSlot = (data: FeedItem): Slot => {
    const el = document.createElement("section");
    el.className = "slot";
    el.dataset.id = data.id;
    el.dataset.kind = data.kind;
    el.dataset.state = "poster";
    el.innerHTML = `<img class="poster" alt="" decoding="async"><div class="meta"><div class="byline"><span class="avatar"></span><b class="author"></b><button class="btn secondary follow" type="button" data-soon="Following">Follow</button></div><p class="title"></p><p class="license"></p></div>${data.kind === "world" ? `<button class="enter" type="button">Enter</button><button class="exit" type="button" aria-label="Exit world">Exit</button>` : ""}`;
    const img = el.querySelector("img") as HTMLImageElement;
    img.alt = data.title;
    img.loading = "lazy";
    img.addEventListener("load", () => { firstPoster ??= performance.now(); startEngine(); }, { once: true });
    img.src = data.posterUrl;
    (el.querySelector(".title") as HTMLElement).textContent = data.title;
    (el.querySelector(".author") as HTMLElement).textContent = data.author;
    (el.querySelector(".avatar") as HTMLElement).innerHTML = `<img src="/avatar.svg" alt="" />`;
    const lic = el.querySelector(".license") as HTMLElement;
    if (data.credit) {
      lic.append(`${data.kind} by ${data.credit.by}`);
      const host = data.credit.source && sourceHost(data.credit.source);
      if (host) { const a = document.createElement("a"); a.href = data.credit.source!; a.target = "_blank"; a.rel = "noopener noreferrer"; a.textContent = host; lic.append(" · ", a); }
      lic.append(` · ${data.license}`);
    } else lic.textContent = `${data.kind} · ${data.license}`;
    if (data.api) likes.set(data.id, { server: data.api.liked === true, liked: data.api.liked === true, count: data.api.likes, busy: false }); // counts and liked come with the feed item
    return { data, el, item: initial(), abort: null };
  };
  for (const data of items) { const s = makeSlot(data); slots.push(s); root.append(s.el); }

  // A short controls hint when a world is entered; it fades by itself and goes away on exit.
  const showFlyHint = (el: HTMLElement) => {
    const hint = document.createElement("div");
    hint.className = "fly-hint";
    hint.setAttribute("role", "status");
    hint.innerHTML = matchMedia("(pointer: coarse)").matches
      ? "Joystick to move · drag to look · ▲ ▼ to rise and sink"
      : "<kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> move · <kbd>E</kbd> up · <kbd>Q</kbd> down · drag to look";
    if (viewer.tappable) hint.append(" · tap things to play");
    el.append(hint);
    // Goes away on the first key or touch, or after 12 s.
    const done = () => { clearTimeout(timer); el.removeEventListener("pointerdown", done); window.removeEventListener("keydown", done); hint.classList.add("fade"); setTimeout(() => hint.remove(), 700); };
    const timer = setTimeout(done, 12_000);
    el.addEventListener("pointerdown", done, { once: true });
    window.addEventListener("keydown", done, { once: true });
  };
  // Sound is off until the speaker button is pressed; that press also unlocks audio on phones.
  const paintSound = (b: HTMLButtonElement) => {
    const on = sound.enabled;
    b.innerHTML = icon(on ? "sound" : "mute");
    b.setAttribute("aria-label", on ? "Sound on" : "Sound off");
    b.setAttribute("aria-pressed", String(on));
  };
  // Built on Enter, not per slot, so the 200-post feed keeps its DOM budget.
  const showSoundButton = (el: HTMLElement) => {
    const b = document.createElement("button");
    b.className = "sound-btn";
    b.type = "button";
    paintSound(b);
    b.addEventListener("click", () => { sound.set(!sound.enabled); paintSound(b); });
    el.append(b);
  };
  const clearFlyHint = (el: HTMLElement) => { el.querySelector(".fly-hint")?.remove(); el.querySelector(".sound-btn")?.remove(); el.querySelector(".xr-btn")?.remove(); };

  // Entering locks the feed to this slot and gives the viewer full one-finger orbit. Exit (or Back) restores the feed.
  let entered: Slot | null = null;
  const enter = (s: Slot) => {
    if (entered || s !== active || s.item.state !== "live") return;
    entered = s;
    s.el.dataset.entered = "true";
    root.classList.add("locked");
    nav.hidden = true;
    document.body.classList.add("immersive");
    viewer.setEntered(true);
    showFlyHint(s.el);
    if (viewer.tappable) showSoundButton(s.el);
    if (location.search.includes("xr=1") && s.data.format !== "spz") void import("./xr").then((m) => m.mountXrButton(s.el, () => viewer.xrHost(), () => entered === s));
    history.pushState({ entered: s.data.id }, "");
  };
  const leave = () => {
    if (!entered) return;
    delete entered.el.dataset.entered;
    root.classList.remove("locked");
    nav.hidden = false;
    document.body.classList.remove("immersive");
    viewer.setEntered(false);
    clearFlyHint(entered.el);
    entered = null;
  };
  const wire = (s: Slot) => {
    s.el.querySelector(".enter")?.addEventListener("click", () => enter(s));
    s.el.querySelector(".exit")?.addEventListener("click", () => { if (!entered) return; leave(); history.back(); });
  };
  slots.forEach(wire);
  window.addEventListener("popstate", leave);

  // Assets and Worlds are separate tabs over the same slots: the other tab's slots are hidden, and each tab remembers its scroll position.
  const linked = slots.find((s) => s.data.id === postIdFromPath(location.pathname)); // opened from a /p/<id> link
  let tab: Tab = linked ? tabForKind(linked.data.kind) : tabFromPath(location.pathname);
  let syncPager: () => void = () => {};
  const scrollAt = new Map<Tab, number>();
  const nav = document.createElement("nav");
  nav.className = "tabs";
  nav.setAttribute("aria-label", "Feed");
  const empty = document.createElement("p");
  empty.className = "empty";
  empty.hidden = true;
  root.append(empty);
  const buttons = TABS.map((t) => {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.tab = t.id;
    b.textContent = t.label;
    b.addEventListener("click", () => showTab(t.id));
    nav.append(b);
    return b;
  });
  root.before(nav);
  function showTab(next: Tab, writeUrl = true) {
    if (entered) return;
    if (next !== tab) scrollAt.set(tab, root.scrollTop);
    tab = next;
    for (const s of slots) s.el.hidden = tabForKind(s.data.kind) !== tab;
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.tab === tab));
    const count = slots.filter((s) => !s.el.hidden).length;
    empty.hidden = count > 0;
    empty.textContent = `No ${tab} yet`;
    root.scrollTop = scrollAt.get(tab) ?? 0;
    syncPager();
    if (writeUrl) history.replaceState(history.state, "", pathForTab(tab) + location.search);
  }
  showTab(tab, !pageFromPath(location.pathname) && !linked);
  linked?.el.scrollIntoView({ block: "start" });
  /** Bring a slot's tab forward so it can be scrolled to. */
  const reveal = (el: HTMLElement) => {
    const s = slots.find((x) => x.el === el);
    if (s?.el.hidden) showTab(tabForKind(s.data.kind));
  };

  // Desktop: the arrow buttons beside the column, and Up/Down (or k/j), move between the posts of the current tab. Inside a world the keys fly the camera.
  const shownSlots = () => slots.filter((s) => !s.el.hidden);
  const indexHere = (shown: Slot[]) => Math.max(0, shown.findIndex((s) => s.el.getBoundingClientRect().top > -root.clientHeight / 2));
  const stepPost = (step: number) => {
    const shown = shownSlots();
    const next = shown[Math.max(0, Math.min(shown.length - 1, indexHere(shown) + step))];
    next?.el.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };
  document.addEventListener("keydown", (e) => {
    const step = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 }[e.key];
    if (!step || entered || e.metaKey || e.ctrlKey || e.altKey || document.body.classList.contains("has-page")) return;
    if ((e.target as Element).closest("input, textarea, select, [contenteditable]")) return;
    e.preventDefault();
    stepPost(step);
  });
  const pager = document.createElement("div");
  pager.className = "pager";
  const pagerButtons = ([["Previous post", "up", -1], ["Next post", "down", 1]] as const).map(([label, name, step]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("aria-label", label);
    b.innerHTML = icon(name);
    b.addEventListener("click", () => stepPost(step));
    pager.append(b);
    return b;
  });
  syncPager = () => {
    const shown = shownSlots(), i = indexHere(shown);
    const [prev, next] = pagerButtons as [HTMLButtonElement, HTMLButtonElement];
    prev.disabled = i <= 0;
    next.disabled = i >= shown.length - 1;
  };
  root.addEventListener("scroll", syncPager, { passive: true });
  root.after(pager);
  syncPager();

  const set = (s: Slot, item: Item) => {
    s.item = item;
    s.el.dataset.state = item.state;
  };
  const prefetched = new Set<string>();
  const prefetch = (s: Slot | undefined) => {
    if (!s || prefetched.has(s.data.url)) return;
    prefetched.add(s.data.url);
    void fetch(s.data.url, { priority: "low" } as RequestInit).then((r) => r.arrayBuffer()).catch(() => prefetched.delete(s.data.url));
  };

  // Caption, tags and the action column are built only for the active slot and its neighbours and removed elsewhere, so 200 posts keep the DOM budget.
  let lit: Slot[] = [];
  const paintLike = (s: Slot) => {
    const b = s.el.querySelector<HTMLElement>("[aria-label=Like]");
    const st = likes.get(s.data.id);
    if (!b || !st) return;
    b.setAttribute("aria-pressed", String(st.liked));
    b.querySelector(".count")?.remove();
    if (st.count !== null) b.insertAdjacentHTML("beforeend", `<span class="count">${st.count}</span>`);
  };
  /** The comment count (API posts; the feed answer carries it). Repainted when the comment sheet adds one. */
  const paintComments = (s: Slot) => {
    const b = s.el.querySelector<HTMLElement>("[aria-label=Comment]");
    if (!b || !s.data.api) return;
    b.querySelector(".count")?.remove();
    b.insertAdjacentHTML("beforeend", `<span class="count">${s.data.api.comments}</span>`);
  };
  // Optimistic: the heart flips at once. Taps while a request is out only change the wanted state; the loop sends the latest one, so a double tap ends as one request pair at most and one row on the server.
  const toggleLike = async (s: Slot) => {
    const st = likes.get(s.data.id) ?? { server: false, liked: false, count: null, busy: false };
    likes.set(s.data.id, st);
    st.liked = !st.liked;
    paintLike(s);
    if (st.busy) return;
    st.busy = true;
    try {
      const { sendLike } = await import("./social");
      while (st.liked !== st.server) {
        const r = await sendLike(s.data.id, st.liked);
        if (typeof r === "string") { st.liked = st.server; toast(r === "signin" ? "Sign in to like" : "Could not save your like"); break; }
        st.server = r.liked;
        st.count = r.likes;
      }
    } catch { st.liked = st.server; toast("Could not save your like"); }
    st.busy = false;
    paintLike(s);
  };
  const fillMeta = (s: Slot) => {
    const q = (c: string) => s.el.querySelector(c) as HTMLElement;
    q(".title").insertAdjacentHTML("afterend", `<p class="caption"></p><p class="tags">${s.data.tags.map((t) => `<button>#${t}</button>`).join("")}</p>`); // tags are normalised on the way in (parseTags)
    q(".caption").textContent = s.data.description;
    const rp = s.data.api?.repost; // a repost: the reposter above the original's credit, their quote under the caption; textContent only
    if (rp) {
      q(".byline").insertAdjacentHTML("beforebegin", `<p class="reposted">Reposted by <a></a>${aiBadge(rp.by.kind, rp.by.id)}</p>`);
      const a = q(".reposted a") as HTMLAnchorElement;
      a.href = `/u/${encodeURIComponent(rp.by.id)}`;
      a.textContent = `@${rp.by.handle || rp.by.name}`;
      if (rp.quote) { q(".caption").insertAdjacentHTML("afterend", `<p class="quote"></p>`); q(".quote").textContent = rp.quote; }
    }
    q(".tags").onclick = (e) => { const t = (e.target as HTMLElement).closest("button"); if (t) window.dispatchEvent(new CustomEvent("trigram:search", { detail: t.textContent })); };
    q(".meta").insertAdjacentHTML("afterend", `<div class="actions">${actions()}</div>`);
    q("[aria-label=Share]").addEventListener("click", () => void sharePost(s.data));
    q("[aria-label=Like]").addEventListener("click", () => void toggleLike(s));
    q("[aria-label=Comment]").addEventListener("click", () => void import("./comments").then((m) => m.openComments(s.data, () => { if (s.data.api) { s.data.api.comments += 1; paintComments(s); } }), () => toast("Could not open comments")));
    if (s.data.api) { // API posts only: seed posts have nothing to report or download
      const more = q("[aria-label='More']");
      more.removeAttribute("data-soon");
      more.addEventListener("click", () => void import("./postMenu").then((m) => m.openPostMenu(s.data, toast), () => toast("Could not open the menu")));
    }
    paintLike(s);
    paintComments(s);
  };

  let active: Slot | null = null;
  let onActive: ((item: FeedItem) => void) | undefined;
  async function setActive(next: Slot) {
    if (active === next || entered) return;
    if (active) {
      active.abort?.abort();
      set(active, deactivate(active.item));
    }
    active = next;
    onActive?.(next.data);
    const i = slots.indexOf(next);
    for (const s of lit) s.el.querySelectorAll(".caption, .tags, .actions, .reposted, .quote").forEach((n) => n.remove());
    lit = slots.slice(Math.max(i - 1, 0), i + 2);
    lit.forEach(fillMeta);
    const started = activate(next.item);
    set(next, started);
    next.abort = new AbortController();
    const signal = next.abort.signal;
    try {
      await viewerReady; // first scroll can beat the engine download; the item shows its spinner meanwhile
      if (signal.aborted) return;
      viewer.clear();
      viewer.attach(next.el);
      const t0 = performance.now();
      await viewer.show(next.data, signal);
      set(next, loaded(next.item, started.generation));
      loads.push({ id: next.data.id, format: next.data.format, bytes: next.data.bytes, ms: Math.round(performance.now() - t0) });
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        console.warn(`load failed for ${next.data.id}`, e);
        set(next, failed(next.item, started.generation));
      }
    }
    prefetch(slots[slots.indexOf(next) + 1]);
  }

  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) if (e.isIntersecting) void setActive(slots.find((s) => s.el === e.target) as Slot);
    },
    { root, threshold: 0.6 },
  );
  for (const s of slots) io.observe(s.el);
  /** Adds posts at position `at` (0 = before everything). Ids already in the feed are skipped. Same slot code as the seed, so the lazy DOM, single viewer and prefetch rules apply. */
  const addItems = (more: FeedItem[], at: number): Slot[] => {
    const fresh = more.filter((d) => !slots.some((s) => s.data.id === d.id)).map(makeSlot);
    if (!fresh.length) return [];
    const ref = slots[at]?.el ?? empty;
    const anchor = active?.el, top = anchor?.offsetTop ?? 0, atTop = root.scrollTop === 0;
    root.style.overflowAnchor = "none"; // the browser would otherwise keep the old first post in view (scroll anchoring and snap both do); positions are set below
    slots.splice(at, 0, ...fresh);
    ref.before(...fresh.map((s) => s.el));
    for (const s of fresh) { s.el.hidden = tabForKind(s.data.kind) !== tab; wire(s); io.observe(s.el); }
    if (at === 0 && anchor && !atTop) root.scrollTop += anchor.offsetTop - top; // someone has scrolled: keep what they are looking at in place
    else if (at === 0 && atTop) root.scrollTop = 0; // still at the top: show the new first post, not the one the snap point stayed on
    empty.hidden = shownSlots().length > 0;
    syncPager();
    return fresh;
  };
  /** Removes the slots whose item matches (the AI filter, TRI-87). Not while a world is entered. The viewer is released first when the active slot goes: its canvas lives inside that slot. */
  const removeItems = (pred: (d: FeedItem) => boolean): number => {
    if (entered) return 0;
    const gone = slots.filter((s) => pred(s.data));
    if (!gone.length) return 0;
    if (active && gone.includes(active)) {
      active.abort?.abort();
      if (viewerUp) viewer.clear();
      active = null;
    }
    for (const s of gone) { io.unobserve(s.el); s.el.remove(); slots.splice(slots.indexOf(s), 1); }
    lit = lit.filter((s) => !gone.includes(s));
    empty.hidden = shownSlots().length > 0;
    syncPager();
    return gone.length;
  };
  const enterActive = () => {
    if (!active || active.data.kind !== "world") return false;
    enter(active);
    return entered === active;
  };
  const leaveActive = () => { if (entered) { leave(); history.back(); } };
  return { viewerReady, slots, loads, firstPosterMs: () => firstPoster, enterActive, leaveActive, reveal, showTab: (t: Tab) => showTab(t), currentTab: () => tab,
    /** Show a post in the feed: its tab first, then scroll to it. False when the feed does not have it. `keepUrl` leaves the address alone (a /p/<id> link). */
    openPost: (id: string, keepUrl = false) => {
      const s = slots.find((x) => x.data.id === id);
      if (!s) return false;
      showTab(tabForKind(s.data.kind), !keepUrl);
      s.el.scrollIntoView({ block: "start" });
      return true;
    },
    addItems,
    removeItems,
    watch: (cb: (item: FeedItem) => void) => { onActive = cb; } };
}
