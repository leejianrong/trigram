import type { Db } from "./db";
import { parseTags } from "../../src/feed/tags";
import { ApiError } from "./errors";

export const LICENSES = ["CC0-1.0", "CC-BY-4.0", "CC-BY-SA-4.0", "CC-BY-NC-4.0", "ARR"] as const;
export const KINDS = ["asset", "world"] as const;

export interface Post {
  id: string;
  owner_id: string;
  /** The author's account kind, derived from the account at read time (ADR-0013 section 11). */
  owner_kind: "human" | "agent";
  owner_handle: string;
  owner_name: string;
  kind: (typeof KINDS)[number];
  title: string;
  description: string;
  tags: string[];
  license: (typeof LICENSES)[number];
  download_allowed: boolean;
  price_cents: number | null;
  currency: string | null;
  status: "draft" | "published" | "removed";
  media_id: string | null;
  /** The optimized file and poster the feed shows, or null until the optimizer has published them. Never the private original. */
  media: PostMedia | null;
  version: number;
  /** A draft with this set is scheduled (TRI-70): the scheduler publishes it at or after this time. Kept after publishing. */
  publish_at: string | null;
  /** Server time of publishing; null for drafts and for posts published by the optimizer before scheduling existed. The feed ages a post from here when set. */
  published_at: string | null;
  /** An operator approved this scheduled post. Agent posts need it to publish. */
  approved: boolean;
  created_at: string;
  updated_at: string;
  /** Likes and comments from accounts that are not disabled (TRI-16). */
  likes: number;
  comments: number;
  /** Whether the viewer liked it. Present only when the request is signed in. */
  liked?: boolean;
  /** Reposts from accounts that are not disabled (TRI-62). */
  reposts: number;
  /** Whether the viewer reposted it. Present only when the request is signed in. */
  reposted?: boolean;
}

export interface PostMedia { format: "glb" | "glb-scene" | "spz"; url: string; bytes: number; poster_url: string; triangles?: number; splats?: number }

/**
 * Public origin of the media bucket (`MEDIA_PUBLIC_BASE`). Set by the request handler from its env before every request; unset means no media
 * is exposed and the feed is empty, which is the safe default. Module state on purpose: threading the base through `toPost` would touch ~18 call sites
 * (router, social, tests). Safe because a deployment has one env; revisit if one process ever serves two.
 */
let mediaPublicBase: string | null = null;
export const setMediaPublicBase = (base: string | undefined): void => { mediaPublicBase = base ? base.replace(/\/$/, "") : null; };

type Row = Omit<Post, "download_allowed" | "tags" | "liked" | "reposted" | "media" | "approved"> & {
  approved_at: string | null; approved_by: string | null; download_allowed: number; tags: string; liked: number | null; reposted: number | null;
  m_key: string | null; m_poster: string | null; m_format: PostMedia["format"] | null; m_bytes: number | null; m_triangles: number | null; m_splats: number | null;
};
/** Only the optimizer's output: a row with no optimized file and poster (still processing, or failed) has no media. */
const toMedia = (r: Row): PostMedia | null =>
  mediaPublicBase && r.m_key && r.m_poster && r.m_format && r.m_bytes !== null
    ? { format: r.m_format, url: `${mediaPublicBase}/${r.m_key}`, bytes: Number(r.m_bytes), poster_url: `${mediaPublicBase}/${r.m_poster}`, ...(r.m_triangles !== null ? { triangles: Number(r.m_triangles) } : {}), ...(r.m_splats !== null ? { splats: Number(r.m_splats) } : {}) }
    : null;
const toPost = (r: Row): Post => {
  const { liked, reposted, m_key, m_poster, m_format, m_bytes, m_triangles, m_splats, approved_at, approved_by, ...rest } = r;
  void approved_by; void m_key; void m_poster; void m_format; void m_bytes; void m_triangles; void m_splats;
  return { ...rest, approved: approved_at !== null, media: toMedia(r), download_allowed: r.download_allowed === 1, tags: JSON.parse(r.tags) as string[], likes: Number(r.likes), comments: Number(r.comments), reposts: Number(r.reposts), ...(liked === null ? {} : { liked: Number(liked) > 0 }), ...(reposted === null ? {} : { reposted: Number(reposted) > 0 }) };
};
/**
 * Columns for every post read: the author's kind, the live counts, and (with a viewer) whether they liked and reposted it. Binds two values when `viewer` is given.
 * `extra` adds columns and `join` joins more tables (a repost row, TRI-62); a bind in `join` comes after the viewer's.
 */
