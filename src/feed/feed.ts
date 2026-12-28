import { activate, deactivate, failed, initial, loaded, type Item } from "./itemState";
import type { FeedItem } from "./manifest";
import { SharedViewer } from "./viewer";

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

export function mountFeed(root: HTMLElement, items: FeedItem[]): { viewer: SharedViewer; slots: Slot[]; loads: LoadRecord[]; firstPosterMs: () => number | null; enterActive: () => boolean; leaveActive: () => void } {
  const loads: LoadRecord[] = [];
  let firstPoster: number | null = null;
  const viewer = new SharedViewer();
  const slots: Slot[] = items.map((data) => {
    const el = document.createElement("section");
    el.className = "slot";
    el.dataset.id = data.id;
    el.dataset.state = "poster";
    el.innerHTML = `<img class="poster" alt="" decoding="async"><div class="meta"><b></b><span></span></div>${data.kind === "world" ? `<button class="enter" type="button">Enter</button><button class="exit" type="button" aria-label="Exit world">Exit</button>` : ""}`;
    const img = el.querySelector("img") as HTMLImageElement;
    img.alt = data.title;
    img.loading = "lazy";
    img.addEventListener("load", () => { firstPoster ??= performance.now(); }, { once: true });
    img.src = data.posterUrl;
    (el.querySelector("b") as HTMLElement).textContent = data.title;
    (el.querySelector("span") as HTMLElement).textContent = `${data.kind} · ${data.license} · ${data.author}`;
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
    viewer.setEntered(true);
    history.pushState({ entered: s.data.id }, "");
  };
  const leave = () => {
    if (!entered) return;
    delete entered.el.dataset.entered;
    root.classList.remove("locked");
    viewer.setEntered(false);
    entered = null;
  };
  for (const s of slots) {
    s.el.querySelector(".enter")?.addEventListener("click", () => enter(s));
    s.el.querySelector(".exit")?.addEventListener("click", () => { if (!entered) return; leave(); history.back(); });
  }
  window.addEventListener("popstate", leave);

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
  return { viewer, slots, loads, firstPosterMs: () => firstPoster, enterActive, leaveActive };
}
