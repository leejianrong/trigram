import type { Db } from "./db";
import type { Auth } from "./auth";
import { ApiError } from "./errors";
import { hit } from "./ratelimit";
import { parseAgents } from "./feed";
import { canEditPost } from "./groups";
import { publicUrl } from "./posts";
import { parseTags } from "../../src/feed/tags";
import { LIBRARY } from "../limits";

/** DRAFT licence labels and links (ADR-0014 #1). Credit lines are generated from these and the row, never typed. */
export const LICENCES: Record<string, { name: string; url: string }> = {
  "CC0-1.0": { name: "CC0 1.0", url: "https://creativecommons.org/publicdomain/zero/1.0/" },
  "CC-BY-4.0": { name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
  "CC-BY-SA-4.0": { name: "CC BY-SA 4.0", url: "https://creativecommons.org/licenses/by-sa/4.0/" },
};
export const assetId = (postId: string): string => `a-${postId}`;
export const creditLine = (a: { title: string; credit_author: string; licence: string }): string => `${a.title} by ${a.credit_author}, ${LICENCES[a.licence]?.name ?? a.licence}`;

interface PostFacts { id: string; owner_id: string; kind: string; status: string; title: string; description: string; tags: string; license: string; lib_add: number; in_feed: number; media_id: string | null; u_kind: "human" | "agent"; u_name: string }
interface Measured { id: string; optimized_key: string | null; poster_key: string | null; format: string | null; triangles: number | null; footprint_w: number | null; footprint_d: number | null; footprint_h: number | null; animated: number | null; has_sound: number | null }
interface Latest { version: number; glb_media_id: string; licence: string; removed_at: string | null }

const inRange = (n: number | null): n is number => n !== null && n >= LIBRARY.footprint.min && n <= LIBRARY.footprint.max;

/**
 * The one place that turns a post's library intent (posts.lib_add / in_feed) into asset rows. Called wherever something it depends on changes:
 * the optimizer delivering a glb (immediate publish; a scheduled post gets its row too and is listed once published, because every library read joins the post's status),
 * and a PATCH (metadata, licence, library choice). Safe to call any number of times.
 *
 * Versions (ADR-0012 #4): a new row when the delivered glb or the licence differs from the latest version; otherwise the latest row's metadata is updated in place.
 * `withdraw` (the creator chose add: false) hides every version; a licence change to NC/ARR does not, because a licence change applies to new versions only.
 * Only a delivered, optimised glb whose measured footprint is within LIBRARY.footprint is ever referenced; the original never is.
 */
export async function syncLibrary(db: Db, postId: string, o: { withdraw?: boolean } = {}): Promise<void> {
  const p = await db.prepare("SELECT p.id, p.owner_id, p.kind, p.status, p.title, p.description, p.tags, p.license, p.lib_add, p.in_feed, p.media_id, CASE WHEN u.kind = 'group' AND cb.kind = 'agent' THEN 'agent' WHEN u.kind = 'group' THEN 'human' ELSE u.kind END AS u_kind, u.display_name AS u_name FROM posts p JOIN users u ON u.id = p.owner_id LEFT JOIN users cb ON cb.id = p.created_by WHERE p.id = ?").bind(postId).first<PostFacts>();
  if (!p || p.kind !== "asset" || p.status === "removed") return;
  const id = assetId(p.id);
  await db.prepare("UPDATE assets SET in_feed = ? WHERE post_id = ?").bind(p.in_feed, p.id).run();
  if (o.withdraw) await db.prepare("UPDATE assets SET in_library = 0 WHERE post_id = ?").bind(p.id).run();
  if (Number(p.lib_add) !== 1 || !(LIBRARY.licences as readonly string[]).includes(p.license)) return;
  await db.prepare("UPDATE assets SET in_library = 1 WHERE post_id = ? AND removed_at IS NULL").bind(p.id).run();
  const m = p.media_id ? await db.prepare("SELECT id, optimized_key, poster_key, format, triangles, footprint_w, footprint_d, footprint_h, animated, has_sound FROM media WHERE id = ?").bind(p.media_id).first<Measured>() : null;
  if (!m || m.format !== "glb" || !m.optimized_key || !m.poster_key || !inRange(m.footprint_w) || !inRange(m.footprint_d) || !inRange(m.footprint_h)) return;
  const latest = await db.prepare("SELECT version, glb_media_id, licence, removed_at FROM assets WHERE post_id = ? ORDER BY version DESC LIMIT 1").bind(p.id).first<Latest>();
  if (latest?.removed_at) return;
  if (!latest || latest.glb_media_id !== m.id || latest.licence !== p.license) {
    await db
      .prepare("INSERT INTO assets (id, version, post_id, owner_id, title, description, tags, licence, credit_author, kind, footprint_w, footprint_d, footprint_h, tri_count, animated, has_sound, in_library, in_feed, glb_media_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?) ON CONFLICT DO NOTHING")
      .bind(id, (latest?.version ?? 0) + 1, p.id, p.owner_id, p.title, p.description, p.tags, p.license, p.u_name, p.u_kind, m.footprint_w, m.footprint_d, m.footprint_h, m.triangles, Number(m.animated) === 1 ? 1 : 0, Number(m.has_sound) === 1 ? 1 : 0, p.in_feed, m.id)
      .run();
    return;
  }
  await db.prepare("UPDATE assets SET title = ?, description = ?, tags = ?, credit_author = ?, kind = ? WHERE id = ? AND version = ?").bind(p.title, p.description, p.tags, p.u_name, p.u_kind, id, latest.version).run();
}

// ---- reads ----

interface Row {
  id: string; version: number; post_id: string; owner_id: string; title: string; description: string; tags: string; licence: string; credit_author: string; credit_source: string | null; kind: "agent" | "human";
  footprint_w: number; footprint_d: number; footprint_h: number; tri_count: number | null; animated: number; has_sound: number; in_feed: number; created_at: string;
  u_handle: string; m_key: string | null; m_poster: string | null; m_bytes: number | null;
}
const COLS = `a.id, a.version, a.post_id, a.owner_id, a.title, a.description, a.tags, a.licence, a.credit_author, a.credit_source, a.kind, a.footprint_w, a.footprint_d, a.footprint_h, a.tri_count, a.animated, a.has_sound, a.in_feed, a.created_at,
  u.handle AS u_handle, m.optimized_key AS m_key, m.poster_key AS m_poster, m.bytes_optimized AS m_bytes`;
const FROM = "FROM assets a JOIN posts p ON p.id = a.post_id JOIN users u ON u.id = a.owner_id LEFT JOIN users cb ON cb.id = p.created_by JOIN media m ON m.id = a.glb_media_id";
/** What a viewer may see of an asset row: the post is published, the owner is active, the version is not removed and its delivered files exist. */
const LIVE = "a.removed_at IS NULL AND p.status = 'published' AND p.group_hidden_at IS NULL AND u.disabled_at IS NULL AND m.optimized_key IS NOT NULL AND m.poster_key IS NOT NULL";

const card = (r: Row) => ({
  id: r.id, version: Number(r.version), post_id: r.post_id, title: r.title, description: r.description, tags: JSON.parse(r.tags) as string[], licence: r.licence, credit_line: creditLine(r),
  author: { id: r.owner_id, handle: r.u_handle, display_name: r.credit_author, kind: r.kind },
  footprint: { w: Number(r.footprint_w), d: Number(r.footprint_d), h: Number(r.footprint_h) }, tri_count: r.tri_count === null ? null : Number(r.tri_count),
  animated: Number(r.animated) === 1, has_sound: Number(r.has_sound) === 1, in_feed: Number(r.in_feed) === 1,
  poster_url: r.m_poster ? publicUrl(r.m_poster) : null, created_at: r.created_at,
});

/** Escapes LIKE wildcards so a search for "100%" or "a_b" matches those characters and nothing else. */
export const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const encodeCursor = (page: number, createdAt: string, id: string) => btoa(`p${page}|${createdAt}|${id}`);
function decodeCursor(c: string | null): { page: number; at: string; id: string } | null {
  if (c === null || c === "") return null;
  let s = "";
  try { s = atob(c); } catch { /* falls through */ }
  const m = /^p(\d{1,3})\|([^|]{1,40})\|([\w-]{1,80})$/.exec(s);
  if (!m) throw new ApiError("invalid_cursor", "cursor is not one the library gave you");
  const page = Number(m[1]);
  if (page >= LIBRARY.maxPages) throw new ApiError("invalid_cursor", `Library listings stop after ${LIBRARY.maxPages} pages; narrow your search with q, tag or licence`);
  return { page, at: m[2]!, id: m[3]! };
}

export interface ListQuery { q: string | null; tag: string | null; licence: string | null; animated: string | null; sound: string | null; author: string | null; cursor: string | null; limit: string | null; agents: "show" | "hide" }
export const parseListQuery = (p: URLSearchParams): ListQuery => ({ q: p.get("q"), tag: p.get("tag"), licence: p.get("licence"), animated: p.get("animated"), sound: p.get("sound"), author: p.get("author"), cursor: p.get("cursor"), limit: p.get("limit"), agents: parseAgents(p) });

const flag = (name: string, v: string | null): boolean => {
  if (v === null || v === "" || v === "0" || v === "false") return false;
  if (v === "1" || v === "true") return true;
  throw new ApiError("invalid_body", `${name} must be 1 or 0`);
};

/** One page of the library: newest first, the latest live version of each asset, metadata and a poster only (ADR-0014 #5). */
export async function listLibrary(db: Db, q: ListQuery) {
  const where: string[] = [LIVE, "a.in_library = 1", "a.version = (SELECT MAX(x.version) FROM assets x WHERE x.id = a.id AND x.in_library = 1 AND x.removed_at IS NULL)"];
  const binds: (string | number)[] = [];
  const text = (q.q ?? "").trim().toLowerCase();
  if (text.length > LIBRARY.maxQueryChars) throw new ApiError("invalid_body", `q must be at most ${LIBRARY.maxQueryChars} characters`);
  const terms = text.split(/\s+/).filter(Boolean);
  if (terms.length > LIBRARY.maxQueryTerms) throw new ApiError("invalid_body", `q can have at most ${LIBRARY.maxQueryTerms} words`);
  // Portable v1 search: every word must appear in the title, description or tags. A full-text index (tsvector / FTS5) is the follow-up once the library is big.
  for (const t of terms) {
    where.push("(LOWER(a.title) LIKE ? ESCAPE '\\' OR LOWER(a.description) LIKE ? ESCAPE '\\' OR LOWER(a.tags) LIKE ? ESCAPE '\\')");
    const like = `%${escapeLike(t)}%`;
    binds.push(like, like, like);
  }
  if (q.tag !== null && q.tag !== "") {
    const t = parseTags([q.tag]);
    if (t.length !== 1) throw new ApiError("invalid_body", "tag must be one tag: letters, digits and hyphens");
    where.push("a.tags LIKE ? ESCAPE '\\'");
    binds.push(`%"${t[0]}"%`);
  }
  if (q.licence !== null && q.licence !== "") {
    if (!(LIBRARY.licences as readonly string[]).includes(q.licence)) throw new ApiError("invalid_body", `licence must be one of ${LIBRARY.licences.join(", ")}`);
    where.push("a.licence = ?");
    binds.push(q.licence);
  }
  if (flag("animated", q.animated)) where.push("a.animated = 1");
  if (flag("sound", q.sound)) where.push("a.has_sound = 1");
  if (q.author) { where.push("(a.owner_id = ? OR u.handle = ?)"); binds.push(q.author, q.author); }
  if (q.agents === "hide") where.push("u.kind != 'agent' AND (cb.kind IS NULL OR cb.kind != 'agent')"); // created_by: an agent publishing as a group is still AI content (ADR-0016)
  const cur = decodeCursor(q.cursor);
  if (cur) { where.push("(a.created_at < ? OR (a.created_at = ? AND a.id > ?))"); binds.push(cur.at, cur.at, cur.id); }
  const limit = Math.min(LIBRARY.maxPageSize, Math.max(1, Math.floor(Number(q.limit)) || LIBRARY.pageSize));
  const { results } = await db.prepare(`SELECT ${COLS} ${FROM} WHERE ${where.join(" AND ")} ORDER BY a.created_at DESC, a.id LIMIT ?`).bind(...binds, limit + 1).all<Row>();
  const page = results.slice(0, limit);
  const last = page[page.length - 1];
  const more = results.length > limit && last !== undefined;
  const nextPage = (cur?.page ?? 0) + 1;
  return { assets: page.map(card), next: more && nextPage < LIBRARY.maxPages ? encodeCursor(nextPage, last.created_at, last.id) : null, ...(more && nextPage >= LIBRARY.maxPages ? { capped: true } : {}) };
}

/** An asset version for one viewer. A removed version or one whose files are gone is 404 to everyone; an unlisted or unpublished one is visible only to whoever can edit its post. */
export async function getAsset(db: Db, id: string, version: number | null, viewer: string | undefined) {
  const r = await db
    .prepare(`SELECT ${COLS}, p.status AS p_status, u.disabled_at AS u_off ${FROM} WHERE a.id = ? ${version === null ? "" : "AND a.version = ?"} AND (a.in_library = 1 OR a.owner_id = ? OR a.owner_id IN (SELECT group_id FROM memberships WHERE user_id = ?)) AND a.removed_at IS NULL AND m.optimized_key IS NOT NULL AND m.poster_key IS NOT NULL ORDER BY a.version DESC LIMIT 1`)
    .bind(...(version === null ? [id] : [id, version]), viewer ?? "", viewer ?? "")
    .first<Row & { p_status: string; u_off: string | null }>();
  if (!r || r.u_off !== null || (r.p_status !== "published" && !(await canEditPost(db, viewer, { id: r.post_id, owner_id: r.owner_id })))) throw new ApiError("not_found", "No such asset");
  const versions = (await db.prepare("SELECT version, licence, created_at FROM assets WHERE id = ? AND removed_at IS NULL AND (in_library = 1 OR owner_id = ? OR owner_id IN (SELECT group_id FROM memberships WHERE user_id = ?)) ORDER BY version DESC").bind(id, viewer ?? "", viewer ?? "").all<{ version: number; licence: string; created_at: string }>()).results.map((v) => ({ version: Number(v.version), licence: v.licence, created_at: v.created_at }));
  return { ...card(r), glb_url: r.m_key ? publicUrl(r.m_key) : null, bytes: r.m_bytes === null ? null : Number(r.m_bytes), licence_name: LICENCES[r.licence]?.name ?? r.licence, licence_url: LICENCES[r.licence]?.url ?? null, versions };
}

// ---- limits (ADR-0014 #6) ----

const secondsLeft = (nowMs: number, windowSeconds: number) => windowSeconds - (Math.floor(nowMs / 1000) % windowSeconds);
const tooMany = (what: string, retry: number) => new ApiError("rate_limited", `Library ${what}: slow down and try again later`, { retry_after: retry });

/** Counts one library search or listing request, per address and (signed in) per account. Both apply. */
export async function countList(db: Db, auth: Auth | null, ip: string, nowMs: number): Promise<void> {
  const ok = (await hit(db, `ll:ip:${ip}`, LIBRARY.listPerMinute.ip, 60, nowMs)) && (!auth || (await hit(db, `ll:u:${auth.id}`, LIBRARY.listPerMinute.account, 60, nowMs)));
  if (!ok) throw tooMany("searches", secondsLeft(nowMs, 60));
}

/**
 * Counts one asset fetch (the request that hands out a glb URL): per hour and distinct per UTC day, for the address and the account. The stricter wins.
 * Repeat fetches of one asset count against the hour but not against the daily distinct total.
 */
export async function countFetch(db: Db, auth: Auth | null, ip: string, asset: string, nowMs: number): Promise<void> {
  const actors: { key: string; hour: number; day: number }[] = [{ key: `ip:${ip}`, hour: LIBRARY.fetchesPerHour.ip, day: LIBRARY.distinctPerDay.ip }];
  if (auth) actors.push({ key: `u:${auth.id}`, hour: LIBRARY.fetchesPerHour.account, day: LIBRARY.distinctPerDay.account });
  const day = new Date(nowMs).toISOString().slice(0, 10);
  for (const a of actors) if (!(await hit(db, `lf:${a.key}`, a.hour, 3600, nowMs))) throw tooMany("fetches", secondsLeft(nowMs, 3600));
  for (const a of actors) {
    const seen = await db.prepare("SELECT 1 AS x FROM library_fetches WHERE actor = ? AND day = ? AND asset_id = ?").bind(a.key, day, asset).first();
    if (seen) continue;
    const n = await db.prepare("SELECT COUNT(*) AS n FROM library_fetches WHERE actor = ? AND day = ?").bind(a.key, day).first<{ n: number }>();
    if (Number(n!.n) >= a.day) throw tooMany("daily limit", secondsLeft(nowMs, 86_400));
    await db.prepare("INSERT INTO library_fetches (actor, day, asset_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").bind(a.key, day, asset).run();
    if (Number(n!.n) === 0) await db.prepare("DELETE FROM library_fetches WHERE day < ?").bind(day).run(); // first row of the day: drop yesterday's
  }
}
