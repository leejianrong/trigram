export type Tab = "assets" | "worlds";
export const TABS: { id: Tab; label: string; kind: "asset" | "world" }[] = [
  { id: "assets", label: "Assets", kind: "asset" },
  { id: "worlds", label: "Worlds", kind: "world" },
];

/** The tab a URL path selects: /worlds is Worlds; everything else (/, /assets) is Assets. */
export function tabFromPath(pathname: string): Tab {
  return /^\/worlds(\/|$)/.test(pathname) ? "worlds" : "assets";
}

export const pathForTab = (tab: Tab): string => `/${tab}`;
export const tabForKind = (kind: "asset" | "world"): Tab => (kind === "world" ? "worlds" : "assets");
