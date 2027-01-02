import type { Db } from "./db";
import { parseTags } from "../../src/feed/tags";
import { ApiError } from "./errors";
import { LIBRARY } from "../limits";

export const LICENSES = ["CC0-1.0", "CC-BY-4.0", "CC-BY-SA-4.0", "CC-BY-NC-4.0", "ARR"] as const;
export const KINDS = ["asset", "world"] as const;
/** TRI-63: the licences that allow a world to be remixed. NC and ARR never do, whatever the owner's switch says: the switch can only restrict further. */
export const REMIX_LICENCES: readonly string[] = ["CC0-1.0", "CC-BY-4.0", "CC-BY-SA-4.0"];

export interface Post {
  id: string;
  owner_id: string;
  /** The owner's account kind, derived from the account at read time (ADR-0013 section 11). 'group' when the post was published as a group (ADR-0016). */
  owner_kind: "human" | "agent" | "group";
  owner_handle: string;
  owner_name: string;
  /** Who pressed publish (ADR-0016). The owner itself for a post that is not a group's. The AI label follows this account's kind as well as the owner's. */
  created_by: { id: string; handle: string; display_name: string; kind: "human" | "agent" | "group" };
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
  /** TRI-61: `add` = new versions go to the asset library (only ever true for an asset with a library licence); `in_feed` false = library only, hidden from feed lists. */
  library: { add: boolean; in_feed: boolean };
  /** TRI-63 (worlds) and TRI-102 (assets made from a source document). `remix_enabled` is the owner's switch; `remix_allowed` is what counts: the switch AND a licence that allows remixing. */
  remix_allowed: boolean;
  remix_enabled: boolean;
  /** Published remixes of this world by accounts that are not disabled. */
  remixes: number;
  /** TRI-111: a published world that takes events (invited contributors append edits to an event log over its scene). docs/stateful-worlds.md. */
  stateful: boolean;
  /** TRI-91: a draft whose uploaded file the optimizer has not finished and has not failed on. The owner's profile shows it as Processing; false for everything else. */
  processing: boolean;
}

export interface PostMedia { format: "glb" | "glb-scene" | "spz"; url: string; bytes: number; poster_url: string; triangles?: number; splats?: number }

/**
 * Public origin of the media bucket (`MEDIA_PUBLIC_BASE`). Set by the request handler from its env before every request; unset means no media
 * is exposed and the feed is empty, which is the safe default. Module state on purpose: threading the base through `toPost` would touch ~18 call sites
 * (router, social, tests). Safe because a deployment has one env; revisit if one process ever serves two.
 */
let mediaPublicBase: string | null = null;
export const setMediaPublicBase = (base: string | undefined): void => { mediaPublicBase = base ? base.replace(/\/$/, "") : null; };
/** Public URL of a delivered key, or null when no media base is configured. */
export const publicUrl = (key: string): string | null => (mediaPublicBase ? `${mediaPublicBase}/${key}` : null);

type Row = Omit<Post, "created_by" | "download_allowed" | "tags" | "liked" | "reposted" | "media" | "approved" | "library" | "remix_allowed" | "remix_enabled" | "stateful" | "processing"> & {
  stateful: number; processing: number;
  created_by: string | null; cb_id: string | null; cb_handle: string | null; cb_name: string | null; cb_kind: "human" | "agent" | "group" | null;
  remix_allowed: number; sa_locked: number; forked_from_post: string | null; forked_from_version: number | null; lineage_depth: number; root_post: string | null;
  lib_add: number; in_feed: number; group_hidden_at: string | null; group_hidden_by: string | null; group_hidden_reason: string | null; approved_at: string | null; approved_by: string | null; download_allowed: number; tags: string; liked: number | null; reposted: number | null;
  m_key: string | null; m_poster: string | null; m_format: PostMedia["format"] | null; m_bytes: number | null; m_triangles: number | null; m_splats: number | null;
};
/** Only the optimizer's output: a row with no optimized file and poster (still processing, or failed) has no media. */
const toMedia = (r: Row): PostMedia | null =>
  mediaPublicBase && r.m_key && r.m_poster && r.m_format && r.m_bytes !== null
    ? { format: r.m_format, url: `${mediaPublicBase}/${r.m_key}`, bytes: Number(r.m_bytes), poster_url: `${mediaPublicBase}/${r.m_poster}`, ...(r.m_triangles !== null ? { triangles: Number(r.m_triangles) } : {}), ...(r.m_splats !== null ? { splats: Number(r.m_splats) } : {}) }
    : null;
