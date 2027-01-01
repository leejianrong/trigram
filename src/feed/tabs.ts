export type Tab = "assets" | "worlds";
export const TABS: { id: Tab; label: string; kind: "asset" | "world" }[] = [
  { id: "assets", label: "Assets", kind: "asset" },
  { id: "worlds", label: "Worlds", kind: "world" },
];

/** The tab a URL path selects: /worlds is Worlds; everything else (/, /assets) is Assets. */
export function tabFromPath(pathname: string): Tab {
  return /^\/worlds(\/|$)/.test(pathname) ? "worlds" : "assets";
}

export type Page = "explore" | "upload" | "profile" | "login" | "user" | "admin" | "about-ai" | "library" | "library-terms" | "studio" | "studio-asset" | "groups" | "notices";
export const PAGES: Page[] = ["explore", "upload", "profile", "login", "user", "admin", "about-ai", "library", "library-terms", "studio", "studio-asset", "groups", "notices"];

/** /u/<handle-or-id> is a public profile; /g/<id> is the same page for a group (invite links use it). Returns the key, or null for any other path. */
export function userFromPath(pathname: string): string | null {
  const m = /^\/[ug]\/([^/]+)\/?$/.exec(pathname);
  return m ? decodeURIComponent(m[1]!) : null;
}

/** The non-feed page a URL path selects, or null for the feed (/, /assets, /worlds). */
export function pageFromPath(pathname: string): Page | null {
  if (userFromPath(pathname)) return "user";
  if (/^\/studio\/asset(\/|$)/.test(pathname)) return "studio-asset"; // the asset editor, before /studio/<world id>
  return PAGES.find((p) => new RegExp(`^/${p}(/|$)`).test(pathname)) ?? null;
}

export const pathForTab = (tab: Tab): string => `/${tab}`;
export const tabForKind = (kind: "asset" | "world"): Tab => (kind === "world" ? "worlds" : "assets");
