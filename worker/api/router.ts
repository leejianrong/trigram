import type { Db } from "./db";
import { createAgent, createAgentToken, listAgentTokens, requireOperator, revokeAgentToken, type OperatorEnv } from "./agents";
import { authenticate, checkCsrf, COOKIE, endAllSessions, endSession, getMe, readCookie, redeemToken, sessionCookie, type Auth } from "./auth";
import { ApiError, errorResponse, json } from "./errors";
import { capStream, fetchImport, filenameOf, parseImportUrl } from "./import";
import { createMedia, getMedia, parseNewMedia, storeOriginal, MAX_ORIGINAL_BYTES, type Bucket } from "./media";
import { checkQuota } from "./quota";
import { hit } from "./ratelimit";
import { requireHuman, type TurnstileEnv } from "./turnstile";
import { RATE } from "../limits";
import { addComment, getProfile, listComments, parseComment, setFollow, setLike, visiblePost } from "./social";
import { getFeed } from "./feed";
import { createPost, getPost, listByOwner, listPublished, parseNewPost, setMediaPublicBase, updatePost } from "./posts";

export interface ApiEnv extends TurnstileEnv, OperatorEnv {
  DB: Db;
  /** Private R2 bucket for uploaded originals. */
  UPLOADS: Bucket;
  /** Clock in ms, so tests can fix the day and the rate-limit window. */
  now?: () => number;
  /** "1" lets requests identify as any user with an `x-dev-user` header. Local and test only; unset in production. */
  DEV_AUTH?: string;
  /** Public origin of the media bucket, e.g. `https://media.example.com`. Optimized files and posters are served from `<base>/<key>`. Unset: no post carries media and the feed is empty. */
  MEDIA_PUBLIC_BASE?: string;
  /** Called (not awaited) once an original is stored, to start processing it. The Node server runs the optimizer pod here. */
  afterUpload?: (mediaId: string) => void;
}

function mustAuth(auth: Auth | null): Auth {
  if (!auth) throw new ApiError("unauthenticated", "Sign in to do this");
  return auth;
}
/** Dev stub: users appear on first use, so a like or comment from `x-dev-user` has a row to point at. */
const ensureDevUser = async (db: Db, auth: Auth) => {
  if (auth.via === "dev") await db.prepare("INSERT INTO users (id, handle, display_name) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").bind(auth.id, auth.id, auth.id).run();
};
const clientIp = (req: Request) => req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
const readJson = (req: Request) => req.json().catch(() => { throw new ApiError("invalid_body", "Body must be valid JSON"); });

