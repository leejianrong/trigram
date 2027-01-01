import type { Auth } from "./auth";
import type { Db } from "./db";
import { ApiError } from "./errors";
import { canEditPost, editDenied } from "./groups";
import { logGroup, postingBan } from "./groupMod";
import { getPost, type Post } from "./posts";
import { asApiError, readCappedText } from "./scenes";
import { goneError } from "./social";
import { WORLD_EVENTS } from "../limits";
import { parseSceneJson, SceneError, type Scene } from "../validate/scene";
import { applyEvents, applyOp, checkOp, OpSkip, sceneHash, type FoldResult, type WorldOp } from "../validate/worldEvents";

/** Stateful worlds (TRI-111, ADR-0010 #4, docs/stateful-worlds.md): the event log, its invited contributors, and the folded state. The fold itself is pure: worker/validate/worldEvents.ts. */

const iso = (ms: number) => new Date(ms).toISOString();
const DAY = 86_400_000;
const obj = (b: unknown) => (typeof b === "object" && b !== null && !Array.isArray(b) ? b : {}) as Record<string, unknown>;
const HANDLE = /^[\w-]{1,100}$/;

interface Viewer { id: string; kind: string }

/** Loads the world post. `read` for the GETs (published, or yours to edit; a world that is not stateful is not found), `write` for everything that changes it (published and stateful). Removed is 410 for everyone. */
async function loadWorld(db: Db, id: string, who: Viewer | null, mode: "read" | "write" | "edit", nowMs: number): Promise<{ post: Post; editor: boolean }> {
  const post = await getPost(db, id);
  if (!post) throw new ApiError("not_found", "No such post");
  if (post.status === "removed") throw goneError(); // a takedown wins over everything here (docs/moderation.md)
  const editor = await canEditPost(db, who, post, nowMs);
  if (post.status !== "published" && !editor) throw new ApiError("not_found", "No such post");
  if (post.kind !== "world") throw new ApiError("not_found", "Only a world post has state");
  if (mode === "edit" && !editor) throw who ? await editDenied(db, who, post, "This is not your post", nowMs) : new ApiError("unauthenticated", "Sign in to do this");
  if (mode !== "edit" && !post.stateful) throw mode === "read" ? new ApiError("not_found", "This world is not stateful") : new ApiError("world_not_stateful", "The owner has not turned on contributions for this world");
  if (mode === "write" && post.status !== "published") throw new ApiError("not_found", "No such post");
  return { post, editor };
}

// ---- base scene, head, folded state (cached by head) ----

const headOf = async (db: Db, postId: string) => Number((await db.prepare("SELECT COALESCE(MAX(seq), 0) AS head FROM world_events WHERE post_id = ?").bind(postId).first<{ head: number }>())!.head);
/** The latest compiled scene version: what a visitor sees today (same rule as GET /posts/:id/scene for a non-owner). */
async function baseVersion(db: Db, postId: string): Promise<number> {
  const r = await db.prepare("SELECT MAX(s.version) AS v FROM scenes s JOIN scene_compiles c ON c.scene_id = s.id WHERE s.post_id = ? AND c.status = 'ok'").bind(postId).first<{ v: number | null }>();
  if (r?.v === null || r?.v === undefined) throw new ApiError("no_base_scene", "This world has no published scene to build on");
  return Number(r.v);
}

export interface WorldState { base_version: number; head: number; fold: FoldResult; hash: string }
const cache = new Map<string, WorldState>();
/** The base scene with every event applied. Cached per world by (base version, head): events never change once written, so a hit is exact. */
async function foldedState(db: Db, postId: string): Promise<WorldState> {
  const version = await baseVersion(db, postId);
  const head = await headOf(db, postId);
  const hit = cache.get(postId);
  if (hit && hit.head === head && hit.base_version === version) return hit;
  const doc = (await db.prepare("SELECT doc FROM scenes WHERE post_id = ? AND version = ?").bind(postId, version).first<{ doc: string }>())!.doc;
  const base: Scene = parseSceneJson(doc);
  const { results } = await db.prepare("SELECT seq, actor_id, op FROM world_events WHERE post_id = ? AND seq <= ? ORDER BY seq").bind(postId, head).all<{ seq: number; actor_id: string; op: string }>();
  const fold = applyEvents(base, results.map((r) => ({ seq: Number(r.seq), actor: r.actor_id, op: JSON.parse(r.op) as WorldOp })));
  const state = { base_version: version, head, fold, hash: sceneHash(fold.scene) };
  cache.delete(postId);
  cache.set(postId, state);
  if (cache.size > 64) cache.delete(cache.keys().next().value!);
  return state;
}