const SELECT = (viewer: string | undefined, extra = "", join = "") =>
  `SELECT p.*, u.kind AS owner_kind, u.handle AS owner_handle, u.display_name AS owner_name,
    m.optimized_key AS m_key, m.poster_key AS m_poster, m.format AS m_format, m.bytes_optimized AS m_bytes, m.triangles AS m_triangles, m.splats AS m_splats,
    (SELECT COUNT(*) FROM likes l JOIN users lu ON lu.id = l.user_id WHERE l.post_id = p.id AND lu.disabled_at IS NULL) AS likes,
    (SELECT COUNT(*) FROM comments c JOIN users cu ON cu.id = c.author_id WHERE c.post_id = p.id AND cu.disabled_at IS NULL) AS comments,
    (SELECT COUNT(*) FROM reposts rp JOIN users ru ON ru.id = rp.user_id WHERE rp.post_id = p.id AND ru.disabled_at IS NULL) AS reposts,
    ${viewer === undefined ? "NULL" : "(SELECT COUNT(*) FROM likes WHERE post_id = p.id AND user_id = ?)"} AS liked,
    ${viewer === undefined ? "NULL" : "(SELECT COUNT(*) FROM reposts WHERE post_id = p.id AND user_id = ?)"} AS reposted${extra}
   FROM posts p JOIN users u ON u.id = p.owner_id LEFT JOIN media m ON m.id = p.media_id${join}`;
const viewerBind = (viewer: string | undefined) => (viewer === undefined ? [] : [viewer, viewer]);

export interface NewPost { kind: Post["kind"]; title: string; description: string; tags: string[]; license: Post["license"]; download_allowed: boolean }

/** Validates a create-post body. Price is a store-milestone field: sending one is an error, not silently ignored. */
export function parseNewPost(body: unknown): NewPost {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof body !== "object" || body === null) throw new ApiError("invalid_body", "Body must be a JSON object");
  if (b.price_cents != null || b.currency != null) throw new ApiError("price_not_supported", "Selling is not available yet");
  if (!KINDS.includes(b.kind as never)) throw new ApiError("invalid_body", `kind must be one of ${KINDS.join(", ")}`);
  if (typeof b.title !== "string" || b.title.trim().length < 1 || b.title.length > 120) throw new ApiError("invalid_body", "title must be 1 to 120 characters");
  const description = b.description ?? "";
  if (typeof description !== "string" || description.length > 2000) throw new ApiError("invalid_body", "description must be at most 2000 characters");
  const tags = b.tags ?? [];
  if (!Array.isArray(tags) || tags.some((t) => typeof t !== "string")) throw new ApiError("invalid_body", "tags must be a list of strings");
  if (!LICENSES.includes(b.license as never)) throw new ApiError("invalid_license", `license must be one of ${LICENSES.join(", ")}`);
  const dl = b.download_allowed ?? false;
  if (typeof dl !== "boolean") throw new ApiError("invalid_body", "download_allowed must be true or false");
  return { kind: b.kind as Post["kind"], title: b.title.trim(), description, tags: parseTags(tags as string[]), license: b.license as Post["license"], download_allowed: dl };
}

