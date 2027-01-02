import type { FeedItem } from "../feed/manifest";

export type Filter = "all" | "asset" | "world";

/** What a post can be found by: its title, caption, tags, author, kind and licence. */
const haystack = (i: FeedItem) => `${i.title} ${i.description} ${i.tags.join(" ")} ${i.author} ${i.credit?.by ?? ""} ${i.kind} ${i.license}`.toLowerCase();

/** Every word of the query must appear somewhere. A leading # is ignored, so "#cozy" finds the tag. Earlier matches rank higher: title start, title word, title, tag, then author and the rest. Ties keep feed order. */
export function searchItems(items: FeedItem[], query: string, filter: Filter): FeedItem[] {
  const words = query.toLowerCase().replace(/#/g, " ").split(/\s+/).filter(Boolean);
  const pool = filter === "all" ? items : items.filter((i) => i.kind === filter);
  if (!words.length) return pool;
  const scored: [number, number, FeedItem][] = [];
  pool.forEach((item, index) => {
    const text = haystack(item);
    if (!words.every((w) => text.includes(w))) return;
    const title = item.title.toLowerCase();
    let score = 0;
    for (const w of words) {
      if (title.startsWith(w)) score += 4;
      else if (title.split(/[^a-z0-9]+/).includes(w)) score += 3;
      else if (title.includes(w)) score += 2;
      else if (item.tags.includes(w)) score += 2;
      else if (`${item.author} ${item.credit?.by ?? ""}`.toLowerCase().includes(w)) score += 1;
    }
    scored.push([score, index, item]);
  });
  return scored.sort((a, b) => b[0] - a[0] || a[1] - b[1]).map((s) => s[2]);
}

/** Seed matches first (they are ranked), then API posts the seed list does not hold. Ids are unique in the result. */
export function mergeResults(seed: FeedItem[], api: FeedItem[]): FeedItem[] {
  const seen = new Set(seed.map((i) => i.id));
  return [...seed, ...api.filter((i) => !seen.has(i.id) && seen.add(i.id))];
}