const toPost = (r: Row): Post => {
  const { stateful, processing, created_by, cb_id, cb_handle, cb_name, cb_kind, liked, reposted, lib_add, in_feed, remix_allowed, sa_locked, forked_from_post, forked_from_version, lineage_depth, root_post, m_key, m_poster, m_format, m_bytes, m_triangles, m_splats, approved_at, approved_by, group_hidden_at, group_hidden_by, group_hidden_reason, ...rest } = r;
  void created_by; void approved_by; void group_hidden_at; void group_hidden_by; void group_hidden_reason; void sa_locked; void forked_from_post; void forked_from_version; void lineage_depth; void root_post; void m_key; void m_poster; void m_format; void m_bytes; void m_triangles; void m_splats;
  const by = cb_id ? { id: cb_id, handle: cb_handle!, display_name: cb_name!, kind: cb_kind! } : { id: r.owner_id, handle: r.owner_handle, display_name: r.owner_name, kind: r.owner_kind }; // NULL created_by: the owner did it
  return { ...rest, stateful: Number(stateful) === 1, processing: Number(processing) === 1, created_by: by, remix_enabled: Number(remix_allowed) === 1, remix_allowed: Number(remix_allowed) === 1 && REMIX_LICENCES.includes(r.license), remixes: Number(r.remixes), library: { add: Number(lib_add) === 1, in_feed: Number(in_feed) === 1 }, approved: approved_at !== null, media: toMedia(r), download_allowed: r.download_allowed === 1, tags: JSON.parse(r.tags) as string[], likes: Number(r.likes), comments: Number(r.comments), reposts: Number(r.reposts), ...(liked === null ? {} : { liked: Number(liked) > 0 }), ...(reposted === null ? {} : { reposted: Number(reposted) > 0 }) };
};
/**
 * Columns for every post read: the author's kind, the live counts, and (with a viewer) whether they liked and reposted it. Binds two values when `viewer` is given.
 * `extra` adds columns and `join` joins more tables (a repost row, TRI-62); a bind in `join` comes after the viewer's.
 */
const SELECT = (viewer: string | undefined, extra = "", join = "") =>
  `SELECT p.*, cb.id AS cb_id, cb.handle AS cb_handle, cb.display_name AS cb_name, cb.kind AS cb_kind, u.kind AS owner_kind, u.handle AS owner_handle, u.display_name AS owner_name,
    m.optimized_key AS m_key, m.poster_key AS m_poster, m.format AS m_format, m.bytes_optimized AS m_bytes, m.triangles AS m_triangles, m.splats AS m_splats,
    CASE WHEN p.status = 'draft' AND EXISTS (SELECT 1 FROM media pm WHERE pm.post_id = p.id AND pm.optimized_key IS NULL AND pm.error_code IS NULL) THEN 1 ELSE 0 END AS processing,
    (SELECT COUNT(*) FROM likes l JOIN users lu ON lu.id = l.user_id WHERE l.post_id = p.id AND lu.disabled_at IS NULL) AS likes,
    (SELECT COUNT(*) FROM comments c JOIN users cu ON cu.id = c.author_id WHERE c.post_id = p.id AND cu.disabled_at IS NULL AND c.hidden_at IS NULL) AS comments,
    (SELECT COUNT(*) FROM reposts rp JOIN users ru ON ru.id = rp.user_id WHERE rp.post_id = p.id AND ru.disabled_at IS NULL) AS reposts,
    (SELECT COUNT(*) FROM posts rx JOIN users rxu ON rxu.id = rx.owner_id WHERE rx.forked_from_post = p.id AND rx.status = 'published' AND rxu.disabled_at IS NULL) AS remixes,
    ${viewer === undefined ? "NULL" : "(SELECT COUNT(*) FROM likes WHERE post_id = p.id AND user_id = ?)"} AS liked,
    ${viewer === undefined ? "NULL" : "(SELECT COUNT(*) FROM reposts WHERE post_id = p.id AND user_id = ?)"} AS reposted${extra}
   FROM posts p JOIN users u ON u.id = p.owner_id LEFT JOIN users cb ON cb.id = p.created_by LEFT JOIN media m ON m.id = p.media_id${join}`;
const viewerBind = (viewer: string | undefined) => (viewer === undefined ? [] : [viewer, viewer]);