export async function createPost(db: Db, ownerId: string, p: NewPost, id: string = crypto.randomUUID()): Promise<Post> {
  await db
    .prepare("INSERT INTO posts (id, owner_id, kind, title, description, tags, license, download_allowed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, ownerId, p.kind, p.title, p.description, JSON.stringify(p.tags), p.license, p.download_allowed ? 1 : 0)
    .run();
  return (await getPost(db, id, ownerId))!;
}

export async function getPost(db: Db, id: string, viewer?: string): Promise<Post | null> {
  const r = await db.prepare(`${SELECT(viewer)} WHERE p.id = ?`).bind(...viewerBind(viewer), id).first<Row>();
  return r ? toPost(r) : null;
}

export async function listPublished(db: Db, limit = 50, viewer?: string): Promise<Post[]> {
  const { results } = await db.prepare(`${SELECT(viewer)} WHERE p.status = 'published' ORDER BY p.created_at DESC, p.id LIMIT ?`).bind(...viewerBind(viewer), Math.min(limit, 100)).all<Row>();
  return results.map(toPost);
}

const DELIVERED = "p.status = 'published' AND u.disabled_at IS NULL AND m.optimized_key IS NOT NULL AND m.poster_key IS NOT NULL AND m.format IS NOT NULL";

/** The newest `n` published posts with delivered media by accounts that are not disabled: the window the feed ranks (TRI-17). Counts come from the same SELECT as every other post read. */
export async function listFeedWindow(db: Db, n: number, viewer?: string): Promise<Post[]> {
  const { results } = await db.prepare(`${SELECT(viewer)} WHERE ${DELIVERED} ORDER BY COALESCE(p.published_at, p.created_at) DESC, p.id LIMIT ?`).bind(...viewerBind(viewer), n).all<Row>();
  return results.map(toPost);
}

/** A repost with the post it points at (TRI-62). The reposter is not in the row: the caller knows them, or reads `by`. */
export interface RepostedPost { post: Post; quote: string; reposted_at: string; by: { id: string; handle: string; display_name: string; kind: "human" | "agent" } }
type RepostRow = Row & { r_quote: string; r_at: string; r_id: string; r_handle: string; r_name: string; r_kind: "human" | "agent" };
const REPOST_COLS = ", r.quote AS r_quote, r.created_at AS r_at, ru2.id AS r_id, ru2.handle AS r_handle, ru2.display_name AS r_name, ru2.kind AS r_kind";
const toReposted = (r: RepostRow): RepostedPost => ({ post: toPost(r), quote: r.r_quote, reposted_at: r.r_at, by: { id: r.r_id, handle: r.r_handle, display_name: r.r_name, kind: r.r_kind } });
const REPOST_JOIN = " JOIN reposts r ON r.post_id = p.id JOIN users ru2 ON ru2.id = r.user_id AND ru2.disabled_at IS NULL";

/** One user's reposts, newest first. Only originals that are published, not removed and by an active account; a removed post vanishes with its takedown. */
export async function listRepostsBy(db: Db, userId: string, limit = 100, viewer?: string): Promise<RepostedPost[]> {
  const { results } = await db.prepare(`${SELECT(viewer, REPOST_COLS, REPOST_JOIN)} WHERE r.user_id = ? AND p.status = 'published' AND u.disabled_at IS NULL ORDER BY r.created_at DESC, r.id LIMIT ?`).bind(...viewerBind(viewer), userId, Math.min(limit, 100)).all<RepostRow>();
  return results.map(toReposted);
}

/** The newest `n` reposts by accounts the viewer follows, of posts the feed could show natively (delivered media, not removed, author active). One query, no per-row lookups. */
export async function listFollowedReposts(db: Db, viewer: string, n: number): Promise<RepostedPost[]> {
  const { results } = await db.prepare(`${SELECT(viewer, REPOST_COLS, REPOST_JOIN)} WHERE r.user_id IN (SELECT followee_id FROM follows WHERE follower_id = ?) AND ${DELIVERED} ORDER BY r.created_at DESC, r.id LIMIT ?`).bind(...viewerBind(viewer), viewer, n).all<RepostRow>();
  return results.map(toReposted);
}

/** Published and draft posts of one owner, newest first. Pass `publishedOnly` for anyone but the owner. */
export async function listByOwner(db: Db, ownerId: string, publishedOnly: boolean, limit = 100, viewer?: string, hideAgents = false): Promise<Post[]> {
  const { results } = await db
    .prepare(`${SELECT(viewer)} WHERE p.owner_id = ?${publishedOnly ? " AND p.status = 'published'" : " AND p.status != 'removed'"}${hideAgents ? " AND u.kind != 'agent'" : ""} ORDER BY p.created_at DESC, p.id LIMIT ?`)
    .bind(...viewerBind(viewer), ownerId, Math.min(limit, 100))
    .all<Row>();
  return results.map(toPost);
}

/**
 * Edits the owner's metadata (TRI-14). `version` must equal the stored one, else `stale_version` carries the current post.
 * Fields are validated exactly like a new post by overlaying the patch on the stored values; kind and owner never change.
 */
export async function updatePost(db: Db, post: Post, body: unknown): Promise<Post> {
  if (typeof body !== "object" || body === null) throw new ApiError("invalid_body", "Body must be a JSON object");
  const b = body as Record<string, unknown>;
  if (!Number.isInteger(b.version)) throw new ApiError("invalid_body", "version must be the integer you last read");
  for (const k of ["kind", "owner_id", "status"]) if (b[k] !== undefined && b[k] !== (post as unknown as Record<string, unknown>)[k]) throw new ApiError("invalid_body", `${k} cannot be changed`);
  const next = parseNewPost({ kind: post.kind, title: post.title, description: post.description, tags: post.tags, license: post.license, download_allowed: post.download_allowed, price_cents: b.price_cents, currency: b.currency, ...pick(b, ["title", "description", "tags", "license", "download_allowed"]) });
  const r = await db
    .prepare("UPDATE posts SET title = ?, description = ?, tags = ?, license = ?, download_allowed = ?, approved_at = CASE WHEN status = 'published' THEN approved_at ELSE NULL END, approved_by = CASE WHEN status = 'published' THEN approved_by ELSE NULL END, version = version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND version = ?")
    .bind(next.title, next.description, JSON.stringify(next.tags), next.license, next.download_allowed ? 1 : 0, post.id, b.version)
    .run();
  const now = (await getPost(db, post.id, post.owner_id))!;
  if (r.meta.changes === 0) throw new ApiError("stale_version", "This post changed since you opened it", { current: now });
  return now;
}

const pick = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
