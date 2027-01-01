import type { Db } from "./db";
import type { Bucket } from "./media";
import type { Post } from "./posts";

export type Viewer = { id: string; kind: string } | null;
export type DownloadAccess = { ok: true } | { ok: false; reason: "unauthenticated" | "forbidden" | "gone" | "not_found" };

/**
 * The one rule for getting a file beyond the viewer (ADR-0004). The store milestone extends this function (paid and purchased); ADR-0014's
 * delivery protection plugs in at the serve step in `serveOriginal`, not here: this answers only "may this viewer have the original".
 *
 * Checked top to bottom, first match wins:
 *   status removed                      -> gone         everyone, owner and anonymous included (takedown, TRI-18)
 *   status draft, viewer is not owner   -> not_found    drafts do not exist for others, so guessed ids leak nothing
 *   viewer is null                      -> unauthenticated   ADR-0004 is silent on anonymous downloads: sign-in required (QUESTIONS A22)
 *   viewer can edit the post (`editor`)  -> ok           always, whatever the flag (draft or published)
 *   download_allowed                    -> ok           published posts only, by now
 *   otherwise                           -> forbidden
 */
export function canDownload(viewer: Viewer, post: Pick<Post, "owner_id" | "download_allowed" | "status">, editor: boolean = viewer !== null && viewer.id === post.owner_id): DownloadAccess {
  if (post.status === "removed") return { ok: false, reason: "gone" };
  const owner = editor; // the owner, or a member who can edit the post (canEditPost): the router asks, this stays pure
  if (post.status !== "published" && !owner) return { ok: false, reason: "not_found" };
  if (!viewer) return { ok: false, reason: "unauthenticated" };
  if (owner || post.download_allowed) return { ok: true };
  return { ok: false, reason: "forbidden" };
}

/** Keeps a title usable as a file name: an ASCII fallback for `filename=` and the full UTF-8 name for `filename*=` (RFC 5987/6266). No CR, LF, quotes, slashes or control characters survive in either. */
export function contentDisposition(title: string, ext: string): string {
  const clean = title.normalize("NFC").replace(/[\p{Cc}\p{Cf}\u2028\u2029"\\/:*?<>|%;]/gu, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "").slice(0, 80).trim() || "download";
  const ascii = clean.normalize("NFKD").replace(/[^A-Za-z0-9 ._-]/g, "_").replace(/_+/g, "_").trim() || "download";
  const star = encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}.${ext}"; filename*=UTF-8''${star}.${ext}`;
}

/** Licence deeds by SPDX id; all rights reserved has none. */
const SPDX: Record<string, string> = {
  "CC0-1.0": "https://creativecommons.org/publicdomain/zero/1.0/",
  "CC-BY-4.0": "https://creativecommons.org/licenses/by/4.0/",
  "CC-BY-SA-4.0": "https://creativecommons.org/licenses/by-sa/4.0/",
  "CC-BY-NC-4.0": "https://creativecommons.org/licenses/by-nc/4.0/",
};

/** Licence notice for a post: the attribution line is what CC-BY asks users to keep ("Title by Author, licence"). */
export function licenseNotice(post: Pick<Post, "id" | "title" | "owner_handle" | "owner_name" | "license">) {
  const author = post.owner_name || post.owner_handle;
  return { post_id: post.id, title: post.title, author_handle: post.owner_handle, author, license: post.license, license_url: SPDX[post.license] ?? null, attribution: `${post.title} by ${author}, ${post.license === "ARR" ? "all rights reserved" : post.license}` };
}

/** The post's original: the current media revision if it was uploaded, else the newest uploaded one. The key must sit under this post's private prefix. */
export async function originalFor(db: Db, post: Pick<Post, "id" | "media_id">) {
  const m = await db.prepare("SELECT original_key, bytes_original FROM media WHERE post_id = ? AND uploaded_at IS NOT NULL ORDER BY (id = ?) DESC, uploaded_at DESC LIMIT 1").bind(post.id, post.media_id ?? "").first<{ original_key: string; bytes_original: number }>();
  return m && m.original_key.startsWith(`uploads/${post.id}/`) && !m.original_key.includes("..") ? m : null;
}

/** Streams the immutable original from the private bucket; the Worker never holds the file in memory. HEAD gets the same headers without a body. */
export async function serveOriginal(bucket: Bucket, post: Post, media: { original_key: string; bytes_original: number }, head: boolean): Promise<Response | null> {
  const ext = media.original_key.split(".").pop()!.toLowerCase();
  const deed = licenseNotice(post).license_url;
  const headers: Record<string, string> = {
    "content-type": "application/octet-stream",
    "content-disposition": contentDisposition(post.title, ext),
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
    link: [`</api/v1/posts/${post.id}/license>; rel="license"; type="application/json"`, ...(deed ? [`<${deed}>; rel="license"`] : [])].join(", "),
    "content-length": String(media.bytes_original),
  };
  if (head) return (await bucket.head(media.original_key)) ? new Response(null, { headers }) : null;
  const obj = await bucket.get(media.original_key);
  return obj?.body ? new Response(obj.body, { headers }) : null;
}
