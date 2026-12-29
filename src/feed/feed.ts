import { activate, deactivate, failed, initial, loaded, type Item } from "./itemState";
import type { FeedItem } from "./manifest";
import { SharedViewer } from "./viewer";
import { icon } from "../ui/icons";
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

/** Right-hand action column. Without accounts these only explain themselves (see shell.ts toast). */
const actions = () =>
  [["like", "Like", "Liking"], ["comment", "Comment", "Commenting"], ["save", "Save", "Saving"], ["share", "Share", "Sharing"], ["more", "More", "More options"]]
    .map(([name, label, soon]) => `<button type="button" class="action" aria-label="${label}" data-soon="${soon}">${icon(name as Parameters<typeof icon>[0])}</button>`)
    .join("");

export function mountFeed(root: HTMLElement, items: FeedItem[]): { viewer: SharedViewer; slots: Slot[]; loads: LoadRecord[]; firstPosterMs: () => number | null; enterActive: () => boolean; leaveActive: () => void; reveal: (el: HTMLElement) => void; showTab: (tab: Tab) => void; currentTab: () => Tab } {
  const loads: LoadRecord[] = [];
  let firstPoster: number | null = null;
  const viewer = new SharedViewer();
  const slots: Slot[] = items.map((data) => {
    const el = document.createElement("section");
    el.className = "slot";
    el.dataset.id = data.id;
    el.dataset.kind = data.kind;
    el.dataset.state = "poster";
    el.innerHTML = `<img class="poster" alt="" decoding="async"><div class="meta"><div class="byline"><span class="avatar"></span><b class="author"></b><button class="btn secondary follow" type="button" data-soon="Following">Follow</button></div><p class="title"></p><p class="license"></p></div><div class="actions">${actions()}</div>${data.kind === "world" ? `<button class="enter" type="button">Enter</button><button class="exit" type="button" aria-label="Exit world">Exit</button>` : ""}`;
    const img = el.querySelector("img") as HTMLImageElement;
    img.alt = data.title;
    img.loading = "lazy";
    img.addEventListener("load", () => { firstPoster ??= performance.now(); }, { once: true });
    img.src = data.posterUrl;
    (el.querySelector(".title") as HTMLElement).textContent = data.title;
    (el.querySelector(".author") as HTMLElement).textContent = data.author;
    (el.querySelector(".avatar") as HTMLElement).textContent = data.author.slice(0, 1).toUpperCase();
    (el.querySelector(".license") as HTMLElement).textContent = `${data.kind} · ${data.license}`;
    root.append(el);
    return { data, el, item: initial(), abort: null };
  });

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
    history.pushState({ entered: s.data.id }, "");
  };
  const leave = () => {
    if (!entered) return;
    delete entered.el.dataset.entered;
    root.classList.remove("locked");
    nav.hidden = false;
    document.body.classList.remove("immersive");
    viewer.setEntered(false);
    entered = null;
  };
  for (const s of slots) {
    s.el.querySelector(".enter")?.addEventListener("click", () => enter(s));
    s.el.querySelector(".exit")?.addEventListener("click", () => { if (!entered) return; leave(); history.back(); });
  }
  window.addEventListener("popstate", leave);

  // Assets and Worlds are separate tabs over the same slots: the other tab's slots are hidden, and each tab remembers its scroll position.
  let tab: Tab = tabFromPath(location.pathname);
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
    if (writeUrl) history.replaceState(history.state, "", pathForTab(tab) + location.search);
  }
  showTab(tab, !pageFromPath(location.pathname));
  /** Bring a slot's tab forward so it can be scrolled to. */
  const reveal = (el: HTMLElement) => {
    const s = slots.find((x) => x.el === el);
    if (s?.el.hidden) showTab(tabForKind(s.data.kind));
  };

  // Desktop: Up/Down (and k/j) move between the posts of the current tab. Inside a world the same keys fly the camera.
  document.addEventListener("keydown", (e) => {
    const step = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 }[e.key];
    if (!step || entered || e.metaKey || e.ctrlKey || e.altKey || document.body.classList.contains("has-page")) return;
    if ((e.target as Element).closest("input, textarea, select, [contenteditable]")) return;
    const shown = slots.filter((s) => !s.el.hidden);
    const here = shown.findIndex((s) => s.el.getBoundingClientRect().top > -root.clientHeight / 2);
    const next = shown[Math.max(0, Math.min(shown.length - 1, (here < 0 ? 0 : here) + step))];
    e.preventDefault();
    next?.el.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  });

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

  let active: Slot | null = null;
  async function setActive(next: Slot) {
    if (active === next || entered) return;
    if (active) {
      active.abort?.abort();
      set(active, deactivate(active.item));
    }
    viewer.clear();
    active = next;
    const started = activate(next.item);
    set(next, started);
    viewer.attach(next.el);
    next.abort = new AbortController();
    const t0 = performance.now();
    try {
      await viewer.show(next.data, next.abort.signal);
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
  const enterActive = () => {
    if (!active || active.data.kind !== "world") return false;
    enter(active);
    return entered === active;
  };
  const leaveActive = () => { if (entered) { leave(); history.back(); } };
  return { viewer, slots, loads, firstPosterMs: () => firstPoster, enterActive, leaveActive, reveal, showTab: (t: Tab) => showTab(t), currentTab: () => tab };
}
