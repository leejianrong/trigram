import type { SharedViewer } from "../feed/viewer";
import { pageFromPath, type Page, type Tab } from "../feed/tabs";
import { icon, logoMark, type IconName } from "../ui/icons";
import { mountUpload } from "../upload/page";
import { mountExplore } from "../explore/page";
import type { FeedItem } from "../feed/manifest";

interface FeedApi { viewer: SharedViewer; showTab(tab: Tab): void; currentTab(): Tab; openPost(id: string): void }

type Route = "home" | Page;
const ITEMS: { route: Route; label: string; icon: IconName }[] = [
  { route: "home", label: "Home", icon: "asset" },
  { route: "explore", label: "Explore", icon: "explore" },
  { route: "upload", label: "Upload", icon: "upload" },
  { route: "profile", label: "Profile", icon: "profile" },
];
const COMING: Record<Page, string> = {
  explore: "Search and trending posts are coming soon.",
  upload: "Uploading is coming soon.",
  profile: "Profiles arrive with accounts.",
};

/** Bottom tab bar, stub pages and the "needs an account" toast. Home is the feed; Assets and Worlds are its own tabs. */
export function mountShell(feed: FeedApi, items: FeedItem[] = []): void {
  const bar = document.createElement("nav");
  bar.className = "bar";
  bar.setAttribute("aria-label", "Main");
  const brand = document.createElement("div");
  brand.className = "brand";
  brand.innerHTML = `${logoMark(32)}<span class="label wordmark">Trigram</span>`;
  bar.append(brand);
  const buttons = new Map<Route, HTMLButtonElement>();
  for (const it of ITEMS) {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.route = it.route;
    b.setAttribute("aria-label", it.label);
    b.innerHTML = `${icon(it.icon)}<span class="label">${it.label}</span>`;
    b.addEventListener("click", () => go(it.route));
    bar.append(b);
    buttons.set(it.route, b);
  }
  const pages = new Map<Page, HTMLElement>();
  for (const p of Object.keys(COMING) as Page[]) {
    const el = document.createElement("section");
    el.className = "page";
    el.dataset.page = p;
    el.hidden = true;
    if (p === "explore") {
      mountExplore(el, items, (id) => { go("home", false); feed.openPost(id); });
      document.body.append(el);
      pages.set(p, el);
      continue;
    }
    if (p === "upload") {
      mountUpload(el);
      document.body.append(el);
      pages.set(p, el);
      continue;
    }
    const home = document.createElement("button");
    home.type = "button";
    home.className = "btn pill";
    home.textContent = "Back to feed";
    home.addEventListener("click", () => go("home"));
    const h = document.createElement("h1");
    h.textContent = p[0]!.toUpperCase() + p.slice(1);
    const msg = document.createElement("p");
    msg.textContent = COMING[p];
    el.append(h, msg, home);
    document.body.append(el);
    pages.set(p, el);
  }
  document.body.append(bar);
  const side = document.createElement("aside");
  side.className = "side";
  side.innerHTML = `<h2>Suggested</h2><p>Nobody to suggest yet</p>`;
  document.body.append(side);

  const toast = document.createElement("div");
  toast.className = "toast";
  toast.setAttribute("role", "status");
  toast.hidden = true;
  document.body.append(toast);
  let toastTimer = 0;
  const showToast = (message: string) => {
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (toast.hidden = true), 2200);
  };
  window.addEventListener("trigram:toast", (e) => showToast((e as CustomEvent<string>).detail));
  document.addEventListener("click", (e) => {
    const what = (e.target as Element).closest<HTMLElement>("[data-soon]")?.dataset.soon;
    if (what) showToast(`${what} needs an account, coming soon`);
  });

  function go(route: Route, writeUrl = true) {
    for (const [p, el] of pages) el.hidden = p !== route;
    for (const [r, b] of buttons) b.setAttribute("aria-current", String(r === route));
    document.body.classList.toggle("has-page", route !== "home");
    feed.viewer.setPaused(route !== "home");
    if (route === "home") { if (writeUrl) feed.showTab(feed.currentTab()); } // not on first load: the feed already chose its tab and scroll (a /p/<id> link)
    else if (writeUrl) history.replaceState(history.state, "", `/${route}${location.search}`);
  }
  go(pageFromPath(location.pathname) ?? "home", false);
}
