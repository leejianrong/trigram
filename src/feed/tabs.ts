export type Tab = "assets" | "worlds";
export const TABS: { id: Tab; label: string; kind: "asset" | "world" }[] = [
  { id: "assets", label: "Assets", kind: "asset" },
  { id: "worlds", label: "Worlds", kind: "world" },
];

/** The tab a URL path selects: /worlds is Worlds; everything else (/, /assets) is Assets. */
export function tabFromPath(pathname: string): Tab {
  return /^\/worlds(\/|$)/.test(pathname) ? "worlds" : "assets";
}

export type Page = "explore" | "upload" | "profile" | "login";
export const PAGES: Page[] = ["explore", "upload", "profile", "login"];

/** The non-feed page a URL path selects, or null for the feed (/, /assets, /worlds). */
export function pageFromPath(pathname: string): Page | null {
  return PAGES.find((p) => new RegExp(`^/${p}(/|$)`).test(pathname)) ?? null;
}

export const pathForTab = (tab: Tab): string => `/${tab}`;
export const tabForKind = (kind: "asset" | "world"): Tab => (kind === "world" ? "worlds" : "assets");
