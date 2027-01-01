import type { Auth } from "./auth";
import type { Db } from "./db";
import { ApiError } from "./errors";
import type { Bucket } from "./media";
import { canEditPost, postOwner } from "./groups";
import { getPost, REMIX_LICENCES, type Post } from "./posts";
import { hit } from "./ratelimit";
import { goneError } from "./social";
import { readCappedText } from "./scenes";
import { ASSET_DOC, LIBRARY, RATE, REMIX } from "../limits";
import { parseAssetDocJson, type AssetDoc } from "../validate/assetDoc";

/**
 * Asset source documents (TRI-102, ADR-0012 addendum "Asset source documents", docs/assets.md). An asset is authored as a small JSON document of primitives; the optimizer
 * pod compiles it into the asset's glb. The asset is the asset POST (`POST /posts`, kind asset) and its id is `a-<post id>`: `PUT /assets/:id/doc` saves a new document version
 * on your own asset, and on someone else's it makes a NEW asset derived from it (ADR-0012 #6), never a version of theirs. Nothing is public until the compile succeeds.
 */

const postOf = (assetId: string): string => {
  const m = /^a-([\w-]{1,80})$/.exec(assetId);
  if (!m) throw new ApiError("not_found", "No such asset");
  return m[1]!;
};

/** The asset post, with the right error for a missing, removed or non-asset post. A draft is invisible to everyone but its owner. */
async function assetPost(db: Db, assetId: string, viewer: string): Promise<Post> {
  const post = await getPost(db, postOf(assetId));
  if (!post) throw new ApiError("not_found", "No such asset");
  if (post.status === "removed") throw goneError();
  if (post.status !== "published" && !(await canEditPost(db, viewer, post))) throw new ApiError("not_found", "No such asset");
  if (post.kind !== "asset") throw new ApiError("invalid_body", "Only an asset post has a source document");
  return post;
}

const retryAfter = (nowMs: number) => 3600 - (Math.floor(nowMs / 1000) % 3600);

/**
 * PUT: stores a new document version and starts compiling it. Returns at once (202): the asset's new version appears in the library when the compile succeeds, or the
 * failure is on GET /assets/:id/doc (owner). 501 on a deployment without the optimizer pod (the Worker), before anything is stored.
 * A caller who is not the owner gets a new asset that starts as this document, when the source is published, its licence allows remixing, the owner has not turned it off,
 * and it has a source document. The new asset keeps the licence (CC-BY-SA stays locked), records `derivedFrom`, and its compiled `credits` list the ancestors.
 */
