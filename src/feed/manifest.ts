import { parseTags } from "./tags";

export type UpAxis = "+y" | "-y" | "+z";

/** Rotation (x, y, z, w) that turns a splat captured with this up axis into three.js's +Y-up world. */
export function upAxisQuaternion(up: UpAxis): [number, number, number, number] {
  const h = Math.SQRT1_2;
  if (up === "-y") return [1, 0, 0, 0]; // 180 degrees about X
  if (up === "+z") return [-h, 0, 0, h]; // -90 degrees about X
  return [0, 0, 0, 1];
}

export interface FeedItem {
  id: string;
  kind: "asset" | "world";
  title: string;
  /** The caption shown under the title. Empty when the post has none. */
  description: string;
  /** Normalised hashtags, at most 10. */
  tags: string[];
  format: "glb" | "glb-scene" | "spz";
  url: string;
  posterUrl: string;
  bytes: number;
  license: string;
  /** Who posted it. Until accounts exist, everything is posted by Trigram. */
  author: string;
  /** The original creator, when someone else made it. */
  credit?: { by: string; source?: string };
  upAxis: UpAxis;
  /** Set only for posts that come from the API (TRI-90): the account, and the counts and viewer state the feed answer carried. */
  api?: { ownerId: string; ownerHandle: string; ownerKind: "human" | "agent"; likes: number; comments: number; liked?: boolean; following: boolean; downloadAllowed: boolean;
    /** Reposts (TRI-62): the count, whether the viewer reposted (signed in only), and for a repost item who reposted it and their quote. The post itself, and its credit, stay the original's. */
    reposts: number; reposted?: boolean; /** Worlds (TRI-63): whether remixing is allowed, and how many remixes it has. */ remix?: boolean; remixes?: number; repost?: { by: { id: string; handle: string; name: string; kind: "human" | "agent" }; quote: string } };
}

/** The only account for now. */
export const HOUSE_ACCOUNT = "Trigram";

interface RawEntry {
  id: string;
  kind: "asset" | "world";
  title: string;
  description?: string;
  tags?: string[];
  format: FeedItem["format"];
  file: string;
  poster: string;
  bytes: number;
  license: string;
  /** In the manifest, the original creator. */
  author: string;
  source?: string;
  upAxis?: UpAxis;
}

export function parseManifest(raw: unknown, base: string): FeedItem[] {
  if (!Array.isArray(raw)) throw new Error("manifest must be an array");
  return raw.map((e: RawEntry) => {
    if (!e?.id || !e.file || !e.poster) throw new Error(`manifest entry incomplete: ${JSON.stringify(e)}`);
    return {
      id: e.id,
      kind: e.kind,
      title: e.title,
      description: e.description ?? "",
      tags: parseTags(e.tags ?? []),
      format: e.format,
      url: `${base}/${e.file}`,
      posterUrl: `${base}/${e.poster}`,
      bytes: e.bytes,
      license: e.license,
      author: HOUSE_ACCOUNT,
      ...(e.author && e.author !== HOUSE_ACCOUNT ? { credit: { by: e.author, ...(e.source ? { source: e.source } : {}) } } : {}),
      upAxis: e.upAxis ?? "+y",
    };
  });
}

/** "polyhaven.com" for a source link, or null if it is not a web URL. */
export function sourceHost(url: string): string | null {
  try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.hostname.replace(/^www\./, "") : null; } catch { return null; }
}

export async function loadManifest(base: string, fetcher: typeof fetch = fetch): Promise<FeedItem[]> {
  const res = await fetcher(`${base}/manifest.json`);
  if (!res.ok) throw new Error(`manifest ${res.status}`);
  return parseManifest(await res.json(), base);
}
