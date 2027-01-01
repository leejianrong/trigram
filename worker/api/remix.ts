import type { Auth } from "./auth";
import type { Db } from "./db";
import { ApiError } from "./errors";
import { postOwner } from "./groups";
import { creditLine } from "./library";
import { getPost, listForks, REMIX_LICENCES, type Post } from "./posts";
import { hit } from "./ratelimit";
import { goneError } from "./social";
import { RATE, REMIX, SCENE } from "../limits";

/**
 * Remix (fork) a world, TRI-63, ADR-0012 #6. The source's latest compiled scene becomes version 1 of a new draft owned by the caller. Rules, in order:
 * the licence decides first (CC0, CC-BY, CC-BY-SA allow it; NC and ARR never do), then the owner's switch (it can only restrict further). A world that was
 * uploaded as one piece has no scene to copy, so it is 422 `not_remixable`: the scene format has no opaque instance (ADR-0012 #1) and is not extended here.
 */
export interface Link { id: string; title: string; license: string; owner: { id: string; handle: string; display_name: string; kind: "human" | "agent" }; credit_line: string }
export type Entry = Link | { id: string; removed: true };
interface LinkRow { id: string; title: string; license: string; status: string; forked_from_post: string | null; uid: string; handle: string; display_name: string; kind: "human" | "agent"; disabled_at: string | null }

const LINK_SQL = "SELECT p.id, p.title, p.license, p.status, p.forked_from_post, u.id AS uid, u.handle, u.display_name, u.kind, u.disabled_at FROM posts p JOIN users u ON u.id = p.owner_id WHERE p.id = ?";
/** A removed post or a disabled author becomes `{ id, removed: true }`, so the chain keeps its length and nothing about the content is shown. */
const toEntry = (id: string, r: LinkRow | null, anyStatus = false): Entry =>
  !r || (!anyStatus && r.status !== "published") || r.status === "removed" || r.disabled_at !== null
    ? { id, removed: true }
    : { id, title: r.title, license: r.license, owner: { id: r.uid, handle: r.handle, display_name: r.display_name, kind: r.kind }, credit_line: creditLine({ title: r.title, credit_author: r.display_name, licence: r.license }) };

/** The ancestors of a post, root first, ending at its parent. At most REMIX.maxDepth hops; a removed ancestor is a placeholder and the walk goes on past it. */
export async function ancestors(db: Db, postId: string): Promise<Entry[]> {
  const out: Entry[] = [];
  let at = (await db.prepare("SELECT forked_from_post AS f FROM posts WHERE id = ?").bind(postId).first<{ f: string | null }>())?.f ?? null;
  while (at && out.length < REMIX.maxDepth) {
    const r = await db.prepare(LINK_SQL).bind(at).first<LinkRow>();
    out.unshift(toEntry(at, r));
    at = r?.forked_from_post ?? null;
  }
  return out;
}

/** The `remix` block of a world's JSON (GET /posts/:id): the switch, the direct parent and root, the count, and every ancestor for the credit list (generated from the data, never typed). */
export async function remixFields(db: Db, post: Post) {
  if (post.kind !== "world") return {};
  const chain = await ancestors(db, post.id);
  return { remix: { allowed: post.remix_allowed, enabled: post.remix_enabled, lineage_depth: chain.length, forked_from: chain[chain.length - 1] ?? null, root: chain[0] ?? null, remixes_count: post.remixes, ancestors: chain } };
}

/** GET /posts/:id/lineage: root to this post. The post itself is the last entry. */
export async function lineage(db: Db, post: Post) {
  const chain = await ancestors(db, post.id);
  const self = toEntry(post.id, await db.prepare(LINK_SQL).bind(post.id).first<LinkRow>(), true); // the viewer may be looking at their own draft
  return { post_id: post.id, depth: chain.length, chain: [...chain, self] };
}