export interface NewPost { kind: Post["kind"]; title: string; description: string; tags: string[]; license: Post["license"]; download_allowed: boolean; library: Post["library"] }

const eligible = (kind: string, licence: string) => kind === "asset" && (LIBRARY.licences as readonly string[]).includes(licence);

/**
 * The library choice (TRI-61, ADR-0014 #2): `{ add?, feed? }`. `add` defaults to LIBRARY.contributeByDefault for an eligible post (asset, library licence), else false;
 * `feed` defaults to the stored value (true for a new post). Asking for `add: true` on a world or an NC/ARR post is 422; 'add: false, feed: false' would hide the post everywhere and is 400.
 * On an edit, a post that just became eligible through its licence joins by default; otherwise the stored choice stands. Leaving the library is `add: false` and is the only way out (a licence change never un-lists published versions).
 */
export function resolveLibrary(kind: string, licence: string, input: unknown, prev?: { licence: string; library: Post["library"] }): Post["library"] {
  if (input !== undefined && (typeof input !== "object" || input === null || Array.isArray(input))) throw new ApiError("invalid_body", "library must be an object like { add: true, feed: false }");
  const b = (input ?? {}) as Record<string, unknown>;
  for (const k of ["add", "feed"]) if (b[k] !== undefined && typeof b[k] !== "boolean") throw new ApiError("invalid_body", `library.${k} must be true or false`);
  const ok = eligible(kind, licence);
  const stays = prev && eligible(kind, prev.licence) && ok;
  const add = (b.add as boolean | undefined) ?? (stays ? prev.library.add : ok && LIBRARY.contributeByDefault);
  if (add && !ok) throw new ApiError("library_not_allowed", kind === "asset" ? `Only ${LIBRARY.licences.join(", ")} assets can be added to the library` : "Worlds are not added to the library");
  const feed = (b.feed as boolean | undefined) ?? (add ? (prev?.library.in_feed ?? true) : true);
  if (!add && !feed) throw new ApiError("invalid_body", "Pick at least one place: the feed, the library, or both");
  return { add, in_feed: feed };
}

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
  return { kind: b.kind as Post["kind"], title: b.title.trim(), description, tags: parseTags(tags as string[]), license: b.license as Post["license"], download_allowed: dl, library: resolveLibrary(b.kind as string, b.license as string, b.library) };
}

/** `createdBy` is who pressed publish: the owner itself unless the post is published as a group (ADR-0016). */
export async function createPost(db: Db, ownerId: string, p: NewPost, id: string = crypto.randomUUID(), createdBy: string = ownerId): Promise<Post> {
  await db
    .prepare("INSERT INTO posts (id, owner_id, created_by, kind, title, description, tags, license, download_allowed, lib_add, in_feed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, ownerId, createdBy, p.kind, p.title, p.description, JSON.stringify(p.tags), p.license, p.download_allowed ? 1 : 0, p.library.add ? 1 : 0, p.library.in_feed ? 1 : 0)
    .run();
  return (await getPost(db, id, ownerId))!;
}

export async function getPost(db: Db, id: string, viewer?: string): Promise<Post | null> {
  const r = await db.prepare(`${SELECT(viewer)} WHERE p.id = ?`).bind(...viewerBind(viewer), id).first<Row>();
  return r ? toPost(r) : null;
}

export async function listPublished(db: Db, limit = 50, viewer?: string): Promise<Post[]> {
  const { results } = await db.prepare(`${SELECT(viewer)} WHERE p.status = 'published' AND p.in_feed = 1 AND p.group_hidden_at IS NULL ORDER BY p.created_at DESC, p.id LIMIT ?`).bind(...viewerBind(viewer), Math.min(limit, 100)).all<Row>();
  return results.map(toPost);
}

const DELIVERED = "p.status = 'published' AND p.in_feed = 1 AND p.group_hidden_at IS NULL AND u.disabled_at IS NULL AND m.optimized_key IS NOT NULL AND m.poster_key IS NOT NULL AND m.format IS NOT NULL";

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
  const { results } = await db.prepare(`${SELECT(viewer, REPOST_COLS, REPOST_JOIN)} WHERE r.user_id = ? AND p.status = 'published' AND p.in_feed = 1 AND p.group_hidden_at IS NULL AND u.disabled_at IS NULL ORDER BY r.created_at DESC, r.id LIMIT ?`).bind(...viewerBind(viewer), userId, Math.min(limit, 100)).all<RepostRow>();
  return results.map(toReposted);
}

