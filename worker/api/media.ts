import type { Db } from "./db";
import { validateUpload, LIMITS } from "../validate";
import { ApiError, type ErrorCode } from "./errors";
import { capStream } from "./import";

/** The part of an R2 bucket we use, so tests can swap in memory. The uploads bucket is private: only this Worker can read or write it. */
export interface Bucket {
  /** `size` is the byte length when `body` is a stream; S3 needs it up front (R2 reads it from the request). */
  put(key: string, body: ReadableStream | ArrayBuffer | ArrayBufferView | string, opts?: { httpMetadata?: { contentType?: string }; size?: number }): Promise<unknown>;
  head(key: string): Promise<{ size: number } | null>;
  get(key: string, opts?: { range?: { offset: number; length: number } }): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; /** Present on whole-object reads, so a download can be piped instead of buffered. */ body?: ReadableStream } | null>;
  delete(key: string): Promise<unknown>;
}

/** Hard ceiling for an original upload: the free plan's request body limit is 100 MB. Per-format caps are enforced by the validator (TRI-10). */
export const MAX_ORIGINAL_BYTES = LIMITS.maxOriginalBytes;
export const ORIGINAL_TYPES = ["glb", "ply", "spz", "splat"] as const;

export interface Media {
  id: string;
  post_id: string;
  original_key: string;
  filename: string;
  content_type: string | null;
  bytes_original: number;
  uploaded_at: string | null;
  error_code: string | null;
}

export interface NewMedia { filename: string; bytes: number; content_type: string | null }

export function parseNewMedia(body: unknown): NewMedia {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof body !== "object" || body === null) throw new ApiError("invalid_body", "Body must be a JSON object");
  if (typeof b.filename !== "string" || !/^[^/\\]{1,200}$/.test(b.filename)) throw new ApiError("invalid_body", "filename must be 1 to 200 characters, without slashes");
  const ext = b.filename.split(".").pop()?.toLowerCase() ?? "";
  if (!(ORIGINAL_TYPES as readonly string[]).includes(ext)) throw new ApiError("unsupported_type", `Upload one of: ${ORIGINAL_TYPES.map((t) => "." + t).join(", ")}`);
  if (!Number.isInteger(b.bytes) || (b.bytes as number) < 1) throw new ApiError("invalid_body", "bytes must be a positive whole number");
  if ((b.bytes as number) > MAX_ORIGINAL_BYTES) throw new ApiError("file_too_large", `Files can be at most ${MAX_ORIGINAL_BYTES / 1024 / 1024} MB`);
  return { filename: b.filename, bytes: b.bytes as number, content_type: typeof b.content_type === "string" ? b.content_type.slice(0, 100) : null };
}

/** Private keys only: everything an upload writes lives under `uploads/`, never in a public bucket. */
export const originalKey = (postId: string, mediaId: string, filename: string): string => `uploads/${postId}/${mediaId}/original.${filename.split(".").pop()!.toLowerCase()}`;

export async function createMedia(db: Db, postId: string, m: NewMedia, id: string = crypto.randomUUID()): Promise<Media> {
  await db
    .prepare("INSERT INTO media (id, post_id, original_key, filename, content_type, bytes_original) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, postId, originalKey(postId, id, m.filename), m.filename, m.content_type, m.bytes)
    .run();
  await db.prepare("UPDATE posts SET approved_at = NULL, approved_by = NULL WHERE id = ? AND status = 'draft'").bind(postId).run(); // new content on a scheduled post needs a fresh approval (TRI-70)
  return (await getMedia(db, id))!;
}

export const getMedia = (db: Db, id: string): Promise<Media | null> => db.prepare("SELECT * FROM media WHERE id = ?").bind(id).first<Media>();

/** Streams the request body into the private bucket. The declared size must match what arrives. */
export async function storeOriginal(db: Db, bucket: Bucket, media: Media, req: Request): Promise<Media> {
  if (media.uploaded_at) throw new ApiError("already_uploaded", "This file was already uploaded; start a new upload");
  const len = req.headers.get("content-length");
  if (len === null) throw new ApiError("length_required", "Send a Content-Length header");
  if (Number(len) !== media.bytes_original) throw new ApiError("size_mismatch", `Expected ${media.bytes_original} bytes, got ${len}`);
  if (!req.body) throw new ApiError("invalid_body", "Empty upload");
  await bucket.put(media.original_key, capStream(req.body, media.bytes_original), { httpMetadata: { contentType: media.content_type ?? "application/octet-stream" }, size: media.bytes_original });
  const stored = await bucket.head(media.original_key);
  if (stored?.size !== media.bytes_original) throw new ApiError("size_mismatch", "The upload was cut short; try again");

  // Early check on the first bytes (the optimizer repeats it on the whole file). A rejected file is deleted, not kept.
  const ext = media.filename.split(".").pop()!.toLowerCase();
  const headBytes = Math.min(media.bytes_original, ext === "glb" ? 20 + LIMITS.earlyJsonBytes : ext === "ply" ? 65536 : ext === "spz" ? 4096 : 0);
  const head = headBytes ? new Uint8Array(await (await bucket.get(media.original_key, { range: { offset: 0, length: headBytes } }))!.arrayBuffer()) : new Uint8Array(0);
  const verdict = await validateUpload(media.filename, media.bytes_original, head, { early: true });
  if (!verdict.ok) {
    await bucket.delete(media.original_key);
    await db.prepare("UPDATE media SET error_code = ? WHERE id = ?").bind(verdict.code, media.id).run();
    throw new ApiError(verdict.code as ErrorCode, verdict.message);
  }
  await db
    .prepare("UPDATE media SET uploaded_at = ?, triangles = ?, splats = ? WHERE id = ?")
    .bind(new Date().toISOString(), verdict.info.triangles ?? null, verdict.info.splats ?? null, media.id)
    .run();
  return (await getMedia(db, media.id))!;
}