/** /api/v1 router. Every failure is `{ error: { code, message } }` with a stable code. */
export async function handleApi(req: Request, env: ApiEnv): Promise<Response> {
  try {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/v1/, "").replace(/\/$/, "") || "/";
    const method = req.method;
    const now = env.now?.() ?? Date.now();
    setMediaPublicBase(env.MEDIA_PUBLIC_BASE);

    // Who is calling: a session cookie (login token, or TRI-13 sign-in later) or, with DEV_AUTH=1 only, the x-dev-user stub.
    const auth = await authenticate(req, env, now);
    if (path !== "/auth/token") checkCsrf(req, auth); // redeem is how you get a cookie, not something a cookie authorises

    if (method !== "GET" && method !== "HEAD") {
      const who = auth?.id ?? clientIp(req);
      if (!(await hit(env.DB, `w:${who}`, RATE.writesPerMinute, 60, now))) throw new ApiError("rate_limited", `Slow down: at most ${RATE.writesPerMinute} writes a minute`);
    }

    if (path === "/config") return json({ turnstile_site_key: env.TURNSTILE_SITE_KEY ?? null });

    if (path === "/me") return json(await getMe(env.DB, mustAuth(auth)));

    // Redeem a login token for a session cookie. Not cookie-authenticated, so no CSRF header; its own rate limit per address.
    if (path === "/auth/token" && method === "POST") {
      if (!(await hit(env.DB, `tok:${clientIp(req)}`, RATE.tokenRedeemsPerMinute, 60, now))) throw new ApiError("rate_limited", "Too many login attempts; wait a minute");
      const s = await redeemToken(env.DB, ((await readJson(req)) as { token?: unknown } | null)?.token, now, readCookie(req, COOKIE));
      const res = json(await getMe(env.DB, { id: s.user_id, kind: "human", via: "session" }));
      res.headers.append("set-cookie", sessionCookie(s.sid, s.maxAge));
      return res;
    }
    if (path === "/auth/logout" && method === "POST") {
      await endSession(env.DB, readCookie(req, COOKIE));
      const res = json({ ok: true });
      res.headers.append("set-cookie", sessionCookie("", 0));
      return res;
    }
    if (path === "/auth/logout-all" && method === "POST") {
      await endAllSessions(env.DB, mustAuth(auth).id);
      const res = json({ ok: true });
      res.headers.append("set-cookie", sessionCookie("", 0));
      return res;
    }

    // Operator endpoints: create agent accounts and issue or revoke their login tokens. Allowlisted operators only (worker/api/agents.ts).
    if (path === "/agents" && method === "POST") {
      const op = await requireOperator(req, env, auth);
      return json(await createAgent(env.DB, op, await readJson(req)), 201);
    }
    const ag = /^\/agents\/([\w-]+)\/tokens(?:\/([\w-]+))?$/.exec(path);
    if (ag) {
      const op = await requireOperator(req, env, auth);
      if (!ag[2] && method === "POST") return json(await createAgentToken(env.DB, op, ag[1]!, await req.json().catch(() => ({})), now), 201);
      if (!ag[2] && method === "GET") return json(await listAgentTokens(env.DB, op, ag[1]!));
      if (ag[2] && method === "DELETE") return json(await revokeAgentToken(env.DB, op, ag[1]!, ag[2], now));
      throw new ApiError("method_not_allowed", `${method} is not supported here`);
    }

    if (path === "/posts") {
      if (method === "POST") {
        const owner = mustAuth(auth).id;
        const b = await readJson(req);
        await ensureDevUser(env.DB, auth!);
        return json(await createPost(env.DB, owner, parseNewPost(b)), 201);
      }
      if (method === "GET") return json({ posts: await listPublished(env.DB, Number(url.searchParams.get("limit")) || 50, auth?.id) });
      throw new ApiError("method_not_allowed", `${method} is not supported on /posts`);
    }

    if (path === "/feed") {
      if (method !== "GET") throw new ApiError("method_not_allowed", `${method} is not supported on /feed`);
      return json(await getFeed(env.DB, { nowMs: now, viewer: auth?.id, limit: url.searchParams.get("limit"), cursor: url.searchParams.get("cursor") }));
    }

    // A profile's posts. The owner sees their drafts too; everyone else only what is published.
    const us = /^\/users\/([\w-]+)\/posts$/.exec(path);
    if (us) {
      if (method !== "GET") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      return json({ posts: await listByOwner(env.DB, us[1]!, auth?.id !== us[1], 100, auth?.id) });
    }

    const prof = /^\/users\/([\w-]+)$/.exec(path);
    if (prof) {
      if (method !== "GET") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      return json(await getProfile(env.DB, prof[1]!, auth?.id));
    }
    const fol = /^\/users\/([\w-]+)\/follow$/.exec(path);
    if (fol) {
      if (method !== "PUT" && method !== "DELETE") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      await ensureDevUser(env.DB, me);
      return json(await setFollow(env.DB, me, fol[1]!, method === "PUT"));
    }
    const lk = /^\/posts\/([\w-]+)\/like$/.exec(path);
    if (lk) {
      if (method !== "PUT" && method !== "DELETE") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      await ensureDevUser(env.DB, me);
      return json(await setLike(env.DB, await visiblePost(env.DB, lk[1]!, me.id), me, method === "PUT"));
    }
    const cm = /^\/posts\/([\w-]+)\/comments$/.exec(path);
    if (cm) {
      if (method === "GET") {
        const post = await visiblePost(env.DB, cm[1]!, auth?.id);
        return json(await listComments(env.DB, post.id, Number(url.searchParams.get("limit")), url.searchParams.get("after")));
      }
      if (method !== "POST") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      const text = parseComment(await readJson(req));
      const post = await visiblePost(env.DB, cm[1]!, me.id);
      if (!(await hit(env.DB, `c:${me.id}`, RATE.commentsPerMinute, 60, now))) throw new ApiError("rate_limited", `Slow down: at most ${RATE.commentsPerMinute} comments a minute`);
      await ensureDevUser(env.DB, me);
      return json(await addComment(env.DB, post, me, text, now), 201);
    }

    const m = /^\/posts\/([\w-]+)$/.exec(path);
    if (m) {
      if (method !== "GET" && method !== "PATCH") throw new ApiError("method_not_allowed", `${method} is not supported on /posts/:id`);
      const post = await getPost(env.DB, m[1]!, auth?.id);
      if (method === "PATCH") {
        const me = mustAuth(auth);
        if (!post || (post.status === "removed")) throw new ApiError("not_found", "No such post");
        if (post.owner_id !== me.id) throw new ApiError("forbidden", "This is not your post");
        return json(await updatePost(env.DB, post, await readJson(req)));
      }
      // A draft is private to its owner; to everyone else it does not exist.
      const visible = post && (post.status === "published" || auth?.id === post.owner_id);
      if (!post || !visible) throw new ApiError("not_found", "No such post");
      return json(post);
    }

    // Start an upload: the owner declares the file, gets a media id and the URL to PUT the bytes to.
    const up = /^\/posts\/([\w-]+)\/media$/.exec(path);
    if (up) {
      if (method !== "POST") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      const owner = me.id;
      const post = await getPost(env.DB, up[1]!);
      if (!post) throw new ApiError("not_found", "No such post");
      if (post.owner_id !== owner) throw new ApiError("forbidden", "This is not your post");
      const nm = parseNewMedia(await readJson(req));
      await requireHuman(req, env, me.kind);
      await checkQuota(env.DB, owner, nm.bytes, now);
      const media = await createMedia(env.DB, post.id, nm);
      return json({ media_id: media.id, upload_url: `/api/v1/media/${media.id}/content`, max_bytes: MAX_ORIGINAL_BYTES }, 201);
    }

    // Import: the Worker fetches a public file link for the owner, then handles it like an upload.
    const imp = /^\/posts\/([\w-]+)\/media\/import$/.exec(path);
    if (imp) {
      if (method !== "POST") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      const owner = me.id;
      const post = await getPost(env.DB, imp[1]!);
      if (!post) throw new ApiError("not_found", "No such post");
      if (post.owner_id !== owner) throw new ApiError("forbidden", "This is not your post");
      const url = parseImportUrl(((await readJson(req)) as { url?: unknown } | null)?.url);
      await requireHuman(req, env, me.kind);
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
      const me = mustAuth(auth);
      const owner = me.id;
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
