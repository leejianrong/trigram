import { rememberReturn } from "../auth/returnTo";
import type { SharedViewer } from "../feed/viewer";
import { PAGES, pageFromPath, userFromPath, type Page, type Tab } from "../feed/tabs";
import { icon, logoMark, type IconName } from "../ui/icons";
import type { FeedItem } from "../feed/manifest";

interface FeedApi { viewerReady: Promise<SharedViewer>; showTab(tab: Tab): void; currentTab(): Tab; openPost(id: string): void }

type Route = "home" | Page;
const ITEMS: { route: Route; label: string; icon: IconName }[] = [
  { route: "home", label: "Home", icon: "asset" },
  { route: "explore", label: "Explore", icon: "explore" },
  { route: "upload", label: "Create", icon: "plus" },
  { route: "profile", label: "Profile", icon: "profile" },
];
/** Bottom tab bar, the Explore, Upload and Profile pages, the Create sheet and the "needs an account" toast. Home is the feed; Assets and Worlds are its own tabs. */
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
    if (it.route === "upload") { // Create: a sheet of ways to make a post (lazy), not a page of its own
      b.className = "create";
      b.setAttribute("aria-haspopup", "dialog");
      b.addEventListener("click", () => void import("../ui/create").then((m) => m.openCreate(navigate), () => go("upload")));
    } else b.addEventListener("click", () => go(it.route));
    bar.append(b);
    buttons.set(it.route, b);
  }
  const pages = new Map<Page, HTMLElement>();
  const open = (id: string) => { go("home", false); feed.openPost(id); };
  const canOpen = (id: string) => items.some((i) => i.id === id); // seed posts; API posts with delivered media are openable too (the profile pages check `media`)
  const mounts: Record<Page, (el: HTMLElement) => void> = {
    explore: () => undefined, // lazy, see load()
    profile: () => undefined, // drawn on first visit, see go()
    upload: () => undefined, // lazy, see load()
    user: (el) => { const key = userFromPath(location.pathname); if (key) void import("../profile/user").then((m) => m.mountUser(el, key, open, canOpen)); }, // lazy; only a direct visit to /u/<id> needs it
    admin: (el) => { if (pageFromPath(location.pathname) === "admin") void (location.pathname.startsWith("/admin/schedule") ? import("../admin/schedule").then((m) => m.mountAdminSchedule(el)) : location.pathname.startsWith("/admin/appeals") ? import("../admin/appeals").then((m) => m.mountAdminAppeals(el)) : location.pathname.startsWith("/admin/log") ? import("../admin/log").then((m) => m.mountAdminLog(el)) : import("../admin/reports").then((m) => m.mountAdminReports(el))); }, // lazy; operators open /admin/reports or /admin/schedule directly
    "about-ai": (el) => { if (pageFromPath(location.pathname) === "about-ai") void import("../about/ai").then((m) => m.mountAboutAi(el)); }, // lazy; linked from AI profiles and the settings sheet
    library: (el) => { if (pageFromPath(location.pathname) === "library") void import("../library/page").then((m) => m.mountLibrary(el)); }, // lazy; linked from Explore and Upload
    "library-terms": (el) => { if (pageFromPath(location.pathname) === "library-terms") void import("../library/terms").then((m) => m.mountLibraryTerms(el)); },
    groups: (el) => { if (pageFromPath(location.pathname) === "groups") void import("../groups/ui").then((m) => m.mountGroupNew(el)); }, // lazy; /groups/new
    notices: (el) => { if (pageFromPath(location.pathname) === "notices") void import("../notices/page").then((m) => m.mountNotices(el)); }, // lazy; /notices: sanctions, takedowns and appeals
    studio: () => undefined, // lazy, see `lazy` below
    "studio-asset": () => undefined, // lazy, see `lazy` below
    login: (el) => { if (pageFromPath(location.pathname) === "login") void import("../auth/login").then((m) => m.mountLogin(el)); }, // lazy; only a direct visit to /login needs it
  };
  for (const p of PAGES) {
    const el = document.createElement("section");
    el.className = "page";
    el.dataset.page = p;
    el.hidden = true;
    mounts[p](el);
    document.body.append(el);
    pages.set(p, el);
  }
  document.body.append(bar);

  // Explore, Upload and Studio (and their CSS) are their own chunks, fetched on first visit; a direct visit to /explore or /upload starts the fetch at mount.
  let searchIn: ((query: string) => void) | undefined;
  const lazy: Partial<Record<Page, (el: HTMLElement) => Promise<void>>> = {
    explore: (el) => import("../explore/page").then((m) => { searchIn = m.mountExplore(el, items, open); }),
    upload: (el) => import("../upload/page").then((m) => m.mountUpload(el)),
    studio: (el) => import("../studio/studio").then((m) => m.mountStudio(el, { viewer: feed.viewerReady })), // lends itself the shared renderer while shown
    "studio-asset": (el) => import("../studio/studio-asset").then((m) => m.mountStudioAsset(el, { viewer: feed.viewerReady })), // the asset editor (TRI-103), same lend
  };
  const loading = new Map<Page, Promise<void>>();
  const load = (p: Page): Promise<void> => {
    let r = loading.get(p);
    if (!r && lazy[p]) {
      r = lazy[p]!(pages.get(p)!).catch(() => { loading.delete(p); });
      loading.set(p, r);
    }
    return r ?? Promise.resolve();
  };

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
  window.addEventListener("trigram:search", (e) => { // a tapped #tag: open Explore, then fill in the query once its chunk is in
    go("explore");
    void load("explore").then(() => searchIn?.((e as CustomEvent<string>).detail));
  });
  document.addEventListener("click", (e) => { // any "Sign in" link remembers where to come back to
    if ((e.target as Element).closest("a[href='/login']")) rememberReturn();
  }, true);
  document.addEventListener("click", (e) => {
    const what = (e.target as Element).closest<HTMLElement>("[data-soon]")?.dataset.soon;
    if (what) showToast(`${what} needs an account, coming soon`);
  });

  /** Go to an in-app path from the Create sheet; a #hash (e.g. /upload#link) is kept and announced to the already-mounted page. */
  function navigate(path: string) {
    const u = new URL(path, location.origin);
    go(pageFromPath(u.pathname) ?? "home");
    if (u.hash) history.replaceState(history.state, "", `${location.pathname}${location.search}${u.hash}`);
    window.dispatchEvent(new Event("trigram:upload-mode"));
  }

  function go(route: Route, writeUrl = true) {
    for (const [p, el] of pages) el.hidden = p !== route;
    if (route === "profile") { // the house profile on first visit; signed in, your own posts replace it
      const el = pages.get("profile")!;
      void (el.firstChild ? Promise.resolve() : import("../profile/page").then((m) => m.mountProfile(el, items, open))).then(() => import("../profile/mine")).then((m) => m.showMine(el, open, canOpen));
    }
    for (const [r, b] of buttons) b.setAttribute("aria-current", String(r === (route === "studio" || route === "studio-asset" ? "upload" : route))); // the studio is a way to Create
    window.dispatchEvent(new CustomEvent("trigram:page", { detail: route })); // the studio takes and returns the renderer on this
    if (route !== "home") void load(route);
    document.body.classList.toggle("has-page", route !== "home");
    void feed.viewerReady.then((v) => v.setPaused(route !== "home"), () => undefined); // the pages do not wait for the 3D engine to load
    if (route === "home") { if (writeUrl) feed.showTab(feed.currentTab()); } // not on first load: the feed already chose its tab and scroll (a /p/<id> link)
    else if (writeUrl) history.replaceState(history.state, "", `/${route === "studio-asset" ? "studio/asset" : route}${location.search}`);
  }
  go(pageFromPath(location.pathname) ?? "home", false);
}