/** `private, no-cache`: the answer is revalidated every time and costs two small queries when nothing changed. */
const cacheHeaders = (tag: string) => ({ etag: `"${tag}"`, "cache-control": "private, no-cache" });
const notModified = (req: Request, tag: string): Response | null => {
  const have = req.headers.get("if-none-match")?.split(",").map((t) => t.trim().replace(/^W\//, "")) ?? [];
  return have.includes(`"${tag}"`) || have.includes("*") ? new Response(null, { status: 304, headers: cacheHeaders(tag) }) : null;
};

// ---- who may append ----

interface Person { id: string; handle: string; display_name: string; kind: string }
const person = (p: Person) => ({ id: p.id, handle: p.handle, display_name: p.display_name, kind: p.kind, ai: p.kind === "agent" });

const isContributor = async (db: Db, postId: string, userId: string) => !!(await db.prepare("SELECT 1 AS ok FROM world_contributors WHERE post_id = ? AND user_id = ?").bind(postId, userId).first());

/**
 * Who may append (and revert): the editors of the post (`canEditPost`: the owner, or group members it allows) and invited contributors. Agents get no shortcut: an agent appends only
 * as an invited contributor (or as the owner of its own world). A group member under a group posting ban cannot, whichever way they would qualify.
 */
async function requireWriter(db: Db, post: Post, me: Auth | null, editor: boolean, nowMs: number): Promise<Auth> {
  if (!me) throw new ApiError("unauthenticated", "Sign in to do this");
  if (post.owner_kind === "group" && (await postingBan(db, post.owner_id, me.id, nowMs))) throw await editDenied(db, me, post, "Your posting in this group is paused", nowMs);
  if (!editor && !(await isContributor(db, post.id, me.id))) throw new ApiError("forbidden", "Only invited contributors can change this world");
  return me;
}

/** The two caps of an append, counted from the log: the world's size and this account's day. */
async function requireRoom(db: Db, postId: string, actor: string, nowMs: number): Promise<void> {
  if ((await headOf(db, postId)) >= WORLD_EVENTS.maxEvents) throw new ApiError("world_full", `This world's log holds at most ${WORLD_EVENTS.maxEvents} events`);
  const day = Math.floor(nowMs / DAY) * DAY;
  const n = Number((await db.prepare("SELECT COUNT(*) AS n FROM world_events WHERE post_id = ? AND actor_id = ? AND created_at >= ?").bind(postId, actor, iso(day)).first<{ n: number }>())!.n);
  if (n >= WORLD_EVENTS.perContributorPerDay) throw new ApiError("world_events_daily", `You can add at most ${WORLD_EVENTS.perContributorPerDay} changes a day to one world`, { retry_after: Math.ceil((day + DAY - nowMs) / 1000) });
}

/** Inserts with the next seq. Two writers can pick the same seq; UNIQUE(post_id, seq) lets only one win and the other retries once against the new head (`attempt` runs again, so its checks see the new state). */
async function append(db: Db, postId: string, actor: string, nowMs: number, attempt: () => Promise<{ op: WorldOp; revertsSeq: number | null }>): Promise<number> {
  for (let n = 0; n < 2; n++) {
    const { op, revertsSeq } = await attempt();
    const id = crypto.randomUUID();
    try {
      await db.prepare("INSERT INTO world_events (id, post_id, seq, actor_id, op, reverts_seq, created_at) VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM world_events WHERE post_id = ?), ?, ?, ?, ?)").bind(id, postId, postId, actor, JSON.stringify(op), revertsSeq, iso(nowMs)).run();
    } catch {
      continue;
    }
    return Number((await db.prepare("SELECT seq FROM world_events WHERE id = ?").bind(id).first<{ seq: number }>())!.seq);
  }
  throw new ApiError("conflict", "Another change landed at the same moment; fetch the new state and try again");
}

// ---- endpoints ----

/** PUT /posts/:id/world/stateful {enabled}: editors only, published worlds. Turning it on snapshots nothing: the base is the latest compiled scene. Turning it off keeps the log and refuses new events. */
export async function setStateful(db: Db, me: Auth | null, postId: string, body: unknown, nowMs: number) {
  const enabled = obj(body).enabled;
  if (typeof enabled !== "boolean") throw new ApiError("invalid_body", "enabled must be true or false");
  const { post } = await loadWorld(db, postId, me, "edit", nowMs);
  if (enabled && post.status !== "published") throw new ApiError("invalid_body", "Publish the world first");
  const v = enabled ? await baseVersion(db, post.id) : null;
  await db.prepare("UPDATE posts SET stateful = ? WHERE id = ?").bind(enabled ? 1 : 0, post.id).run();
  return { post_id: post.id, stateful: enabled, base_version: v, head: await headOf(db, post.id) };
}

async function findUser(db: Db, key: string): Promise<Person | null> {
  if (!HANDLE.test(key)) return null;
  const by = (col: "handle" | "id") => db.prepare(`SELECT id, handle, display_name, kind FROM users WHERE ${col} = ? AND disabled_at IS NULL`).bind(key).first<Person>();
  return (await by("handle")) ?? (await by("id"));
}

/** POST /posts/:id/world/contributors/:user (a handle): editors invite. Idempotent. An agent account can be invited like anyone, and its events carry the AI label (`ai: true`). */
export async function inviteContributor(db: Db, me: Auth | null, postId: string, key: string, nowMs: number) {
  const { post } = await loadWorld(db, postId, me, "edit", nowMs);
  if (!post.stateful) throw new ApiError("world_not_stateful", "Turn on contributions for this world first");
  const who = await findUser(db, key);
  if (!who) throw new ApiError("not_found", "No such account");
  if (who.kind === "group") throw new ApiError("invalid_body", "A group cannot be a contributor; invite its members");
  const had = await db.prepare("SELECT invited_by, created_at FROM world_contributors WHERE post_id = ? AND user_id = ?").bind(post.id, who.id).first<{ invited_by: string; created_at: string }>();
  if (had) return { created: false, post_id: post.id, user: person(who), role: "contributor", invited_by: had.invited_by, created_at: had.created_at };
  if (await canEditPost(db, who.id, post, nowMs)) throw new ApiError("conflict", "This account can already edit the post");
  const n = Number((await db.prepare("SELECT COUNT(*) AS n FROM world_contributors WHERE post_id = ?").bind(post.id).first<{ n: number }>())!.n);
  if (n >= WORLD_EVENTS.maxContributors) throw new ApiError("contributor_limit", `A world has at most ${WORLD_EVENTS.maxContributors} invited contributors`);
  const at = iso(nowMs);
  await db.prepare("INSERT INTO world_contributors (post_id, user_id, role, invited_by, created_at) VALUES (?, ?, 'contributor', ?, ?) ON CONFLICT DO NOTHING").bind(post.id, who.id, me!.id, at).run();
  if (post.owner_kind === "group") await logGroup(db, post.owner_id, me!.id, "world_invite", "user", who.id, `contributor to ${post.id}`, nowMs);
  return { created: true, post_id: post.id, user: person(who), role: "contributor", invited_by: me!.id, created_at: at };
}

/** DELETE /posts/:id/world/contributors/:user: an editor removes anyone, a contributor can remove themselves. Their events stay in the log. Removing no one is fine. */
export async function removeContributor(db: Db, me: Auth | null, postId: string, key: string, nowMs: number) {
  const post = await getPost(db, postId);
  if (!post) throw new ApiError("not_found", "No such post");
  if (post.status === "removed") throw goneError();
  if (!me) throw new ApiError("unauthenticated", "Sign in to do this");
  const who = await findUser(db, key);
  if (!who) throw new ApiError("not_found", "No such account");
  if (who.id !== me.id && !(await canEditPost(db, me, post, nowMs))) throw await editDenied(db, me, post, "This is not your post", nowMs);
  const r = await db.prepare("DELETE FROM world_contributors WHERE post_id = ? AND user_id = ?").bind(post.id, who.id).run();
  if (r.meta.changes > 0 && post.owner_kind === "group") await logGroup(db, post.owner_id, me.id, "world_uninvite", "user", who.id, `contributor to ${post.id}`, nowMs);
  return { post_id: post.id, user_id: who.id, removed: r.meta.changes > 0 };
}

/** GET /posts/:id/world/contributors: editors only. */
export async function listContributors(db: Db, me: Auth | null, postId: string, nowMs: number) {
  const { post } = await loadWorld(db, postId, me, "edit", nowMs);
  const { results } = await db.prepare("SELECT u.id, u.handle, u.display_name, u.kind, c.role, c.invited_by, c.created_at FROM world_contributors c JOIN users u ON u.id = c.user_id WHERE c.post_id = ? ORDER BY c.created_at, c.user_id").bind(post.id).all<Person & { role: string; invited_by: string; created_at: string }>();
  return { post_id: post.id, stateful: post.stateful, max: WORLD_EVENTS.maxContributors, contributors: results.map((r) => ({ ...person(r), role: r.role, invited_by: r.invited_by, created_at: r.created_at })) };
}

/** POST /posts/:id/world/events {op}: checks the op against the folded state as it is now (404-free: a node that is gone is 409, an invalid or over-budget op is 422) and appends it. Returns the seq and the hash of the state after it. */
export async function appendEvent(db: Db, me: Auth | null, postId: string, req: Request, nowMs: number) {
  const text = await readCappedText(req, WORLD_EVENTS.maxOpBytes + 256, "An event");
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new ApiError("invalid_body", "Body must be valid JSON"); }
  const { post, editor } = await loadWorld(db, postId, me, "write", nowMs);
  const actor = await requireWriter(db, post, me, editor, nowMs);
  let op: WorldOp;
  try { op = checkOp(obj(body).op); } catch (e) { throw e instanceof SceneError ? asApiError(e) : e; }
  if (op.t === "revert") throw new ApiError("invalid_body", "Use POST /posts/:id/world/events/:seq/revert to revert");
  await requireRoom(db, post.id, actor.id, nowMs);
  const seq = await append(db, post.id, actor.id, nowMs, async () => {
    const st = await foldedState(db, post.id);
    try { applyOp(st.fold.scene, op); } catch (e) {
      if (e instanceof OpSkip) throw new ApiError("conflict", e.message, { reason: e.reason });
      throw e instanceof SceneError ? asApiError(e) : e; // never appended: the log only holds ops that applied when they were written
    }
    return { op, revertsSeq: null };
  });
  const st = await foldedState(db, post.id);
  return { seq, head: st.head, hash: st.hash };
}

/** POST /posts/:id/world/events/:seq/revert: appends a compensating event; the target row stays. The actor of the target (while still invited) or an editor may. A revert or an already reverted event is 409. */
export async function revertEvent(db: Db, me: Auth | null, postId: string, seqText: string, nowMs: number) {
  const target = Number(seqText);
  if (!Number.isInteger(target) || target < 1) throw new ApiError("invalid_body", "seq must be a whole number from 1");
  const { post, editor } = await loadWorld(db, postId, me, "write", nowMs);
  const actor = await requireWriter(db, post, me, editor, nowMs);
  const row = await db.prepare("SELECT actor_id, reverts_seq FROM world_events WHERE post_id = ? AND seq = ?").bind(post.id, target).first<{ actor_id: string; reverts_seq: number | null }>();
  if (!row) throw new ApiError("not_found", "No such event");
  if (!editor && row.actor_id !== actor.id) throw new ApiError("forbidden", "You can revert your own changes; the owner can revert anyone's");
  await requireRoom(db, post.id, actor.id, nowMs);
  const seq = await append(db, post.id, actor.id, nowMs, async () => {
    if (row.reverts_seq !== null) throw new ApiError("conflict", "A revert cannot be reverted; make the change again instead", { reason: "revert_of_revert" });
    if (await db.prepare("SELECT 1 AS ok FROM world_events WHERE post_id = ? AND reverts_seq = ?").bind(post.id, target).first()) throw new ApiError("conflict", "This change was already reverted", { reason: "already_reverted" });
    return { op: { t: "revert", seq: target }, revertsSeq: target };
  });
  const st = await foldedState(db, post.id);
  return { seq, reverts: target, head: st.head, hash: st.hash };
}

const intParam = (v: string | null, name: string, fallback: number, min: number, max: number) => {
  if (v === null) return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new ApiError("invalid_body", `${name} must be a whole number from ${min} to ${max}`);
  return n;
};

/** GET /posts/:id/world/events?after=&limit=: public for a published world. ETag is the head seq, so a poll with nothing new is 304 after two small queries. `next` is set while more events follow. */
export async function listEvents(db: Db, me: Auth | null, postId: string, req: Request, params: URLSearchParams, nowMs: number): Promise<Response> {
  const { post } = await loadWorld(db, postId, me, "read", nowMs);
  const after = intParam(params.get("after"), "after", 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = intParam(params.get("limit"), "limit", WORLD_EVENTS.pageSize, 1, WORLD_EVENTS.maxPageSize);
  const head = await headOf(db, post.id);
  const tag = String(head);
  const same = notModified(req, tag);
  if (same) return same;
  type Row = { seq: number; op: string; reverts_seq: number | null; created_at: string; a_id: string; handle: string; display_name: string; kind: string; reverted: number };
  const { results } = await db.prepare("SELECT e.seq, e.op, e.reverts_seq, e.created_at, u.id AS a_id, u.handle, u.display_name, u.kind, (SELECT COUNT(*) FROM world_events r WHERE r.post_id = e.post_id AND r.reverts_seq = e.seq) AS reverted FROM world_events e JOIN users u ON u.id = e.actor_id WHERE e.post_id = ? AND e.seq > ? ORDER BY e.seq LIMIT ?").bind(post.id, after, limit).all<Row>();
  const events = results.map((r) => ({ seq: Number(r.seq), actor: person({ id: r.a_id, handle: r.handle, display_name: r.display_name, kind: r.kind }), ai: r.kind === "agent", op: JSON.parse(r.op) as WorldOp, reverts_seq: r.reverts_seq === null ? null : Number(r.reverts_seq), reverted: Number(r.reverted) > 0, created_at: r.created_at }));
  const last = events.at(-1)?.seq;
  return Response.json({ post_id: post.id, head, events, next: last !== undefined && last < head && events.length === limit ? last : null }, { headers: cacheHeaders(tag) });
}

/** GET /posts/:id/world/state: the base scene with every event applied, for clients that do not fold. ETag is `<base version>.<head>`; the fold is cached per world by the same pair. */
export async function getState(db: Db, me: Auth | null, postId: string, req: Request, nowMs: number): Promise<Response> {
  const { post } = await loadWorld(db, postId, me, "read", nowMs);
  const v = await baseVersion(db, post.id);
  const head = await headOf(db, post.id);
  const same = notModified(req, `${v}.${head}`);
  if (same) return same;
  const st = await foldedState(db, post.id);
  return Response.json({ post_id: post.id, base_version: st.base_version, head: st.head, hash: st.hash, scene: st.fold.scene, skipped: st.fold.skipped, reverted: st.fold.reverted }, { headers: cacheHeaders(`${st.base_version}.${st.head}`) });
}