/** The newest `n` reposts by accounts the viewer follows, of posts the feed could show natively (delivered media, not removed, author active). One query, no per-row lookups. */
export async function listFollowedReposts(db: Db, viewer: string, n: number): Promise<RepostedPost[]> {
  const { results } = await db.prepare(`${SELECT(viewer, REPOST_COLS, REPOST_JOIN)} WHERE r.user_id IN (SELECT followee_id FROM follows WHERE follower_id = ?) AND ${DELIVERED} ORDER BY r.created_at DESC, r.id LIMIT ?`).bind(...viewerBind(viewer), viewer, n).all<RepostRow>();
  return results.map(toReposted);
}

/** Direct forks of a world (TRI-63): published, author active, newest first. `from` is the last row of the previous page. */
export async function listForks(db: Db, postId: string, limit: number, from: { at: string; id: string } | null, viewer?: string): Promise<Post[]> {
  const { results } = await db
    .prepare(`${SELECT(viewer)} WHERE p.forked_from_post = ? AND p.status = 'published' AND p.group_hidden_at IS NULL AND u.disabled_at IS NULL${from ? " AND (p.created_at < ? OR (p.created_at = ? AND p.id > ?))" : ""} ORDER BY p.created_at DESC, p.id LIMIT ?`)
    .bind(...viewerBind(viewer), postId, ...(from ? [from.at, from.at, from.id] : []), limit)
    .all<Row>();
  return results.map(toPost);
}

/** Published and draft posts of one owner, newest first. Pass `publishedOnly` for anyone but the owner. */
export async function listByOwner(db: Db, ownerId: string, publishedOnly: boolean, limit = 100, viewer?: string, hideAgents = false): Promise<Post[]> {
  const { results } = await db
    .prepare(`${SELECT(viewer)} WHERE p.owner_id = ?${publishedOnly ? " AND p.status = 'published' AND p.in_feed = 1 AND p.group_hidden_at IS NULL" : " AND p.status != 'removed'"}${hideAgents ? " AND u.kind != 'agent' AND (cb.kind IS NULL OR cb.kind != 'agent')" : ""} ORDER BY p.created_at DESC, p.id LIMIT ?`)
    .bind(...viewerBind(viewer), ownerId, Math.min(limit, 100))
    .all<Row>();
  return results.map(toPost);
}

/** A group's published posts (TRI-109), newest first, paged by `from` (the last row of the previous page). Same filters as a profile list, `created_by` included for the AI filter. */
export async function listGroupPosts(db: Db, groupId: string, limit: number, from: { at: string; id: string } | null, viewer?: string, hideAgents = false, hidden = false): Promise<Post[]> {
  const { results } = await db
    .prepare(`${SELECT(viewer)} WHERE p.owner_id = ? AND p.status = 'published' AND ${hidden ? "p.group_hidden_at IS NOT NULL" : "p.in_feed = 1 AND p.group_hidden_at IS NULL"}${hideAgents ? " AND u.kind != 'agent' AND (cb.kind IS NULL OR cb.kind != 'agent')" : ""}${from ? " AND (p.created_at < ? OR (p.created_at = ? AND p.id > ?))" : ""} ORDER BY p.created_at DESC, p.id LIMIT ?`)
    .bind(...viewerBind(viewer), groupId, ...(from ? [from.at, from.at, from.id] : []), limit)
    .all<Row>();
  return results.map(toPost);
}

/**
 * Edits a post's metadata (TRI-14) for whoever `canEditPost` allowed; `viewer` is that caller, for the liked and reposted flags. `version` must equal the stored one, else `stale_version` carries the current post.
 * Fields are validated exactly like a new post by overlaying the patch on the stored values; kind and owner never change.
 */
