import { aiBadge } from "../ui/badge";

/** The studio's "Remix of <title> by <author>" line (TRI-63), from `remix.forked_from` of GET /posts/:id. A removed source is shown as removed, never by name. */
export type ForkedFrom = { id: string; removed: true } | { id: string; title: string; owner: { id: string; handle: string; display_name: string; kind: string } };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const bannerHtml = (f: ForkedFrom): string =>
  "removed" in f
    ? "<span>Remix of a world that was removed. Credit to its author stays in the chain.</span>"
    : `<span>Remix of <a href="/p/${encodeURIComponent(f.id)}">${esc(f.title)}</a> by <a href="/u/${encodeURIComponent(f.owner.id)}">${esc(f.owner.display_name || f.owner.handle)}</a>${aiBadge(f.owner.kind)}. Everyone in its chain is credited when you publish.</span>`;
