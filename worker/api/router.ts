import type { Db } from "./db";
import { ApiError, errorResponse, json } from "./errors";
import { capStream, fetchImport, filenameOf, parseImportUrl } from "./import";
import { createMedia, getMedia, parseNewMedia, storeOriginal, MAX_ORIGINAL_BYTES, type Bucket } from "./media";
import { checkQuota } from "./quota";
import { hit } from "./ratelimit";
import { requireHuman, type TurnstileEnv } from "./turnstile";
import { RATE } from "../limits";
import { createPost, getPost, listPublished, parseNewPost } from "./posts";

export interface ApiEnv extends TurnstileEnv {
  DB: Db;
  /** Private R2 bucket for uploaded originals. */
  UPLOADS: Bucket;
  /** Clock in ms, so tests can fix the day and the rate-limit window. */
  now?: () => number;
  /** "1" lets requests identify as any user with an `x-dev-user` header. Local and test only; unset in production. */
  DEV_AUTH?: string;
  /** Called (not awaited) once an original is stored, to start processing it. The Node server runs the optimizer pod here. */
  afterUpload?: (mediaId: string) => void;
}

/** The signed-in user id, or null. Real sign-in (TRI-13) replaces these two functions; nothing else changes. */
function maybeUser(req: Request, env: ApiEnv): string | null {
  return env.DEV_AUTH === "1" ? req.headers.get("x-dev-user") : null;
}
function currentUser(req: Request, env: ApiEnv): string {
  const id = maybeUser(req, env);
  if (!id) throw new ApiError("unauthenticated", "Sign in to do this");
  return id;
}

/** /api/v1 router. Every failure is `{ error: { code, message } }` with a stable code. */
export async function handleApi(req: Request, env: ApiEnv): Promise<Response> {
  try {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/v1/, "").replace(/\/$/, "") || "/";
    const method = req.method;
    const now = env.now?.() ?? Date.now();

    if (method !== "GET" && method !== "HEAD") {
      const who = maybeUser(req, env) ?? req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
      if (!(await hit(env.DB, `w:${who}`, RATE.writesPerMinute, 60, now))) throw new ApiError("rate_limited", `Slow down: at most ${RATE.writesPerMinute} writes a minute`);
    }

    if (path === "/config") return json({ turnstile_site_key: env.TURNSTILE_SITE_KEY ?? null });

    if (path === "/posts") {
      if (method === "POST") {
        const owner = currentUser(req, env);
        const body = await req.json().catch(() => { throw new ApiError("invalid_body", "Body must be valid JSON"); });
        await env.DB.prepare("INSERT INTO users (id, handle, display_name) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").bind(owner, owner, owner).run(); // dev stub: users appear on first use
        return json(await createPost(env.DB, owner, parseNewPost(body)), 201);
      }
      if (method === "GET") return json({ posts: await listPublished(env.DB, Number(url.searchParams.get("limit")) || 50) });
      throw new ApiError("method_not_allowed", `${method} is not supported on /posts`);
    }

    const m = /^\/posts\/([\w-]+)$/.exec(path);
    if (m) {
      if (method !== "GET") throw new ApiError("method_not_allowed", `${method} is not supported on /posts/:id`);
      const post = await getPost(env.DB, m[1]!);
      // A draft is private to its owner; to everyone else it does not exist.
      const visible = post && (post.status === "published" || maybeUser(req, env) === post.owner_id);
      if (!post || !visible) throw new ApiError("not_found", "No such post");
      return json(post);
    }

    // Start an upload: the owner declares the file, gets a media id and the URL to PUT the bytes to.
    const up = /^\/posts\/([\w-]+)\/media$/.exec(path);
    if (up) {
      if (method !== "POST") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const owner = currentUser(req, env);
      const post = await getPost(env.DB, up[1]!);
      if (!post) throw new ApiError("not_found", "No such post");
      if (post.owner_id !== owner) throw new ApiError("forbidden", "This is not your post");
      const body = await req.json().catch(() => { throw new ApiError("invalid_body", "Body must be valid JSON"); });
      const nm = parseNewMedia(body);
      await requireHuman(req, env);
      await checkQuota(env.DB, owner, nm.bytes, now);
      const media = await createMedia(env.DB, post.id, nm);
      return json({ media_id: media.id, upload_url: `/api/v1/media/${media.id}/content`, max_bytes: MAX_ORIGINAL_BYTES }, 201);
    }

    // Import: the Worker fetches a public file link for the owner, then handles it like an upload.
    const imp = /^\/posts\/([\w-]+)\/media\/import$/.exec(path);
    if (imp) {
      if (method !== "POST") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const owner = currentUser(req, env);
      const post = await getPost(env.DB, imp[1]!);
      if (!post) throw new ApiError("not_found", "No such post");
      if (post.owner_id !== owner) throw new ApiError("forbidden", "This is not your post");
      const body = (await req.json().catch(() => { throw new ApiError("invalid_body", "Body must be valid JSON"); })) as { url?: unknown };
      const url = parseImportUrl(body?.url);
      await requireHuman(req, env);
      const { res, bytes } = await fetchImport(env.fetch ?? fetch, url);
      await checkQuota(env.DB, owner, bytes, now);
      const media = await createMedia(env.DB, post.id, parseNewMedia({ filename: filenameOf(url), bytes }));
      const upload = new Request("https://import.invalid/", { method: "PUT", body: capStream(res.body!, bytes), headers: { "content-length": String(bytes) }, duplex: "half" } as RequestInit);
      const done = await storeOriginal(env.DB, env.UPLOADS, media, upload);
      env.afterUpload?.(done.id);
      return json({ media_id: done.id, bytes: done.bytes_original, uploaded_at: done.uploaded_at }, 201);
    }

    const put = /^\/media\/([\w-]+)\/content$/.exec(path);
    if (put) {
      if (method !== "PUT") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const owner = currentUser(req, env);
      const media = await getMedia(env.DB, put[1]!);
      const post = media && (await getPost(env.DB, media.post_id));
      if (!media || !post) throw new ApiError("not_found", "No such upload");
      if (post.owner_id !== owner) throw new ApiError("forbidden", "This is not your upload");
      const done = await storeOriginal(env.DB, env.UPLOADS, media, req);
      env.afterUpload?.(done.id);
      return json({ media_id: done.id, bytes: done.bytes_original, uploaded_at: done.uploaded_at });
    }

    throw new ApiError("not_found", "No such endpoint");
  } catch (e) {
    if (e instanceof ApiError) return errorResponse(e);
    console.error("api error", e);
    return errorResponse(new ApiError("internal", "Something went wrong"));
  }
}