export async function updatePost(db: Db, post: Post, body: unknown, nowMs: number = Date.now(), viewer: string = post.owner_id): Promise<Post> {
  if (typeof body !== "object" || body === null) throw new ApiError("invalid_body", "Body must be a JSON object");
  const b = body as Record<string, unknown>;
  if (!Number.isInteger(b.version)) throw new ApiError("invalid_body", "version must be the integer you last read");
  for (const k of ["kind", "owner_id", "status"]) if (b[k] !== undefined && b[k] !== (post as unknown as Record<string, unknown>)[k]) throw new ApiError("invalid_body", `${k} cannot be changed`);
  const next = parseNewPost({ kind: post.kind, title: post.title, description: post.description, tags: post.tags, license: post.license, download_allowed: post.download_allowed, price_cents: b.price_cents, currency: b.currency, ...pick(b, ["title", "description", "tags", "license", "download_allowed"]) });
  next.library = resolveLibrary(post.kind, next.license, b.library, { licence: post.license, library: post.library });
  if (b.remix_allowed !== undefined && typeof b.remix_allowed !== "boolean") throw new ApiError("invalid_body", "remix_allowed must be true or false");
  const remixOn = (b.remix_allowed as boolean | undefined) ?? post.remix_enabled;
  // A remix of a CC-BY-SA world stays CC-BY-SA (ADR-0014 caveat). This is the only licence rule beyond the default; the legal question is open.
  if (next.license !== "CC-BY-SA-4.0" && (await db.prepare("SELECT sa_locked FROM posts WHERE id = ?").bind(post.id).first<{ sa_locked: number }>())?.sa_locked === 1) throw new ApiError("licence_locked", "This world is a remix of a CC-BY-SA world, so it stays CC-BY-SA-4.0");
  const r = await db
    .prepare("UPDATE posts SET title = ?, description = ?, tags = ?, license = ?, download_allowed = ?, lib_add = ?, in_feed = ?, remix_allowed = ?, approved_at = CASE WHEN status = 'published' THEN approved_at ELSE NULL END, approved_by = CASE WHEN status = 'published' THEN approved_by ELSE NULL END, version = version + 1, updated_at = ? WHERE id = ? AND version = ?")
    .bind(next.title, next.description, JSON.stringify(next.tags), next.license, next.download_allowed ? 1 : 0, next.library.add ? 1 : 0, next.library.in_feed ? 1 : 0, remixOn ? 1 : 0, new Date(nowMs).toISOString(), post.id, b.version)
    .run();
  const now = (await getPost(db, post.id, viewer))!;
  if (r.meta.changes === 0) throw new ApiError("stale_version", "This post changed since you opened it", { current: now });
  return now;
}

const pick = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

/** Escapes LIKE wildcards so a search for "100%" or "a_b" matches those characters and nothing else. */
export const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** One published post the feed could show (same DELIVERED rule as the feed: not removed, not group-hidden, author active, media delivered), or null. Draft, removed and hidden posts are all null, so a caller cannot tell them apart. */
export async function getDeliveredPost(db: Db, id: string, viewer?: string): Promise<Post | null> {
  const r = await db.prepare(`${SELECT(viewer)} WHERE p.id = ? AND ${DELIVERED}`).bind(...viewerBind(viewer), id).first<Row>();
  return r ? toPost(r) : null;
}

export const SEARCH = { maxChars: 80, maxTerms: 5, pageSize: 24, maxPageSize: 50 } as const;

/**
 * Explore search (TRI-91): delivered posts (the feed's own DELIVERED rule, so moderation cannot diverge) whose title, description, tags or author handle contain every word.
 * Newest first; `offset` pages with a cursor the router encodes. Returns one row more than `limit` so the caller knows whether there is a next page.
 */
export async function searchPosts(db: Db, o: { text: string; kind: Post["kind"] | null; hideAgents: boolean; offset: number; limit: number; viewer?: string }): Promise<Post[]> {
  const terms = o.text.toLowerCase().replace(/#/g, " ").split(/\s+/).filter(Boolean);
  const where: string[] = [DELIVERED];
  const binds: (string | number)[] = [];
  for (const t of terms) {
    where.push("(LOWER(p.title) LIKE ? ESCAPE '\\' OR LOWER(p.description) LIKE ? ESCAPE '\\' OR LOWER(p.tags) LIKE ? ESCAPE '\\' OR LOWER(u.handle) LIKE ? ESCAPE '\\')");
    const like = `%${escapeLike(t)}%`;
    binds.push(like, like, like, like);
  }
  if (o.kind) { where.push("p.kind = ?"); binds.push(o.kind); }
  if (o.hideAgents) where.push("u.kind != 'agent' AND (cb.kind IS NULL OR cb.kind != 'agent')");
  const { results } = await db.prepare(`${SELECT(o.viewer)} WHERE ${where.join(" AND ")} ORDER BY COALESCE(p.published_at, p.created_at) DESC, p.id LIMIT ? OFFSET ?`).bind(...viewerBind(o.viewer), ...binds, o.limit + 1, o.offset).all<Row>();
  return results.map(toPost);
}