/** `groupId`: publish the remix as a group the caller can post in (ADR-0016); the remix is a draft owned by the group, created by the caller. */
export async function remixWorld(db: Db, me: Auth, sourceId: string, nowMs: number, groupId?: unknown): Promise<{ id: string }> {
  const src = await getPost(db, sourceId);
  if (src?.status === "removed") throw goneError();
  const author = src && (await db.prepare("SELECT disabled_at FROM users WHERE id = ?").bind(src.owner_id).first<{ disabled_at: string | null }>());
  if (!src || src.status !== "published" || author?.disabled_at) throw new ApiError("not_found", "No such post");
  if (src.kind !== "world") throw new ApiError("not_remixable", "Only a world can be remixed");
  if (!REMIX_LICENCES.includes(src.license)) throw new ApiError("remix_not_allowed", `This world is licensed ${src.license}, which does not allow remixing`);
  if (!src.remix_enabled) throw new ApiError("remix_not_allowed", "The owner has turned remixes off for this world");
  const scene = await db.prepare("SELECT s.id, s.version, s.doc FROM scenes s JOIN scene_compiles c ON c.scene_id = s.id WHERE s.post_id = ? AND c.status = 'ok' ORDER BY s.version DESC LIMIT 1").bind(src.id).first<{ id: string; version: number; doc: string }>();
  if (!scene) throw new ApiError("not_remixable", "This world was uploaded as one piece and cannot be edited yet");
  const meta = (await db.prepare("SELECT lineage_depth, root_post, sa_locked FROM posts WHERE id = ?").bind(src.id).first<{ lineage_depth: number; root_post: string | null; sa_locked: number }>())!;
  const depth = Number(meta.lineage_depth) + 1;
  if (depth > REMIX.maxDepth) throw new ApiError("remix_too_deep", `A remix chain is at most ${REMIX.maxDepth} deep`);
  const doc = JSON.stringify({ ...(JSON.parse(scene.doc) as object), derivedFrom: { post: src.id, scene: scene.id }, lineage: depth });
  if (doc.length > SCENE.maxDocBytes) throw new ApiError("not_remixable", "This scene is too large to copy");
  if (!(await hit(db, `rx:${me.id}`, RATE.remixesPerHour, 3600, nowMs))) throw new ApiError("rate_limited", `You can remix at most ${RATE.remixesPerHour} worlds an hour`, { retry_after: 3600 - (Math.floor(nowMs / 1000) % 3600) });
  const owner = await postOwner(db, me, groupId, nowMs);
  const id = crypto.randomUUID();
  const title = `Remix of ${src.title}`.slice(0, 120);
  const sa = src.license === "CC-BY-SA-4.0" || Number(meta.sa_locked) === 1;
  await db.prepare("INSERT INTO posts (id, owner_id, created_by, kind, title, description, tags, license, download_allowed, lib_add, in_feed, forked_from_post, forked_from_version, lineage_depth, root_post, sa_locked) VALUES (?, ?, ?, 'world', ?, '', '[]', ?, 0, 0, 1, ?, ?, ?, ?, ?)")
    .bind(id, owner, me.id, title, src.license, src.id, scene.version, depth, meta.root_post ?? src.id, sa ? 1 : 0).run();
  try {
    await db.prepare("INSERT INTO scenes (id, post_id, version, owner_id, doc) VALUES (?, ?, 1, ?, ?)").bind(crypto.randomUUID(), id, me.id, doc).run();
  } catch (e) {
    await db.prepare("DELETE FROM posts WHERE id = ?").bind(id).run(); // no half-made remix
    throw e;
  }
  return { id };
}

/** GET /posts/:id/remixes: the direct forks that are published, newest first, `limit` per page. `after` is the `next` of the previous page. */
export async function listRemixes(db: Db, postId: string, limitParam: number, after: string | null, viewer?: string) {
  const limit = Math.max(1, Math.min(limitParam || REMIX.pageSize, REMIX.pageSize));
  const cur = after === null ? null : /^(.+)~([\w-]+)$/.exec(after);
  if (after !== null && !cur) throw new ApiError("invalid_cursor", "after must be the next value of the previous page");
  const rows = await listForks(db, postId, limit + 1, cur ? { at: cur[1]!, id: cur[2]! } : null, viewer);
  const page = rows.slice(0, limit);
  return { remixes: page, next: rows.length > limit ? `${page[page.length - 1]!.created_at}~${page[page.length - 1]!.id}` : null };
}
