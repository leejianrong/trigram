import type { Db } from "./db";
import { ApiError, type ErrorCode } from "./errors";
import { creditLine } from "./library";
import type { Bucket } from "./media";
import { canEditPost, editDenied } from "./groups";
import { getPost, type Post } from "./posts";
import { hit } from "./ratelimit";
import { goneError } from "./social";
import { RATE, SCENE } from "../limits";
import { parseSceneJson, SceneError, type Scene } from "../validate/scene";

/** Scene errors as the API's typed errors: same code, the path/budget/value/limit/suggestion fields carried along. */
export const asApiError = (e: SceneError): ApiError => new ApiError(e.code as ErrorCode, e.message, { ...e.detail });

interface SceneRow { id: string; post_id: string; version: number; owner_id: string; doc: string; created_at: string }

/** Reads a request body as text with a hard cap: refused from Content-Length before reading, and again while reading (a lying or absent header cannot get past it). */
export async function readCappedText(req: Request, max: number, what = "A scene"): Promise<string> {
  const len = req.headers.get("content-length");
  if (len !== null && Number(len) > max) throw new ApiError("file_too_large", `${what} is at most ${max / 1024} KB`);
  if (!req.body) throw new ApiError("invalid_body", "Empty body");
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (const reader = req.body.getReader(); ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      throw new ApiError("file_too_large", `${what} is at most ${max / 1024} KB`);
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder().decode(all);
}

/** The world post the caller can edit (their own, or their group's), or the right error (404, 410, 403, 422 for an asset post). */
async function ownWorld(db: Db, postId: string, who: string, nowMs: number = Date.now()): Promise<Post> {
  const post = await getPost(db, postId);
  if (!post) throw new ApiError("not_found", "No such post");
  if (post.status === "removed") throw goneError();
  if (!(await canEditPost(db, who, post, nowMs))) throw await editDenied(db, who, post, "This is not your post", nowMs);
  if (post.kind !== "world") throw new ApiError("invalid_body", "Only a world post has a scene");
  return post;
}

/** PUT: stores a new immutable version of the post's scene. The document is validated and normalised (unknown fields dropped, numbers clamped); what is stored is the normalised JSON. */
export async function putScene(db: Db, owner: string, postId: string, req: Request, nowMs: number = Date.now()) {
  const post = await ownWorld(db, postId, owner, nowMs);
  let scene: Scene;
  try {
    scene = parseSceneJson(await readCappedText(req, SCENE.maxDocBytes));
  } catch (e) {
    throw e instanceof SceneError ? asApiError(e) : e;
  }
  // A remix keeps its lineage in every version it saves. The validator drops any derivedFrom or lineage the client sent; these two come from the post row (TRI-63, ADR-0012 #6).
  const fork = await db.prepare("SELECT p.forked_from_post AS f, p.lineage_depth, s.id AS scene_id FROM posts p JOIN scenes s ON s.post_id = p.forked_from_post AND s.version = p.forked_from_version WHERE p.id = ?").bind(post.id).first<{ f: string; lineage_depth: number; scene_id: string }>();
  const doc = JSON.stringify(fork ? { ...scene, derivedFrom: { post: fork.f, scene: fork.scene_id }, lineage: Number(fork.lineage_depth) } : scene);
  const id = crypto.randomUUID();
  try {
    await db.prepare("INSERT INTO scenes (id, post_id, version, owner_id, doc) VALUES (?, ?, (SELECT COALESCE(MAX(version), 0) + 1 FROM scenes WHERE post_id = ?), ?, ?)").bind(id, post.id, post.id, owner, doc).run();
  } catch {
    throw new ApiError("conflict", "Another save of this scene happened at the same time; try again");
  }
  const row = (await db.prepare("SELECT id, post_id, version, owner_id, doc, created_at FROM scenes WHERE id = ?").bind(id).first<SceneRow>())!;
  return { post_id: post.id, version: Number(row.version), bytes: new TextEncoder().encode(doc).length, created_at: row.created_at };
}

/** GET: the owner reads any version (default the latest); everyone else, on a published post, the latest version that compiled (a draft edit is not leaked). */
export async function getScene(db: Db, postId: string, viewer: string | undefined, version: string | null) {
  const post = await getPost(db, postId);
  if (post?.status === "removed") throw goneError();
  if (!post || (post.status !== "published" && !(await canEditPost(db, viewer, post)))) throw new ApiError("not_found", "No such post");
  if (post.kind !== "world") throw new ApiError("not_found", "This post has no scene");
  const owner = await canEditPost(db, viewer, post);
  let v: number | null = null;
  if (version !== null) {
    v = Number(version);
    if (!Number.isInteger(v) || v < 1) throw new ApiError("invalid_body", "version must be a whole number from 1");
    if (!owner) throw new ApiError("forbidden", "Only the owner can read a chosen version");
  }
  const row = owner
    ? await db.prepare(`SELECT id, post_id, version, doc, created_at FROM scenes WHERE post_id = ?${v === null ? "" : " AND version = ?"} ORDER BY version DESC LIMIT 1`).bind(...(v === null ? [post.id] : [post.id, v])).first<SceneRow>()
    : await db.prepare("SELECT s.id, s.post_id, s.version, s.doc, s.created_at FROM scenes s JOIN scene_compiles c ON c.scene_id = s.id WHERE s.post_id = ? AND c.status = 'ok' ORDER BY s.version DESC LIMIT 1").bind(post.id).first<SceneRow>();
  if (!row) throw new ApiError("not_found", "This post has no scene yet");
  return { post_id: post.id, version: Number(row.version), created_at: row.created_at, scene: JSON.parse(row.doc) as Scene };
}

// ---- resolving the pinned assets ----

export interface FoundAsset { key: string; id: string; version: number; title: string; credit_author: string; licence: string; tri_count: number | null; optimized_key: string; bytes: number }
export interface MissingAsset { instance: string; asset: string; version: number; reason: string }
interface AssetRow { id: string; version: number; title: string; credit_author: string; licence: string; tri_count: number | null; in_library: number; removed_at: string | null; p_status: string; u_off: string | null; optimized_key: string | null; poster_key: string | null; format: string | null; bytes: number | null }

/**
 * Looks up each distinct pinned `asset@version` of a scene (at most SCENE.maxAssets, one query each). An asset is usable when its version exists, is in the library, is not
 * removed, its post is published and its author active, and the delivered glb exists. The scene author may use any such asset (ADR-0014): there is no per-author check.
 */
export async function resolveAssets(db: Db, scene: Scene): Promise<{ found: FoundAsset[]; missing: MissingAsset[] }> {
  const found: FoundAsset[] = [];
  const missing: MissingAsset[] = [];
  const seen = new Map<string, string>();
  for (const i of scene.instances) {
    const key = `${i.asset}@${i.version}`;
    const first = seen.get(key);
    if (first !== undefined) continue;
    seen.set(key, i.id);
    const r = await db
      .prepare("SELECT a.id, a.version, a.title, a.credit_author, a.licence, a.tri_count, a.in_library, a.removed_at, p.status AS p_status, u.disabled_at AS u_off, m.optimized_key, m.poster_key, m.format, m.bytes_optimized AS bytes FROM assets a JOIN posts p ON p.id = a.post_id JOIN users u ON u.id = a.owner_id JOIN media m ON m.id = a.glb_media_id WHERE a.id = ? AND a.version = ?")
      .bind(i.asset, i.version)
      .first<AssetRow>();
    const why = !r ? "no such asset version" : r.removed_at !== null || r.p_status === "removed" || r.u_off !== null ? "removed" : Number(r.in_library) !== 1 || r.p_status !== "published" ? "not in the library" : !r.optimized_key || !r.poster_key || r.format !== "glb" || r.bytes === null ? "not delivered yet" : null;
    if (why || !r) missing.push({ instance: i.id, asset: i.asset, version: i.version, reason: why ?? "unavailable" });
    else found.push({ key, id: r.id, version: Number(r.version), title: r.title, credit_author: r.credit_author, licence: r.licence, tri_count: r.tri_count === null ? null : Number(r.tri_count), optimized_key: r.optimized_key!, bytes: Number(r.bytes) });
  }
  return { found, missing };
}

export const sceneAssetMeta = (a: FoundAsset) => ({ id: a.id, version: a.version, title: a.title, author: a.credit_author, licence: a.licence, credit_line: creditLine({ title: a.title, credit_author: a.credit_author, licence: a.licence }), ...(a.tri_count !== null ? { triangles: a.tri_count } : {}) });

// ---- publish ----

/**
 * POST: starts compiling one scene version (default the latest) into the world's glb. Checks the pinned assets now (422 `asset_unavailable` names every bad instance),
 * stores the scene JSON in the private bucket as the media row's original, and hands the media id to the queue. Nothing is published here: the post publishes when the
 * compile succeeds, by the same rules as an upload (a scheduled post waits for its time, an agent's for approval).
 */
export async function publishScene(db: Db, uploads: Bucket, enqueue: ((mediaId: string) => void) | undefined, owner: string, postId: string, body: unknown, nowMs: number) {
  const post = await ownWorld(db, postId, owner, nowMs);
  if (!enqueue) throw new ApiError("not_supported", "Compiling scenes needs the optimizer pod, which this deployment does not have");
  const asked = (body as { version?: unknown } | null)?.version;
  if (asked !== undefined && (typeof asked !== "number" || !Number.isInteger(asked) || asked < 1)) throw new ApiError("invalid_body", "version must be a whole number from 1");
  const s = await db.prepare(`SELECT s.id, s.version, s.doc, c.status AS c_status FROM scenes s LEFT JOIN scene_compiles c ON c.scene_id = s.id WHERE s.post_id = ?${asked === undefined ? "" : " AND s.version = ?"} ORDER BY s.version DESC LIMIT 1`).bind(...(asked === undefined ? [post.id] : [post.id, asked])).first<{ id: string; version: number; doc: string; c_status: string | null }>();
  if (!s) throw new ApiError("not_found", "This post has no scene to publish; PUT one first");
  if (s.c_status === "pending" || s.c_status === "ok") throw new ApiError("conflict", s.c_status === "ok" ? "This scene version is already compiled; save a new version to change the world" : "This scene version is already compiling");
  const scene = parseSceneJson(s.doc);
  const { missing } = await resolveAssets(db, scene);
  if (missing.length) throw new ApiError("asset_unavailable", `${missing.length} asset${missing.length === 1 ? " is" : "s are"} not available in the library`, { unavailable: missing });
  if (!(await hit(db, `sp:${owner}`, RATE.scenePublishesPerHour, 3600, nowMs))) throw new ApiError("rate_limited", `You can compile at most ${RATE.scenePublishesPerHour} scenes an hour`, { retry_after: 3600 - (Math.floor(nowMs / 1000) % 3600) });
  const mediaId = crypto.randomUUID();
  const key = `scenes/${post.id}/${s.version}-${mediaId}.json`;
  const bytes = new TextEncoder().encode(s.doc);
  await uploads.put(key, bytes, { httpMetadata: { contentType: "application/json" }, size: bytes.length });
  await db.prepare("DELETE FROM scene_compiles WHERE scene_id = ? AND status = 'failed'").bind(s.id).run(); // a failed compile can be tried again
  await db.prepare("INSERT INTO media (id, post_id, original_key, filename, content_type, bytes_original, uploaded_at) VALUES (?, ?, ?, 'scene.json', 'application/json', ?, ?)").bind(mediaId, post.id, key, bytes.length, new Date(nowMs).toISOString()).run();
  await db.prepare("INSERT INTO scene_compiles (scene_id, media_id, status, updated_at) VALUES (?, ?, 'pending', ?)").bind(s.id, mediaId, new Date(nowMs).toISOString()).run();
  await db.prepare("UPDATE posts SET approved_at = NULL, approved_by = NULL WHERE id = ? AND status = 'draft'").bind(post.id).run(); // new content on a scheduled post needs a fresh approval (TRI-70)
  enqueue(mediaId);
  return { post_id: post.id, scene_version: Number(s.version), media_id: mediaId, compile: { status: "pending" as const } };
}

// ---- what a world post shows ----

export interface Credit { asset_id: string; version: number; title: string; author: string; licence: string; credit_line: string }
interface CompileRow { status: "pending" | "ok" | "failed"; error: string | null; report: string | null; licence_defaulted: number; version: number; media_error: string | null }

/**
 * The scene fields of a world post (ADR-0012 #6): `credits` and `share_alike` of the delivered media for everyone who can see the post, and `compile` (status of the
 * latest scene version, with the typed error when it failed) for the owner only.
 */
export interface SceneFields { credits?: Credit[]; share_alike?: boolean; licence_defaulted?: boolean; compile?: { status: "pending" | "ok" | "failed"; scene_version: number; error?: unknown } }
export async function sceneFields(db: Db, post: Post, viewer: string | undefined): Promise<SceneFields> {
  if (post.kind !== "world") return {};
  const out: SceneFields = {};
  if (post.media_id) {
    const c = await db.prepare("SELECT report, licence_defaulted FROM scene_compiles WHERE media_id = ? AND status = 'ok'").bind(post.media_id).first<{ report: string; licence_defaulted: number }>();
    if (c) {
      const report = JSON.parse(c.report) as { credits: Credit[]; share_alike: boolean };
      out.credits = report.credits;
      out.share_alike = report.share_alike;
      out.licence_defaulted = Number(c.licence_defaulted) === 1;
    }
  }
  if (await canEditPost(db, viewer, post)) {
    const r = await db.prepare("SELECT c.status, c.error, c.report, c.licence_defaulted, s.version, m.error_code AS media_error FROM scene_compiles c JOIN scenes s ON s.id = c.scene_id JOIN media m ON m.id = c.media_id WHERE s.post_id = ? ORDER BY s.version DESC LIMIT 1").bind(post.id).first<CompileRow>();
    if (r) {
      const failed = r.status === "failed" || (r.status === "pending" && r.media_error !== null);
      out.compile = { status: failed ? "failed" : r.status, scene_version: Number(r.version), ...(failed ? { error: r.error ? JSON.parse(r.error) : { code: r.media_error, message: "The compile could not run; try publishing again" } } : {}) };
    }
  }
  return out;
}
