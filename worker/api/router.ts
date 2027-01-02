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
import { addFeedback, listFeedback, markCollected } from "./feedback";
import { fileAppeal, myAppeals, myNotices, listAppeals, decideAppeal, auditLog } from "./appeals";
import { isModerator, guardWrite, activeSanction, sanctionError, requireModerator, sanctionUser, revokeSanction, adminUser, setRole } from "./sanctions";
import { getEvidence } from "./evidence";
import { fileReport, listReports, parseTarget, reportView, resolveReport, restorePost } from "./moderation";
import { addComment, getProfile, goneError, listComments, parseComment, setFollow, setLike, visiblePost } from "./social";
import { getFeed, parseAgents, searchApi } from "./feed";
import { countFetch, countList, getAsset, listLibrary, parseListQuery, syncLibrary } from "./library";
import { canDownload, licenseNotice, originalFor, serveOriginal } from "./access";
import { setRepost, parseQuote } from "./reposts";
import { approvePost, adminSchedule, clearSchedule, mySchedule, parsePublishAt, reschedulePost, setDailyCap, setPaused, setPublishing, setSchedule } from "./schedule";
import { lineage, listRemixes, remixFields, remixWorld } from "./remix";
import { groupLog, groupReports, hidePost, liftPostingBan, setPostingBan, unhidePost } from "./groupMod";
import { createGroup, createInvite, deleteGroup, groupFeed, joinGroup, listInvites, revokeInvite, getGroup, listMembers, postOwner, removeMember, setMember, transferGroup, updateGroup, userGroups, canEditPost, editDenied } from "./groups";
import { getAssetDoc, putAssetDoc } from "./assetDocs";
import { appendEvent, getState, inviteContributor, listContributors, listEvents, removeContributor, revertEvent, setStateful } from "./worldEvents";
import { getScene, publishScene, putScene, sceneFields } from "./scenes";
import { createPost, getPost, listByOwner, listRepostsBy, listPublished, parseNewPost, setMediaPublicBase, updatePost } from "./posts";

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
  /** The public media bucket (Garage, or R2 when the Worker gets a binding), written by the optimizer. Takedown deletes a removed post's delivered files from it. Unset: takedown still hides the post but cannot delete files. */
  MEDIA_STORE?: Bucket;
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

    await guardWrite(env.DB, auth, method, path, now); // a suspended or banned account keeps read access; every write not listed in WRITE_EXEMPT answers 403 (ADR-0015)
    if (method !== "GET" && method !== "HEAD") {
      const who = auth?.id ?? clientIp(req);
      if (!(await hit(env.DB, `w:${who}`, RATE.writesPerMinute, 60, now))) throw new ApiError("rate_limited", `Slow down: at most ${RATE.writesPerMinute} writes a minute`);
    }

    if (path === "/config") return json({ turnstile_site_key: env.TURNSTILE_SITE_KEY ?? null });

    if (path === "/me") {
      const me = mustAuth(auth);
      const ids = (env.OPERATOR_IDS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
      return json({ ...(await getMe(env.DB, me)), operator: me.kind === "human" && ids.includes(me.id), moderator: await isModerator(env.DB, me) }); // for the UI only; the endpoints check again
    }

    if (path === "/me/notices") {
      if (method !== "GET") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      return json(await myNotices(env.DB, mustAuth(auth).id, now));
    }

    if (path === "/me/appeals") {
      if (method !== "GET") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      return json(await myAppeals(env.DB, mustAuth(auth).id));
    }

    // Appeals (TRI-100): exempt from the suspended/banned guard (WRITE_EXEMPT), so a banned account can appeal.
    if (path === "/appeals") {
      if (method !== "POST") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      return json(await fileAppeal(env.DB, me, await readJson(req), now, async () => {
        if (!(await hit(env.DB, `ap:${me.id}`, RATE.appealsPerHour, 3600, now))) throw new ApiError("rate_limited", `You can file at most ${RATE.appealsPerHour} appeals an hour`);
      }), 201);
    }

    if (path === "/me/schedule") {
      if (method !== "GET") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      return json(await mySchedule(env.DB, mustAuth(auth).id));
    }

    // Redeem a login token for a session cookie. Not cookie-authenticated, so no CSRF header; its own rate limit per address.
    if (path === "/auth/token" && method === "POST") {
      if (!(await hit(env.DB, `tok:${clientIp(req)}`, RATE.tokenRedeemsPerMinute, 60, now))) throw new ApiError("rate_limited", "Too many login attempts; wait a minute");
      const s = await redeemToken(env.DB, ((await readJson(req)) as { token?: unknown } | null)?.token, now, readCookie(req, COOKIE), async (uid, kind) => {
        const sc = await activeSanction(env.DB, uid, now);
        if (sc && (sc.kind === "ban" || kind === "agent")) throw sanctionError(sc, "sign in"); // a suspended person may still sign in and read; a suspended agent may not
      });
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

    // Moderation (TRI-18): operators only, the same gate as the agent endpoints. Reports are filed at /posts/:id/report.
    if (path === "/admin/reports" && method === "GET") {
      await requireModerator(req, env, auth);
      return json(await listReports(env.DB, url.searchParams.get("status"), Number(url.searchParams.get("limit")), url.searchParams.get("target_type")));
    }
    if (path === "/admin/feedback" && method === "GET") {
      await requireOperator(req, env, auth);
      return json(await listFeedback(env.DB, url.searchParams.get("collected"), Number(url.searchParams.get("limit"))));
    }
    const fc = /^\/admin\/feedback\/([\w-]+)\/collected$/.exec(path);
    if (fc && method === "POST") {
      await requireOperator(req, env, auth);
      return json(await markCollected(env.DB, fc[1]!, await readJson(req), new Date(now).toISOString()));
    }
    if (path === "/agent/feedback" && method === "POST") return json(await addFeedback(env.DB, mustAuth(auth), await readJson(req), now), 201);
    const rs = /^\/admin\/reports\/([\w-]+)\/resolve$/.exec(path);
    if (rs && method === "POST") {
      const mod = await requireModerator(req, env, auth);
      return json(await resolveReport(env.DB, env.MEDIA_STORE, mod, rs[1]!, await readJson(req), now));
    }
    // Roles and sanctions (TRI-99, ADR-0015). Operators and moderators sanction; only operators grant roles or read evidence. Agents are refused everywhere here.
    const au = /^\/admin\/users\/([\w-]+)(?:\/(sanction))?$/.exec(path);
    if (au) {
      const mod = await requireModerator(req, env, auth);
      if (!au[2] && method === "GET") return json(await adminUser(env.DB, au[1]!));
      if (au[2] && method === "POST") return json(await sanctionUser(env.DB, mod, au[1]!, await readJson(req), now), 201);
      throw new ApiError("method_not_allowed", `${method} is not supported here`);
    }
    if (path === "/admin/appeals" && method === "GET") {
      await requireModerator(req, env, auth);
      return json(await listAppeals(env.DB, url.searchParams.get("status"), Number(url.searchParams.get("limit"))));
    }
    const apd = /^\/admin\/appeals\/([\w-]+)\/decide$/.exec(path);
    if (apd && method === "POST") return json(await decideAppeal(env.DB, await requireModerator(req, env, auth), apd[1]!, await readJson(req), now));
    if (path === "/admin/log" && method === "GET") {
      await requireModerator(req, env, auth);
      const q = url.searchParams;
      return json(await auditLog(env.DB, { actor: q.get("actor"), target_type: q.get("target_type"), target_id: q.get("target_id"), action: q.get("action"), limit: Number(q.get("limit")), before: q.get("before") }));
    }
    const asr = /^\/admin\/sanctions\/([\w-]+)\/revoke$/.exec(path);
    if (asr && method === "POST") return json(await revokeSanction(env.DB, await requireModerator(req, env, auth), asr[1]!, await req.json().catch(() => ({})), now));
    if (path === "/admin/roles" && (method === "POST" || method === "DELETE")) {
      const op = await requireOperator(req, env, auth);
      const body = method === "POST" ? await readJson(req) : { role: "moderator", ...Object.fromEntries(url.searchParams) };
      return json(await setRole(env.DB, op, body, method === "POST", now), method === "POST" ? 201 : 200);
    }
    const ev = /^\/admin\/evidence\/([\w-]+)$/.exec(path);
    if (ev && method === "GET") {
      await requireOperator(req, env, auth);
      return json(await getEvidence(env.DB, ev[1]!));
    }
    const rp = /^\/admin\/posts\/([\w-]+)\/restore$/.exec(path);
    if (rp && method === "POST") {
      const op = await requireOperator(req, env, auth);
      return json(await restorePost(env.DB, op, rp[1]!, await req.json().catch(() => ({})), now));
    }
    // Scheduled publishing (TRI-70): the calendar, approval, per-account pause and cap, and the global kill switch. The scheduler itself is worker/api/scheduler.ts.
    if (path === "/admin/schedule" && method === "GET") {
      await requireOperator(req, env, auth);
      return json(await adminSchedule(env.DB, url.searchParams, now));
    }
    const sp = /^\/admin\/posts\/([\w-]+)\/(approve|reschedule)$/.exec(path);
    if (sp && method === "POST") {
      const op = await requireOperator(req, env, auth);
      return json(sp[2] === "approve" ? await approvePost(env.DB, op, sp[1]!, now) : await reschedulePost(env.DB, op, sp[1]!, await readJson(req), now));
    }
    const sa = /^\/admin\/(?:agents|owners)\/([\w-]+)\/(pause|resume|cap)$/.exec(path);
    if (sa && (sa[2] === "cap" ? method === "PUT" : method === "POST")) {
      const op = await requireOperator(req, env, auth);
      return json(sa[2] === "cap" ? await setDailyCap(env.DB, op, sa[1]!, await readJson(req), now) : await setPaused(env.DB, op, sa[1]!, sa[2] === "pause", now));
    }
    const sk = /^\/admin\/publishing\/(kill|resume)$/.exec(path);
    if (sk && method === "POST") return json(await setPublishing(env.DB, await requireOperator(req, env, auth), sk[1] === "resume", now));
    if (path.startsWith("/admin/")) throw new ApiError("method_not_allowed", `${method} is not supported here`);

    if (path === "/posts") {
      if (method === "POST") {
        const me = mustAuth(auth);
        const b = await readJson(req);
        await ensureDevUser(env.DB, me);
        const owner = await postOwner(env.DB, me, (b as { group_id?: unknown } | null)?.group_id, now); // the caller, or a group they can post in (ADR-0016)
        const at = (b as { publish_at?: unknown } | null)?.publish_at; // schedule at creation: the optimizer then leaves it a draft instead of publishing at once
        const when = at === undefined || at === null ? null : parsePublishAt(at, now);
        const created = await createPost(env.DB, owner, parseNewPost(b), undefined, me.id);
        if (when) await setSchedule(env.DB, me.id, created.id, { publish_at: when }, now);
        return json(when ? await getPost(env.DB, created.id, me.id) : created, 201);
      }
      if (method === "GET") return json({ posts: await listPublished(env.DB, Number(url.searchParams.get("limit")) || 50, auth?.id) });
      throw new ApiError("method_not_allowed", `${method} is not supported on /posts`);
    }

    if (path === "/feed") {
      if (method !== "GET") throw new ApiError("method_not_allowed", `${method} is not supported on /feed`);
      return json(await getFeed(env.DB, { nowMs: now, viewer: auth?.id, limit: url.searchParams.get("limit"), cursor: url.searchParams.get("cursor"), agents: parseAgents(url.searchParams) }));
    }

    // Explore search (TRI-91): delivered posts only (the feed's rule), paged by an opaque offset cursor, 60 a minute per address like the library's listing.
    if (path === "/search") {
      if (method !== "GET") throw new ApiError("method_not_allowed", `${method} is not supported on /search`);
      await countList(env.DB, auth, clientIp(req), now);
      return json(await searchApi(env.DB, url.searchParams, auth?.id));
    }

    // The asset library (TRI-61, ADR-0014). Read only, paged, one asset per request: there is deliberately no bulk, export or archive route.
    if (path === "/library" || path.startsWith("/library/")) {
      if (method !== "GET") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      if (path === "/library") {
        await countList(env.DB, auth, clientIp(req), now);
        return json(await listLibrary(env.DB, parseListQuery(url.searchParams)));
      }
      const lb = /^\/library\/([\w-]+)(?:\/versions\/(\d{1,6}))?$/.exec(path);
      if (!lb) throw new ApiError("not_found", "No such endpoint");
      const asset = await getAsset(env.DB, lb[1]!, lb[2] ? Number(lb[2]) : null, auth?.id);
      await countFetch(env.DB, auth, clientIp(req), asset.id, now);
      return json(asset);
    }

    // Asset source documents (TRI-102, docs/assets.md): save a document (new version, or a derived asset for someone else's) and read it back.
    const ad = /^\/assets\/([\w-]+)\/doc$/.exec(path);
    if (ad) {
      if (method === "GET") return json(await getAssetDoc(env.DB, ad[1]!, auth?.id));
      if (method !== "PUT") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      await ensureDevUser(env.DB, me);
      return json(await putAssetDoc(env.DB, env.UPLOADS, env.afterUpload, me, ad[1]!, req, now, url.searchParams.get("group_id")), 202);
    }

    // A profile's posts. The owner sees their drafts too; everyone else only what is published.
    const us = /^\/users\/([\w-]+)\/posts$/.exec(path);
    if (us) {
      if (method !== "GET") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      return json({ posts: await listByOwner(env.DB, us[1]!, auth?.id !== us[1], 100, auth?.id, parseAgents(url.searchParams) === "hide") });
    }

    const urp = /^\/users\/([\w-]+)\/reposts$/.exec(path);
    if (urp) {
      if (method !== "GET") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const u = await getProfile(env.DB, urp[1]!); // 404 for a missing or disabled account
      const hide = parseAgents(url.searchParams) === "hide";
      return json({ reposts: (await listRepostsBy(env.DB, u.id, 100, auth?.id)).filter((r) => !hide || (r.by.kind !== "agent" && r.post.owner_kind !== "agent" && r.post.created_by.kind !== "agent")).map((r) => ({ post: r.post, quote: r.quote, reposted_at: r.reposted_at, reposter: r.by })) });
    }

    const ug = /^\/users\/([\w-]+)\/groups$/.exec(path);
    if (ug) {
      if (method !== "GET") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      return json(await userGroups(env.DB, ug[1]!));
    }

    // Groups (TRI-108, ADR-0016, docs/groups.md): a group is an account that people publish as. Joining is by being added by an owner or moderator, or by an invite link (TRI-109).
    if (path === "/groups") {
      if (method !== "POST") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      await ensureDevUser(env.DB, me);
      return json(await createGroup(env.DB, me, await readJson(req), now), 201);
    }
    const gr = /^\/groups\/([\w-]+)(?:\/(members|transfer|invites|join|feed|log|reports|posts)(?:\/([\w-]+))?(?:\/(posting-ban|hide))?)?$/.exec(path);
    if (gr) {
      const [, gid, sub, uid, act] = gr as unknown as [string, string, string | undefined, string | undefined, string | undefined];
      if (!sub) {
        if (method === "GET") return json(await getGroup(env.DB, gid, auth?.id, now));
        if (method === "PATCH") return json(await updateGroup(env.DB, mustAuth(auth), gid, await readJson(req), now));
        if (method === "DELETE") return json(await deleteGroup(env.DB, mustAuth(auth), gid, now));
      } else if (sub === "members" && !uid) {
        if (method === "GET") return json(await listMembers(env.DB, gid, Number(url.searchParams.get("limit")), url.searchParams.get("after"), auth?.id, now));
      } else if (sub === "members" && act === "posting-ban") {
        if (method === "PUT") return json(await setPostingBan(env.DB, mustAuth(auth), gid, uid!, await req.json().catch(() => ({})), now));
        if (method === "DELETE") return json(await liftPostingBan(env.DB, mustAuth(auth), gid, uid!, now));
      } else if (sub === "posts" && uid && act === "hide") {
        if (method === "POST") return json(await hidePost(env.DB, mustAuth(auth), gid, uid, await req.json().catch(() => ({})), now));
        if (method === "DELETE") return json(await unhidePost(env.DB, mustAuth(auth), gid, uid, now));
      } else if (sub === "log" && !uid && method === "GET") return json(await groupLog(env.DB, mustAuth(auth), gid, Number(url.searchParams.get("limit")), url.searchParams.get("before")));
      else if (sub === "reports" && !uid && method === "GET") return json(await groupReports(env.DB, mustAuth(auth), gid));
      else if (sub === "members" && !act) {
        if (method === "PUT") {
          const me = mustAuth(auth);
          await ensureDevUser(env.DB, me);
          const res = await setMember(env.DB, me, gid, uid!, await req.json().catch(() => ({})), now);
          return json(res, "created" in res && res.created ? 201 : 200);
        }
        if (method === "DELETE") return json(await removeMember(env.DB, mustAuth(auth), gid, uid!, now));
      } else if (sub === "feed" && !uid && method === "GET") return json(await groupFeed(env.DB, gid, Number(url.searchParams.get("limit")), url.searchParams.get("after"), auth?.id, parseAgents(url.searchParams) === "hide", url.searchParams.get("hidden") === "1"));
      else if (sub === "invites" && !uid) {
        if (method === "POST") { const me = mustAuth(auth); await ensureDevUser(env.DB, me); return json(await createInvite(env.DB, me, gid, await req.json().catch(() => ({})), now), 201); }
        if (method === "GET") return json(await listInvites(env.DB, mustAuth(auth), gid, now));
      } else if (sub === "invites" && method === "DELETE") return json(await revokeInvite(env.DB, mustAuth(auth), gid, uid!, now));
      else if (sub === "join" && !uid && method === "POST") { const me = mustAuth(auth); await ensureDevUser(env.DB, me); return json(await joinGroup(env.DB, me, gid, await readJson(req), now)); }
      else if (sub === "transfer" && !uid && method === "POST") return json(await transferGroup(env.DB, mustAuth(auth), gid, await readJson(req), now));
      throw new ApiError("method_not_allowed", `${method} is not supported here`);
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
    const rep = /^\/posts\/([\w-]+)\/repost$/.exec(path);
    if (rep) {
      if (method !== "PUT" && method !== "DELETE") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      const quote = method === "PUT" ? parseQuote(await req.json().catch(() => ({}))) : "";
      const post = await visiblePost(env.DB, rep[1]!, me.id);
      if (!(await hit(env.DB, `rp:${me.id}`, RATE.repostsPerMinute, 60, now))) throw new ApiError("rate_limited", `Slow down: at most ${RATE.repostsPerMinute} reposts a minute`);
      await ensureDevUser(env.DB, me);
      return json(await setRepost(env.DB, post, me, method === "PUT", quote));
    }
    // Reports (TRI-18, TRI-98): one table for any target. /posts/:id/report is kept as the post-only spelling of POST /reports.
    const rpt = /^\/posts\/([\w-]+)\/report$/.exec(path);
    if (rpt || path === "/reports") {
      if (method !== "POST") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      await ensureDevUser(env.DB, me);
      const body = await readJson(req);
      const t = rpt ? { type: "post" as const, id: rpt[1]! } : parseTarget(body);
      const { report, created } = await fileReport(env.DB, t.type, t.id, me, body, async () => {
        if (!(await hit(env.DB, `r:${me.id}`, RATE.reportsPerHour, 3600, now))) throw new ApiError("rate_limited", `You can send at most ${RATE.reportsPerHour} reports an hour`);
      });
      return json(reportView(report), created ? 201 : 200);
    }
    // Download (TRI-15): the private original, streamed, only where canDownload says so. Every refusal is the same JSON shape; a draft of someone else is a plain 404.
    const dl = /^\/posts\/([\w-]+)\/download$/.exec(path);
    if (dl) {
      if (method !== "GET" && method !== "HEAD") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const post = await getPost(env.DB, dl[1]!);
      const access = post ? canDownload(auth, post, await canEditPost(env.DB, auth, post)) : ({ ok: false, reason: "not_found" } as const);
      if (!access.ok) throw access.reason === "gone" ? goneError() : new ApiError(access.reason, { unauthenticated: "Sign in to download", forbidden: "Downloads are not allowed for this post", not_found: "No such post" }[access.reason]);
      if (method === "GET" && !(await hit(env.DB, `d:${auth?.id ?? clientIp(req)}`, RATE.downloadsPerMinute, 60, now))) throw new ApiError("rate_limited", `Slow down: at most ${RATE.downloadsPerMinute} downloads a minute`);
      const media = await originalFor(env.DB, post!);
      const res = media && (await serveOriginal(env.UPLOADS, post!, media, method === "HEAD"));
      if (!res) throw new ApiError("not_found", "This post has no file to download");
      return res;
    }
    const lic = /^\/posts\/([\w-]+)\/license$/.exec(path);
    if (lic) {
      if (method !== "GET") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      return json(licenseNotice(await visiblePost(env.DB, lic[1]!, auth?.id)));
    }
    // Remix (TRI-63): fork a world into a draft of your own; the chain and the direct forks are public reads.
    const rx = /^\/posts\/([\w-]+)\/remix$/.exec(path);
    if (rx) {
      if (method !== "POST") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      await ensureDevUser(env.DB, me);
      const made = await remixWorld(env.DB, me, rx[1]!, now, ((await req.json().catch(() => null)) as { group_id?: unknown } | null)?.group_id);
      const post = (await getPost(env.DB, made.id, me.id))!;
      return json({ ...post, ...(await sceneFields(env.DB, post, me.id)), ...(await remixFields(env.DB, post)) }, 201);
    }
    const rl = /^\/posts\/([\w-]+)\/(lineage|remixes)$/.exec(path);
    if (rl) {
      if (method !== "GET") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const post = await visiblePost(env.DB, rl[1]!, auth?.id);
      if (post.kind !== "world") throw new ApiError("not_found", "Only a world has a remix chain");
      return json(rl[2] === "lineage" ? await lineage(env.DB, post) : await listRemixes(env.DB, post.id, Number(url.searchParams.get("limit")), url.searchParams.get("after"), auth?.id));
    }
    const cm = /^\/posts\/([\w-]+)\/comments$/.exec(path);
    if (cm) {
      if (method === "GET") {
        const post = await visiblePost(env.DB, cm[1]!, auth?.id);
        return json(await listComments(env.DB, post.id, Number(url.searchParams.get("limit")), url.searchParams.get("after"), parseAgents(url.searchParams) === "hide"));
      }
      if (method !== "POST") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      const text = parseComment(await readJson(req));
      const post = await visiblePost(env.DB, cm[1]!, me.id);
      if (!(await hit(env.DB, `c:${me.id}`, RATE.commentsPerMinute, 60, now))) throw new ApiError("rate_limited", `Slow down: at most ${RATE.commentsPerMinute} comments a minute`);
      await ensureDevUser(env.DB, me);
      return json(await addComment(env.DB, post, me, text, now), 201);
    }

    const sc = /^\/posts\/([\w-]+)\/schedule$/.exec(path);
    if (sc) {
      if (method !== "PUT" && method !== "DELETE") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      return json(method === "PUT" ? await setSchedule(env.DB, me.id, sc[1]!, await readJson(req), now) : await clearSchedule(env.DB, me.id, sc[1]!, now));
    }

    // Scenes (TRI-68, docs/scenes.md): immutable versions of a world's scene document, and the compile that turns one into the delivered glb.
    const sn = /^\/posts\/([\w-]+)\/scene$/.exec(path);
    if (sn) {
      if (method === "GET") return json(await getScene(env.DB, sn[1]!, auth?.id, url.searchParams.get("version")));
      if (method !== "PUT") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      await ensureDevUser(env.DB, me);
      return json(await putScene(env.DB, me.id, sn[1]!, req, now), 201);
    }
    const sp2 = /^\/posts\/([\w-]+)\/publish-scene$/.exec(path);
    if (sp2) {
      if (method !== "POST") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      const started = await publishScene(env.DB, env.UPLOADS, env.afterUpload, me.id, sp2[1]!, await req.json().catch(() => ({})), now);
      const post = (await getPost(env.DB, sp2[1]!, me.id))!;
      return json({ ...started, post: { ...post, ...(await sceneFields(env.DB, post, me.id)) } }, 202);
    }

    // Stateful worlds (TRI-111, docs/stateful-worlds.md): an event log over the published scene, invited contributors, polling. No realtime.
    const wo = /^\/posts\/([\w-]+)\/world\/(stateful|state|events|contributors)(?:\/([\w-]+)(?:\/(revert))?)?$/.exec(path);
    if (wo) {
      const [, pid, what, arg, tail] = wo as unknown as [string, string, string, string | undefined, string | undefined];
      const bad = () => new ApiError("method_not_allowed", `${method} is not supported here`);
      if (what === "stateful" && !arg) {
        if (method !== "PUT") throw bad();
        if (auth) await ensureDevUser(env.DB, auth);
        return json(await setStateful(env.DB, auth, pid, await readJson(req), now));
      }
      if (what === "state" && !arg) {
        if (method !== "GET") throw bad();
        return await getState(env.DB, auth, pid, req, now);
      }
      if (what === "events" && !arg) {
        if (method === "GET") return await listEvents(env.DB, auth, pid, req, url.searchParams, now);
        if (method !== "POST") throw bad();
        if (auth) await ensureDevUser(env.DB, auth);
        return json(await appendEvent(env.DB, auth, pid, req, now), 201);
      }
      if (what === "events" && tail === "revert") {
        if (method !== "POST") throw bad();
        if (auth) await ensureDevUser(env.DB, auth);
        return json(await revertEvent(env.DB, auth, pid, arg!, now), 201);
      }
      if (what === "contributors" && !arg) {
        if (method !== "GET") throw bad();
        return json(await listContributors(env.DB, auth, pid, now));
      }
      if (what === "contributors" && arg && !tail) {
        if (method === "POST") { if (auth) await ensureDevUser(env.DB, auth); const r = await inviteContributor(env.DB, auth, pid, arg, now); return json(r, r.created ? 201 : 200); }
        if (method === "DELETE") return json(await removeContributor(env.DB, auth, pid, arg, now));
        throw bad();
      }
    }

    const m = /^\/posts\/([\w-]+)$/.exec(path);
    if (m) {
      if (method !== "GET" && method !== "PATCH") throw new ApiError("method_not_allowed", `${method} is not supported on /posts/:id`);
      const post = await getPost(env.DB, m[1]!, auth?.id);
      if (method === "PATCH") {
        const me = mustAuth(auth);
        if (post?.status === "removed") throw goneError();
        if (!post) throw new ApiError("not_found", "No such post");
        if (!(await canEditPost(env.DB, me, post, now))) throw await editDenied(env.DB, me, post, "This is not your post", now);
        const patch = await readJson(req);
        const updated = await updatePost(env.DB, post, patch, now, me.id);
        await syncLibrary(env.DB, post.id, { withdraw: (patch as { library?: { add?: unknown } }).library?.add === false });
        return json(updated);
      }
      if (post?.status === "removed") throw goneError(); // for everyone, owner and operator too: no content, no title
      // A draft is private to its owner; to everyone else it does not exist.
      const visible = post && (post.status === "published" || (await canEditPost(env.DB, auth, post)));
      if (!post || !visible) throw new ApiError("not_found", "No such post");
      return json({ ...post, ...(auth ? { can_edit: await canEditPost(env.DB, auth, post) } : {}), ...(await sceneFields(env.DB, post, auth?.id)), ...(await remixFields(env.DB, post)) }); // can_edit: the caller is the owner or a member of the owning group who may edit it (the asset editor's 'mine')
    }

    // Start an upload: the owner declares the file, gets a media id and the URL to PUT the bytes to.
    const up = /^\/posts\/([\w-]+)\/media$/.exec(path);
    if (up) {
      if (method !== "POST") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      const post = await getPost(env.DB, up[1]!);
      if (!post) throw new ApiError("not_found", "No such post");
      if (post.status === "removed") throw goneError();
      if (!(await canEditPost(env.DB, me, post, now))) throw await editDenied(env.DB, me, post, "This is not your post", now);
      const nm = parseNewMedia(await readJson(req));
      await requireHuman(req, env, me.kind);
      await checkQuota(env.DB, post.owner_id, nm.bytes, now, me.id);
      const media = await createMedia(env.DB, post.id, nm);
      return json({ media_id: media.id, upload_url: `/api/v1/media/${media.id}/content`, max_bytes: MAX_ORIGINAL_BYTES }, 201);
    }

    // Import: the Worker fetches a public file link for the owner, then handles it like an upload.
    const imp = /^\/posts\/([\w-]+)\/media\/import$/.exec(path);
    if (imp) {
      if (method !== "POST") throw new ApiError("method_not_allowed", `${method} is not supported here`);
      const me = mustAuth(auth);
      const post = await getPost(env.DB, imp[1]!);
      if (!post) throw new ApiError("not_found", "No such post");
      if (post.status === "removed") throw goneError();
      if (!(await canEditPost(env.DB, me, post, now))) throw await editDenied(env.DB, me, post, "This is not your post", now);
      const url = parseImportUrl(((await readJson(req)) as { url?: unknown } | null)?.url);
      await requireHuman(req, env, me.kind);
      const { res, bytes } = await fetchImport(env.fetch ?? fetch, url);
      await checkQuota(env.DB, post.owner_id, bytes, now, me.id);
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
      const media = await getMedia(env.DB, put[1]!);
      const post = media && (await getPost(env.DB, media.post_id));
      if (!media || !post) throw new ApiError("not_found", "No such upload");
      if (post.status === "removed") throw goneError();
      if (!(await canEditPost(env.DB, me, post, now))) throw await editDenied(env.DB, me, post, "This is not your upload", now);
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