export async function putAssetDoc(db: Db, uploads: Bucket, enqueue: ((mediaId: string) => void) | undefined, me: Auth, assetId: string, req: Request, nowMs: number, groupId?: string | null) {
  if (!enqueue) throw new ApiError("not_supported", "Compiling assets needs the optimizer pod, which this deployment does not have");
  const text = await readCappedText(req, ASSET_DOC.maxBytes, "An asset document");
  const parsed = parseAssetDocJson(text);
  if (!parsed.ok) {
    if (parsed.errors[0]?.code === "too_large") throw new ApiError("file_too_large", parsed.errors[0].message);
    throw new ApiError("asset_doc_invalid", `The document has ${parsed.errors.length} problem${parsed.errors.length === 1 ? "" : "s"}; first: ${parsed.errors[0]!.path}: ${parsed.errors[0]!.message}`, { errors: parsed.errors });
  }
  const src = await assetPost(db, assetId, me.id);
  const mine = await canEditPost(db, me, src, nowMs);
  let derived: { asset: string; version: number } | undefined;
  let post = src;
  let created: string | null = null;
  if (!mine) {
    // Someone else's asset: the licence decides first, then the owner's switch (same order as a world remix, worker/api/remix.ts).
    const author = await db.prepare("SELECT disabled_at FROM users WHERE id = ?").bind(src.owner_id).first<{ disabled_at: string | null }>();
    if (author?.disabled_at) throw new ApiError("not_found", "No such asset");
    if (!REMIX_LICENCES.includes(src.license)) throw new ApiError("remix_not_allowed", `This asset is licensed ${src.license}, which does not allow remixing`);
    if (!src.remix_enabled) throw new ApiError("remix_not_allowed", "The owner has turned remixes off for this asset");
    const v = await db.prepare("SELECT version FROM assets WHERE post_id = ? AND removed_at IS NULL AND source_kind = 'doc' ORDER BY version DESC LIMIT 1").bind(src.id).first<{ version: number }>();
    if (!v) throw new ApiError("not_remixable", "This asset has no source document to edit, so it cannot be remixed");
    const meta = (await db.prepare("SELECT lineage_depth, root_post, sa_locked FROM posts WHERE id = ?").bind(src.id).first<{ lineage_depth: number; root_post: string | null; sa_locked: number }>())!;
    const depth = Number(meta.lineage_depth) + 1;
    if (depth > REMIX.maxDepth) throw new ApiError("remix_too_deep", `A remix chain is at most ${REMIX.maxDepth} deep`);
    derived = { asset: assetId, version: Number(v.version) };
    if (!(await hit(db, `ad:${me.id}`, RATE.assetDocsPerHour, 3600, nowMs))) throw new ApiError("rate_limited", `You can save at most ${RATE.assetDocsPerHour} asset documents an hour`, { retry_after: retryAfter(nowMs) });
    const asOwner = await postOwner(db, me, groupId ?? undefined, nowMs); // a derived asset can be published as a group the caller posts in
    created = crypto.randomUUID();
    const sa = src.license === "CC-BY-SA-4.0" || Number(meta.sa_locked) === 1;
    await db.prepare("INSERT INTO posts (id, owner_id, created_by, kind, title, description, tags, license, download_allowed, lib_add, in_feed, forked_from_post, forked_from_version, lineage_depth, root_post, sa_locked) VALUES (?, ?, ?, 'asset', ?, '', '[]', ?, 0, ?, 1, ?, ?, ?, ?, ?)")
      .bind(created, asOwner, me.id, `Remix of ${src.title}`.slice(0, 120), src.license, LIBRARY.contributeByDefault ? 1 : 0, src.id, derived.version, depth, meta.root_post ?? src.id, sa ? 1 : 0).run();
    post = { ...src, id: created };
  } else {
    if (!(await hit(db, `ad:${me.id}`, RATE.assetDocsPerHour, 3600, nowMs))) throw new ApiError("rate_limited", `You can save at most ${RATE.assetDocsPerHour} asset documents an hour`, { retry_after: retryAfter(nowMs) });
    // An asset that is itself derived keeps its lineage in every version it saves (the validator dropped any derivedFrom the client sent).
    const f = await db.prepare("SELECT forked_from_post AS f, forked_from_version AS v FROM posts WHERE id = ?").bind(post.id).first<{ f: string | null; v: number | null }>();
    if (f?.f && f.v !== null) derived = { asset: `a-${f.f}`, version: Number(f.v) };
  }
  const doc: AssetDoc = { ...parsed.doc, ...(derived ? { derivedFrom: derived } : {}) };
  const stored = JSON.stringify(doc);
  const bytes = new TextEncoder().encode(stored);
  const mediaId = crypto.randomUUID();
  const docId = crypto.randomUUID();
  const version = Number((await db.prepare("SELECT COALESCE(MAX(version), 0) + 1 AS v FROM asset_docs WHERE post_id = ?").bind(post.id).first<{ v: number }>())!.v);
  const key = `assetdocs/${post.id}/${version}-${mediaId}.json`;
  const at = new Date(nowMs).toISOString();
  try {
    await uploads.put(key, bytes, { httpMetadata: { contentType: "application/json" }, size: bytes.length });
    await db.prepare("INSERT INTO media (id, post_id, original_key, filename, content_type, bytes_original, uploaded_at) VALUES (?, ?, ?, 'asset.json', 'application/json', ?, ?)").bind(mediaId, post.id, key, bytes.length, at).run();
    try {
      await db.prepare("INSERT INTO asset_docs (id, post_id, version, owner_id, doc, media_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)").bind(docId, post.id, version, me.id, stored, mediaId, at, at).run();
    } catch {
      await db.prepare("DELETE FROM media WHERE id = ?").bind(mediaId).run();
      throw new ApiError("conflict", "Another save of this asset happened at the same time; try again");
    }
  } catch (e) {
    await uploads.delete(key).catch(() => undefined);
    if (created) await db.prepare("DELETE FROM posts WHERE id = ?").bind(created).run(); // no half-made remix
    throw e;
  }
  await db.prepare("UPDATE posts SET approved_at = NULL, approved_by = NULL WHERE id = ? AND status = 'draft'").bind(post.id).run(); // new content on a scheduled post needs a fresh approval (TRI-70)
  enqueue(mediaId);
  return { asset_id: `a-${post.id}`, post_id: post.id, version, media_id: mediaId, derived: created !== null, ...(derived ? { derived_from: derived } : {}), compile: { status: "pending" as const } };
}

/**
 * GET: the owner gets the latest saved document with its compile status (`pending`, `ok`, `failed` with the typed error) and the library `asset_version` it became, if any.
 * Everyone else gets the document of the latest live version, when the asset is published and its licence and the owner's switch allow remixing (the same test a remix uses);
 * otherwise 403. An asset that was uploaded as a file has no document (404).
 */
export async function getAssetDoc(db: Db, assetId: string, viewer: string | undefined) {
  const post = await assetPost(db, assetId, viewer ?? "");
  if (await canEditPost(db, viewer, post)) {
    const r = await db.prepare("SELECT d.version, d.doc, d.status, d.error, a.version AS asset_version FROM asset_docs d LEFT JOIN assets a ON a.post_id = d.post_id AND a.glb_media_id = d.media_id WHERE d.post_id = ? ORDER BY d.version DESC LIMIT 1").bind(post.id).first<{ version: number; doc: string; status: "pending" | "ok" | "failed"; error: string | null; asset_version: number | null }>();
    if (!r) throw new ApiError("not_found", "This asset has no source document");
    return { asset_id: assetId, version: Number(r.version), asset_version: r.asset_version === null ? null : Number(r.asset_version), status: r.status, doc: JSON.parse(r.doc) as AssetDoc, ...(r.error ? { error: JSON.parse(r.error) as unknown } : {}) };
  }
  const author = await db.prepare("SELECT disabled_at FROM users WHERE id = ?").bind(post.owner_id).first<{ disabled_at: string | null }>();
  if (author?.disabled_at) throw new ApiError("not_found", "No such asset");
  if (!REMIX_LICENCES.includes(post.license) || !post.remix_enabled) throw new ApiError("forbidden", "The source of this asset is not available: its licence or its owner does not allow remixing");
  const r = await db.prepare("SELECT version, source_doc FROM assets WHERE post_id = ? AND removed_at IS NULL AND source_kind = 'doc' ORDER BY version DESC LIMIT 1").bind(post.id).first<{ version: number; source_doc: string }>();
  if (!r) throw new ApiError("not_found", "This asset has no source document");
  return { asset_id: assetId, version: Number(r.version), asset_version: Number(r.version), status: "ok" as const, doc: JSON.parse(r.source_doc) as AssetDoc };
}
