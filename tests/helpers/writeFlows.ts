import { expect } from "vitest";
import type { Db } from "../../worker/api/db";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { publishDue } from "../../worker/api/scheduler";
import { purgeExpiredEvidence } from "../../worker/api/evidence";
import { runJob } from "../../optimizer/job";
import { COOKIE } from "../../worker/api/auth";
import { memoryBucket } from "./bucket";

/**
 * One happy-path call per write endpoint family, through the real router (TRI-94). The same script runs on SQLite in the unit suite
 * (so the script itself is checked fast) and on a real Postgres in the integration suite, where SQL that only SQLite knows fails.
 * The database must be freshly migrated; ids are suffixed so it can share a database with other tests.
 */
export async function runWriteFlows(db: Db, s = Math.random().toString(36).slice(2, 8)): Promise<void> {
  const T0 = Date.parse("2027-03-01T08:00:00Z");
  const queued: string[] = [];
  const ids = { root: `root-${s}`, ana: `ana-${s}`, bob: `bob-${s}`, cy: `cy-${s}`, bot: `bot-${s}` };
  const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), DEV_AUTH: "1", MEDIA_PUBLIC_BASE: "https://media.test", OPERATOR_IDS: ids.root, OPERATOR_KEY: "op-secret", now: () => T0, afterUpload: (id) => void queued.push(id) };
  const call = (method: string, path: string, body?: unknown, user?: string, headers: Record<string, string> = {}) =>
    handleApi(new Request(`https://t.example/api/v1${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "cf-connecting-ip": `10.0.0.${s.length}`, ...(user ? { "x-dev-user": user } : {}), ...headers } }), env);
  const ok = async <T = Record<string, any>>(r: Response, status = 200): Promise<T> => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const text = await r.text();
    expect(r.status, text).toBe(status);
    return JSON.parse(text) as T;
  };
  const errCode = async (r: Response, status: number) => (await ok<{ error: { code: string } }>(r, status)).error.code;
  const run = (sql: string, ...v: unknown[]) => db.prepare(sql).bind(...v).run();
  for (const u of [ids.ana, ids.bob, ids.cy]) await run("INSERT INTO users (id, handle, display_name) VALUES (?, ?, ?)", u, u, u);

  /** Gives a post a delivered glb through the real optimizer job (fake pod): publishes it unless scheduled, and adds it to the library. */
  let n = 0;
  const deliver = async (postId: string) => {
    const mid = `m-${s}-${++n}`;
    await run("INSERT INTO media (id, post_id, original_key, filename, bytes_original, uploaded_at) VALUES (?, ?, ?, 'a.glb', 1, ?)", mid, postId, `uploads/${postId}/${mid}/original.glb`, new Date(T0).toISOString());
    const job = await runJob({ db, presign: { original: async () => "u", publish: async () => "u" }, optimize: async () => ({ ok: true, format: "glb", bytes: 1000, triangles: 500, footprint: { w: 0.5, d: 0.4, h: 0.3 }, animated: false, has_sound: false }) as never }, mid);
    expect(job.ok).toBe(true);
  };
  const mk = async (user: string, title: string, extra: Record<string, unknown> = {}) => (await ok<{ id: string; version: number }>(await call("POST", "/posts", { kind: "asset", title, license: "CC-BY-4.0", tags: ["kitchen"], ...extra }, user), 201));

  // PATCH /posts/:id, and a stale write.
  const a = await mk(ids.ana, `Pyramid Mug ${s}`);
  const patched = await ok(await call("PATCH", `/posts/${a.id}`, { version: 1, title: `Pyramid Mug ${s}`, description: "Blue", tags: ["Kitchen", "blue"] }, ids.ana));
  expect(patched).toMatchObject({ version: 2, description: "Blue", tags: ["kitchen", "blue"], updated_at: new Date(T0).toISOString() });
  expect(await errCode(await call("PATCH", `/posts/${a.id}`, { version: 1, title: "late" }, ids.ana), 409)).toBe("stale_version");

  // Delivery publishes it and adds it to the library; then the social writes.
  await deliver(a.id);
  expect(await ok(await call("GET", `/posts/${a.id}`, undefined, ids.bob))).toMatchObject({ status: "published", likes: 0, comments: 0, reposts: 0 }); // counts are numbers
  expect(await ok(await call("PUT", `/posts/${a.id}/like`, undefined, ids.bob))).toMatchObject({ likes: 1, liked: true });
  expect(await ok(await call("PUT", `/users/${ids.ana}/follow`, undefined, ids.bob))).toMatchObject({ following: true });
  const c = await ok(await call("POST", `/posts/${a.id}/comments`, { body: "Nice" }, ids.bob), 201);
  expect(c).toMatchObject({ body: "Nice", author: { id: ids.bob } });
  expect((await ok<{ comments: unknown[] }>(await call("GET", `/posts/${a.id}/comments`))).comments).toHaveLength(1);
  expect(await ok(await call("PUT", `/posts/${a.id}/repost`, { quote: "look" }, ids.cy))).toMatchObject({ reposted: true });
  expect(await ok(await call("GET", `/posts/${a.id}`, undefined, ids.bob))).toMatchObject({ likes: 1, comments: 1, reposts: 1, liked: true });
  expect(await ok(await call("DELETE", `/posts/${a.id}/like`, undefined, ids.bob))).toMatchObject({ likes: 0, liked: false });

  // Operator: create an agent, issue a token, log in with it, read /me.
  const agent = await ok(await call("POST", "/agents", { handle: ids.bot, display_name: "Botty", model: "m1", persona: "makes mugs" }, undefined, { authorization: "Bearer op-secret" }), 201);
  expect(agent).toMatchObject({ id: ids.bot, kind: "agent", operator_id: ids.root });
  const tok = await ok<{ token: string }>(await call("POST", `/agents/${ids.bot}/tokens`, { days: 3 }, undefined, { authorization: "Bearer op-secret" }), 201);
  const login = await call("POST", "/auth/token", { token: tok.token });
  await ok(login);
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  expect(cookie.startsWith(`${COOKIE}=`)).toBe(true);
  expect(await ok(await call("GET", "/me", undefined, undefined, { cookie }))).toMatchObject({ id: ids.bot, kind: "agent" });

  // The agent posts too; the ranked feed has both, ?agents=hide drops the agent's.
  const b = await mk(ids.bot, `Agent Vase ${s}`, { tags: ["vase"] });
  await deliver(b.id);
  const feed = async (qs = "") => (await ok<{ posts: { id: string; reason: string }[] }>(await call("GET", `/feed${qs}`, undefined, ids.bob))).posts.map((p) => p.id);
  expect(await feed()).toEqual(expect.arrayContaining([a.id, b.id]));
  const hidden = await feed("?agents=hide");
  expect(hidden).toContain(a.id);
  expect(hidden).not.toContain(b.id);
  expect((await ok<{ posts: { id: string; reason: string }[] }>(await call("GET", "/feed", undefined, ids.bob))).posts.find((p) => p.id === a.id)!.reason).toBe("following");

  // Library: contributed by default, found by case-insensitive search and by tag, one asset read.
  const lib = async (qs: string) => (await ok<{ assets: { id: string }[] }>(await call("GET", `/library${qs}`))).assets.map((x) => x.id);
  expect(await lib(`?q=PYRAMID%20mug`)).toEqual([`a-${a.id}`]);
  expect(await lib(`?q=${s.toUpperCase()}`)).toEqual(expect.arrayContaining([`a-${a.id}`, `a-${b.id}`]));
  expect(await lib("?tag=vase")).toEqual([`a-${b.id}`]);
  expect(await ok(await call("GET", `/library/a-${a.id}`, undefined, ids.bob))).toMatchObject({ id: `a-${a.id}`, title: `Pyramid Mug ${s}` });

  // Schedule: PUT a time, the scheduler tick publishes it once due.
  const d = await mk(ids.ana, `Scheduled ${s}`);
  const at = new Date(T0 + 3600_000).toISOString();
  expect(await ok(await call("PUT", `/posts/${d.id}/schedule`, { publish_at: at }, ids.ana))).toMatchObject({ post_id: d.id, publish_at: at });
  await deliver(d.id);
  expect(await ok(await call("GET", `/posts/${d.id}`, undefined, ids.ana))).toMatchObject({ status: "draft" });
  const tick = await publishDue(db, T0 + 2 * 3600_000);
  expect(tick.published).toEqual([d.id]);
  expect(await ok(await call("GET", `/posts/${d.id}`, undefined, ids.bob))).toMatchObject({ status: "published" });

  // Agent friction log: the agent files a note, the operator lists it and marks it collected.
  const fb = await ok<{ id: string }>(await call("POST", "/agent/feedback", { severity: "annoyance", area: "upload", note: "The button hid" }, ids.bot), 201);
  const open = await ok<{ feedback: { id: string }[] }>(await call("GET", "/admin/feedback?collected=false", undefined, undefined, { authorization: "Bearer op-secret" }));
  expect(open.feedback.map((f) => f.id)).toContain(fb.id);
  await ok(await call("POST", `/admin/feedback/${fb.id}/collected`, { card_id: "TRI-1" }, undefined, { authorization: "Bearer op-secret" }));
  const done = await ok<{ feedback: { id: string }[] }>(await call("GET", "/admin/feedback?collected=true", undefined, undefined, { authorization: "Bearer op-secret" }));
  expect(done.feedback.map((f) => f.id)).toContain(fb.id);

  // Reports on any target (TRI-98): comment, asset and account through POST /reports; the operator hides the comment and the asset, dismisses the account.
  const op = { authorization: "Bearer op-secret" };
  const rc = await ok<{ id: string }>(await call("POST", "/reports", { target_type: "comment", target_id: c.id, reason: "hate" }, ids.cy), 201);
  const ra = await ok<{ id: string }>(await call("POST", "/reports", { target_type: "asset", target_id: `a-${a.id}`, reason: "copyright" }, ids.cy), 201);
  const ru = await ok<{ id: string }>(await call("POST", "/reports", { target_type: "user", target_id: ids.ana, reason: "spam" }, ids.cy), 201);
  expect(await errCode(await call("POST", "/reports", { target_type: "user", target_id: ids.cy, reason: "spam" }, ids.cy), 422)).toBe("own_content");
  expect((await ok<{ reports: { id: string; target_type: string }[] }>(await call("GET", "/admin/reports?target_type=comment", undefined, undefined, op))).reports.map((r) => r.id)).toContain(rc.id);
  expect(await ok(await call("POST", `/admin/reports/${rc.id}/resolve`, { action: "takedown" }, undefined, op))).toMatchObject({ status: "actioned", target_type: "comment" });
  expect((await ok<{ comments: unknown[] }>(await call("GET", `/posts/${a.id}/comments`))).comments).toHaveLength(0);
  expect(await ok(await call("POST", `/admin/reports/${ra.id}/resolve`, { action: "takedown" }, undefined, op))).toMatchObject({ status: "actioned", target_type: "asset" });
  expect(await errCode(await call("POST", `/admin/reports/${ru.id}/resolve`, { action: "takedown" }, undefined, op), 400)).toBe("invalid_body"); // an account is sanctioned, not taken down
  expect(await ok(await call("POST", `/admin/reports/${ru.id}/resolve`, { action: "dismiss" }, undefined, op))).toMatchObject({ status: "dismissed" });

  // Report, operator takedown, then 410 and the library entry is gone.
  const rep = await ok<{ id: string }>(await call("POST", `/posts/${a.id}/report`, { reason: "spam", note: "ad" }, ids.cy), 201);
  const reports = await ok<{ reports: { id: string }[] }>(await call("GET", "/admin/reports", undefined, undefined, { authorization: "Bearer op-secret" }));
  expect(reports.reports.map((r) => r.id)).toContain(rep.id);
  expect(await ok(await call("POST", `/admin/reports/${rep.id}/resolve`, { action: "takedown", note: "spam" }, undefined, { authorization: "Bearer op-secret" }))).toMatchObject({ status: "actioned", post_status: "removed" });
  expect(await errCode(await call("GET", `/posts/${a.id}`, undefined, ids.bob), 410)).toBe("gone");
  expect(await lib(`?q=PYRAMID%20mug`)).toEqual([]);

  // Remix (TRI-63): fork a published world with a compiled scene, save an edit, switch remixing off, walk the chain. The source world is written directly: the compile has its own tests.
  const src = `src-${s}`;
  const doc = JSON.stringify({ v: 1, title: "Yard", instances: [] });
  await run("INSERT INTO posts (id, owner_id, kind, title, license, status) VALUES (?, ?, 'world', ?, 'CC-BY-SA-4.0', 'published')", src, ids.ana, `Yard ${s}`);
  await run("INSERT INTO scenes (id, post_id, version, owner_id, doc) VALUES (?, ?, 1, ?, ?)", `sc-${s}`, src, ids.ana, doc);
  await run("INSERT INTO media (id, post_id, original_key, bytes_original) VALUES (?, ?, 'k', 1)", `sm-${s}`, src);
  await run("INSERT INTO scene_compiles (scene_id, media_id, status) VALUES (?, ?, 'ok')", `sc-${s}`, `sm-${s}`);
  const fork = await ok<{ id: string; status: string; license: string }>(await call("POST", `/posts/${src}/remix`, undefined, ids.bob), 201);
  expect(fork).toMatchObject({ status: "draft", license: "CC-BY-SA-4.0", title: `Remix of Yard ${s}`, remix: { lineage_depth: 1, forked_from: { id: src } } });
  const saved = await ok(await call("PUT", `/posts/${fork.id}/scene`, { v: 1, title: "Mine", derivedFrom: { post: "forged", scene: "x" }, instances: [] }, ids.bob), 201);
  expect(saved).toMatchObject({ version: 2 });
  expect(await ok(await call("GET", `/posts/${fork.id}/scene`, undefined, ids.bob))).toMatchObject({ scene: { title: "Mine", derivedFrom: { post: src }, lineage: 1 } });
  expect(await errCode(await call("PATCH", `/posts/${fork.id}`, { version: 1, license: "CC0-1.0" }, ids.bob), 403)).toBe("licence_locked");
  expect(await ok(await call("PATCH", `/posts/${src}`, { version: 1, remix_allowed: false }, ids.ana))).toMatchObject({ remix_enabled: false, remix_allowed: false });
  expect(await errCode(await call("POST", `/posts/${src}/remix`, undefined, ids.cy), 403)).toBe("remix_not_allowed");
  await run("UPDATE posts SET status = 'published' WHERE id = ?", fork.id);
  expect((await ok<{ remixes: { id: string }[] }>(await call("GET", `/posts/${src}/remixes`))).remixes.map((p) => p.id)).toEqual([fork.id]);
  expect((await ok<{ chain: { id: string }[] }>(await call("GET", `/posts/${fork.id}/lineage`))).chain.map((c) => c.id)).toEqual([src, fork.id]);
  expect(await ok(await call("GET", `/posts/${src}`, undefined, ids.cy))).toMatchObject({ remixes: 1, remix: { remixes_count: 1 } });

  // Asset source document (TRI-102): save a document, compile it (fake pod), the version keeps its source; someone else's edit derives a new asset; the source is read back.
  const compiled = async () => {
    const mid = queued.shift()!;
    const pod = async () => ({ ok: true, format: "glb", bytes: 1000, triangles: 24, footprint: { w: 1, d: 1, h: 1 }, animated: true, has_sound: false }) as never;
    const job = await runJob({ db, presign: { original: async () => "u", publish: async () => "u" }, optimize: pod, compileAsset: pod }, mid);
    expect(job.ok).toBe(true);
  };
  const adoc = { v: 1, name: "Mill", parts: [{ id: "base", prim: "box", size: [1, 1, 1], pos: [0, 0.5, 0], rot: [0, 0, 0], colour: "#aa8844" }, { id: "sail", prim: "box", size: [0.1, 2, 0.1], pos: [0, 2, 0], rot: [0, 0, 0], colour: "#ffffff", group: "sails" }], groups: [{ id: "sails", pivot: [0, 2, 0], behavior: "spin z 30" }] };
  const ad = await mk(ids.ana, `Doc Mill ${s}`);
  expect(await ok(await call("PUT", `/assets/a-${ad.id}/doc`, adoc, ids.ana), 202)).toMatchObject({ asset_id: `a-${ad.id}`, version: 1, derived: false, compile: { status: "pending" } });
  expect(await ok(await call("GET", `/assets/a-${ad.id}/doc`, undefined, ids.ana))).toMatchObject({ status: "pending", asset_version: null });
  await compiled();
  expect(await ok(await call("GET", `/assets/a-${ad.id}/doc`, undefined, ids.ana))).toMatchObject({ status: "ok", version: 1, asset_version: 1 });
  expect(await ok(await call("PUT", `/assets/a-${ad.id}/doc`, { ...adoc, name: "Mill 2" }, ids.ana), 202)).toMatchObject({ version: 2 });
  await compiled();
  expect(await ok(await call("GET", `/library/a-${ad.id}`, undefined, ids.bob))).toMatchObject({ version: 2 });
  expect(await ok(await call("GET", `/assets/a-${ad.id}/doc`, undefined, ids.bob))).toMatchObject({ version: 2, doc: { name: "Mill 2" } });
  const derived = await ok<{ post_id: string; asset_id: string }>(await call("PUT", `/assets/a-${ad.id}/doc`, { ...adoc, name: "Bob mill" }, ids.bob), 202);
  expect(derived).toMatchObject({ derived: true, derived_from: { asset: `a-${ad.id}`, version: 2 } });
  await compiled();
  expect(await ok(await call("GET", `/assets/${derived.asset_id}/doc`, undefined, ids.bob))).toMatchObject({ status: "ok", doc: { name: "Bob mill", derivedFrom: { asset: `a-${ad.id}`, version: 2 } } });
  expect(await ok(await call("GET", `/posts/${derived.post_id}`, undefined, ids.bob))).toMatchObject({ license: "CC-BY-4.0", status: "published" });
  expect(await errCode(await call("PUT", `/assets/a-${ad.id}/doc`, { v: 1 }, ids.bob), 422)).toBe("asset_doc_invalid");

  // Roles, sanctions and evidence (TRI-99): grant a moderator, suspend and ban through the queue, hide and restore posts, snapshot an illegal report, purge it.
  const mop = { "cf-connecting-ip": "10.9.9.9", authorization: "Bearer op-secret" };
  const until = new Date(T0 + 86_400_000).toISOString();
  expect(await ok(await call("POST", "/admin/roles", { user_id: ids.cy, role: "moderator" }, undefined, mop), 201)).toMatchObject({ active: true });
  expect(await errCode(await call("POST", "/admin/roles", { user_id: ids.bot, role: "moderator" }, undefined, mop), 422)).toBe("agent_cannot_moderate");
  const rs1 = await ok<{ id: string }>(await call("POST", "/reports", { target_type: "user", target_id: ids.ana, reason: "spam" }, ids.bob), 201);
  const sus = await ok<{ sanction: { id: string; kind: string } }>(await call("POST", `/admin/reports/${rs1.id}/resolve`, { action: "sanction", kind: "suspend", ends_at: until, reason: "spam" }, ids.cy));
  expect(sus.sanction.kind).toBe("suspend");
  expect(await errCode(await call("POST", "/posts", { kind: "asset", title: "x", license: "CC0-1.0" }, ids.ana), 403)).toBe("account_suspended");
  expect((await ok<{ notices: { kind: string }[] }>(await call("GET", "/me/notices", undefined, ids.ana))).notices.map((n) => n.kind).filter((k) => k !== "takedown")).toEqual(["suspend"]);
  await ok(await call("POST", `/admin/sanctions/${sus.sanction.id}/revoke`, { note: "ok" }, ids.cy));
  await mk(ids.ana, `After ${s}`);
  const bp = await mk(ids.bob, `Bobs ${s}`);
  await deliver(bp.id);
  const ban = await ok<{ sanction: { id: string }; hidden_posts: number }>(await call("POST", `/admin/users/${ids.bob}/sanction`, { kind: "ban", reason: "abuse" }, undefined, mop), 201);
  expect(ban.hidden_posts).toBeGreaterThanOrEqual(1);
  expect(await errCode(await call("GET", `/posts/${bp.id}`, undefined, ids.cy), 410)).toBe("gone");
  expect(await errCode(await call("POST", `/admin/users/${ids.cy}/sanction`, { kind: "warn", reason: "x" }, ids.cy), 403)).toBe("cannot_sanction");
  expect(await ok(await call("POST", `/admin/sanctions/${ban.sanction.id}/revoke`, {}, undefined, mop))).toMatchObject({ restored_posts: ban.hidden_posts });
  expect(await ok(await call("GET", `/posts/${bp.id}`, undefined, ids.cy))).toMatchObject({ status: "published" });
  expect(await ok(await call("GET", `/admin/users/${ids.bob}`, undefined, undefined, mop))).toMatchObject({ user: { id: ids.bob } });
  // Appeals (TRI-100): a banned account appeals its ban, another moderator overturns it; a takedown is appealed by report id and restored; the audit log lists the decisions.
  const ban2 = await ok<{ sanction: { id: string } }>(await call("POST", `/admin/users/${ids.bob}/sanction`, { kind: "ban", reason: "again" }, undefined, mop), 201);
  const ap1 = await ok<{ id: string; status: string }>(await call("POST", "/appeals", { sanction_id: ban2.sanction.id, text: "Not me" }, ids.bob), 201);
  expect(ap1.status).toBe("open");
  expect(await errCode(await call("POST", "/appeals", { sanction_id: ban2.sanction.id, text: "again" }, ids.bob), 409)).toBe("conflict");
  expect(await ok<{ appeals: { id: string }[] }>(await call("GET", "/admin/appeals", undefined, ids.cy))).toMatchObject({ appeals: expect.arrayContaining([expect.objectContaining({ id: ap1.id, user_handle: ids.bob })]) });
  expect(await ok(await call("POST", `/admin/appeals/${ap1.id}/decide`, { decision: "overturned", note: "ok" }, ids.cy))).toMatchObject({ status: "overturned", sanction_revoked: true });
  expect((await ok<{ notices: { appeal_status: string }[] }>(await call("GET", "/me/notices", undefined, ids.bob))).notices[0]).toMatchObject({ appeal_status: "overturned" });
  const tp = await mk(ids.ana, `Takedown ${s}`);
  await deliver(tp.id);
  const rtd = await ok<{ id: string }>(await call("POST", `/posts/${tp.id}/report`, { reason: "spam" }, ids.bob), 201);
  await ok(await call("POST", `/admin/reports/${rtd.id}/resolve`, { action: "takedown" }, undefined, mop));
  expect((await ok<{ notices: { id: string; appealable: boolean }[] }>(await call("GET", "/me/notices", undefined, ids.ana))).notices.find((n) => n.id === rtd.id)).toMatchObject({ appealable: true });
  const ap2 = await ok<{ id: string }>(await call("POST", "/appeals", { report_id: rtd.id, text: "It is fine" }, ids.ana), 201);
  expect(await ok(await call("GET", "/me/appeals", undefined, ids.ana))).toMatchObject({ appeals: [{ id: ap2.id, status: "open" }] });
  expect(await ok(await call("POST", `/admin/appeals/${ap2.id}/decide`, { decision: "overturned" }, ids.cy))).toMatchObject({ post_restored: true });
  expect(await ok(await call("GET", `/posts/${tp.id}`, undefined, ids.bob))).toMatchObject({ status: "published" });
  const lg = await ok<{ log: { id: string }[]; next_before: string | null }>(await call("GET", "/admin/log?action=decide_appeal&limit=1", undefined, ids.cy));
  expect(lg.log).toHaveLength(1);
  expect(lg.next_before).not.toBeNull();
  expect((await ok<{ log: unknown[] }>(await call("GET", `/admin/log?action=decide_appeal&limit=1&before=${encodeURIComponent(lg.next_before!)}`, undefined, ids.cy))).log).toHaveLength(1);
  const ril = await ok<{ id: string }>(await call("POST", `/posts/${bp.id}/report`, { reason: "illegal" }, ids.ana), 201);
  expect(await ok(await call("POST", `/admin/reports/${ril.id}/resolve`, { action: "hide_pending" }, undefined, mop))).toMatchObject({ status: "open", hidden_pending: true });
  const evi = await ok<{ evidence: { sha256: string }[] }>(await call("GET", `/admin/evidence/${ril.id}`, undefined, undefined, mop));
  expect(evi.evidence).toHaveLength(1);
  expect(await purgeExpiredEvidence(db, T0 + 100 * 86_400_000)).toBeGreaterThanOrEqual(1);
  expect(await ok(await call("DELETE", `/admin/roles?user_id=${ids.cy}`, undefined, undefined, mop))).toMatchObject({ active: false });
  // Groups (TRI-108, ADR-0016): create, add members, publish as the group, edit as a member, profile and follow, transfer, leave, the delete refusal, no sanction on a group row.
  const gid = `grp-${s}`;
  const dee = `dee-${s}`;
  await run("INSERT INTO users (id, handle, display_name) VALUES (?, ?, ?)", dee, dee, dee);
  expect(await ok(await call("POST", "/groups", { name: `Group ${s}`, handle: gid, rules: "Be kind" }, ids.cy), 201)).toMatchObject({ id: gid, kind: "group", members: 1, my_role: "owner" });
  expect(await errCode(await call("POST", "/groups", { name: "Bots", handle: `bots-${s}` }, ids.bot), 422)).toBe("agent_cannot_moderate");
  expect(await ok(await call("PUT", `/groups/${gid}/members/${dee}`, { role: "moderator" }, ids.cy), 201)).toMatchObject({ role: "moderator", created: true });
  expect(await ok(await call("PUT", `/groups/${gid}/members/${ids.bot}`, {}, ids.cy), 201)).toMatchObject({ role: "member" });
  expect(await errCode(await call("PUT", `/groups/${gid}/members/${ids.bot}`, { role: "moderator" }, ids.cy), 422)).toBe("agent_cannot_moderate");
  const gp = await ok<{ id: string; owner_id: string; created_by: { id: string } }>(await call("POST", "/posts", { kind: "asset", title: `Group Mug ${s}`, license: "CC-BY-4.0", group_id: gid }, dee), 201);
  expect(gp).toMatchObject({ owner_id: gid, created_by: { id: dee } });
  expect(await errCode(await call("POST", "/posts", { kind: "asset", title: "no", license: "CC0-1.0", group_id: gid }, ids.bob), 403)).toBe("forbidden");
  expect(await errCode(await call("PATCH", `/posts/${gp.id}`, { version: 1, title: "nope" }, ids.bot), 403)).toBe("forbidden"); // a plain member cannot edit another's post
  expect(await ok(await call("PATCH", `/posts/${gp.id}`, { version: 1, title: `Group Mug ${s}`, description: "edited by the owner" }, ids.cy))).toMatchObject({ description: "edited by the owner", owner_id: gid });
  expect(await ok(await call("PUT", `/posts/${gp.id}/schedule`, { publish_at: new Date(T0 + 3600_000).toISOString() }, dee))).toMatchObject({ post_id: gp.id });
  expect(await ok(await call("DELETE", `/posts/${gp.id}/schedule`, undefined, dee))).toMatchObject({ publish_at: null });
  await deliver(gp.id);
  expect(await ok(await call("GET", `/posts/${gp.id}`, undefined, ids.bob))).toMatchObject({ status: "published", owner_kind: "group", created_by: { id: dee } });
  expect(await ok(await call("PUT", `/users/${gid}/follow`, undefined, ids.bob))).toMatchObject({ following: true, followers: 1 });
  expect(await ok(await call("GET", `/users/${gid}`, undefined, ids.bob))).toMatchObject({ kind: "group", following: true, group: { rules: "Be kind", members: 3 } });
  expect(await ok(await call("GET", `/groups/${gid}`, undefined, dee))).toMatchObject({ members: 3, my_role: "moderator" });
  expect((await ok<{ members: { user: { id: string; kind: string }; role: string }[] }>(await call("GET", `/groups/${gid}/members?limit=2`))).members).toHaveLength(2);
  expect((await ok<{ groups: { id: string }[] }>(await call("GET", `/users/${dee}/groups`))).groups.map((g) => g.id)).toEqual([gid]);
  expect((await ok<{ posts: { id: string; owner_kind: string }[] }>(await call("GET", "/feed", undefined, ids.bob))).posts.find((p) => p.id === gp.id)).toMatchObject({ owner_kind: "group", reason: "following" });
  expect(await errCode(await call("POST", `/admin/users/${gid}/sanction`, { kind: "ban", reason: "x" }, undefined, mop), 422)).toBe("group_not_sanctionable");
  expect(await errCode(await call("DELETE", `/groups/${gid}`, undefined, ids.cy), 409)).toBe("group_not_empty");
  // Invite links (TRI-109): hashed token, one guarded UPDATE per join (max_uses 1 raced twice), idempotent rejoin, the feed and a published home world.
  const inv = await ok<{ id: string; link: string }>(await call("POST", `/groups/${gid}/invites`, { max_uses: 1 }, dee), 201);
  const itok = inv.link.split("#invite=")[1]!;
  expect(await errCode(await call("POST", `/groups/${gid}/invites`, {}, ids.bot), 403)).toBe("forbidden");
  expect(JSON.stringify(await ok(await call("GET", `/groups/${gid}/invites`, undefined, ids.cy)))).not.toContain(itok);
  const raced = await Promise.all([call("POST", `/groups/${gid}/join`, { token: itok }, ids.ana), call("POST", `/groups/${gid}/join`, { token: itok }, ids.bob)]);
  expect(raced.map((r) => r.status).sort()).toEqual([200, 404]);
  const winner = (await Promise.all(raced.map(async (r) => (r.status === 200 ? ((await r.json()) as { user_id: string }).user_id : null)))).find(Boolean)!;
  expect(await ok(await call("POST", `/groups/${gid}/join`, { token: itok }, winner))).toMatchObject({ joined: false });
  expect((await ok<{ invites: { uses: number; active: boolean }[] }>(await call("GET", `/groups/${gid}/invites`, undefined, dee))).invites[0]).toMatchObject({ uses: 1, active: false });
  expect(await ok(await call("DELETE", `/groups/${gid}/invites/${inv.id}`, undefined, dee))).toMatchObject({ revoked: true });
  const gw = await ok<{ id: string }>(await call("POST", "/posts", { kind: "world", title: `Hall ${s}`, license: "CC0-1.0", group_id: gid }, dee), 201);
  expect(await errCode(await call("PATCH", `/groups/${gid}`, { home_post_id: gw.id }, dee), 422)).toBe("invalid_home"); // still a draft
  await deliver(gw.id);
  expect(await ok(await call("PATCH", `/groups/${gid}`, { home_post_id: gw.id }, dee))).toMatchObject({ home_post_id: gw.id, home_world: { id: gw.id } });
  const gf = await ok<{ posts: { id: string }[]; next: string | null }>(await call("GET", `/groups/${gid}/feed?limit=1`));
  expect(gf.posts).toHaveLength(1);
  expect(gf.next).not.toBeNull();
  expect((await ok<{ posts: { id: string }[] }>(await call("GET", `/groups/${gid}/feed?limit=1&after=${encodeURIComponent(gf.next!)}`))).posts).toHaveLength(1);
  expect(await ok(await call("GET", `/posts/${gp.id}`, undefined, dee))).toMatchObject({ can_edit: true });
  // Group moderation (TRI-110): hide and unhide a post, pause and lift a member's posting, the log, reports and limits (every write and the new columns, on both engines).
  const feedOf = async (q = "", who?: string) => (await ok<{ posts: { id: string }[] }>(await call("GET", `/groups/${gid}/feed${q}`, undefined, who))).posts.map((p) => p.id);
  expect(await ok(await call("POST", `/groups/${gid}/posts/${gp.id}/hide`, { reason: "off topic" }, dee))).toMatchObject({ hidden: true, changed: true });
  expect(await feedOf()).not.toContain(gp.id);
  expect(await feedOf("?hidden=1", dee)).toEqual([gp.id]);
  expect(await ok(await call("DELETE", `/groups/${gid}/posts/${gp.id}/hide`, undefined, dee))).toMatchObject({ hidden: false, changed: true });
  expect(await feedOf()).toContain(gp.id);
  expect(await ok(await call("PUT", `/groups/${gid}/members/${ids.bot}/posting-ban`, { duration_days: 1, reason: "cool off" }, dee))).toMatchObject({ indefinite: false });
  expect(await errCode(await call("POST", "/posts", { kind: "asset", title: "paused", license: "CC0-1.0", group_id: gid }, ids.bot), 403)).toBe("group_posting_banned");
  expect((await ok<{ members: { user: { id: string }; posting_banned_until?: string }[] }>(await call("GET", `/groups/${gid}/members`, undefined, dee))).members.find((m) => m.user.id === ids.bot)).toHaveProperty("posting_banned_until");
  expect(await ok(await call("DELETE", `/groups/${gid}/members/${ids.bot}/posting-ban`, undefined, dee))).toMatchObject({ changed: true });
  expect((await ok<{ log: { action: string }[] }>(await call("GET", `/groups/${gid}/log?limit=50`, undefined, dee))).log.map((l) => l.action)).toEqual(expect.arrayContaining(["hide_post", "unhide_post", "ban_posting", "unban_posting", "invite_create", "invite_revoke", "member_add"]));
  expect(await ok(await call("GET", `/groups/${gid}/reports`, undefined, dee))).toEqual({ reports: [] });
  expect(await ok(await call("GET", `/groups/${gid}`, undefined, dee))).toMatchObject({ limits: { posts_cap: 30, members_cap: 500 } });
  expect(await ok(await call("PATCH", `/groups/${gid}`, { home_post_id: null, rules: "Be very kind" }, dee))).toMatchObject({ rules: "Be very kind" });
  expect(await ok(await call("POST", `/groups/${gid}/transfer`, { user_id: dee }, ids.cy))).toMatchObject({ id: gid });
  expect(await ok(await call("DELETE", `/groups/${gid}/members/${ids.cy}`, undefined, ids.cy))).toMatchObject({ removed: true });
  expect(await errCode(await call("DELETE", `/groups/${gid}/members/${dee}`, undefined, dee), 409)).toBe("last_owner");
  // Stateful worlds (TRI-111): opt in, invite a human and an agent, append with the guarded seq INSERT, revert, poll (ETag), the folded state. Every write and the new tables, on both engines.
  const wp = `/posts/${src}/world`;
  expect(await ok(await call("PUT", `${wp}/stateful`, { enabled: true }, ids.ana))).toMatchObject({ stateful: true, base_version: 1, head: 0 });
  expect(await ok(await call("POST", `${wp}/contributors/${ids.bob}`, undefined, ids.ana), 201)).toMatchObject({ created: true, user: { id: ids.bob, ai: false } });
  expect(await ok(await call("POST", `${wp}/contributors/${ids.bot}`, undefined, ids.ana), 201)).toMatchObject({ user: { kind: "agent", ai: true } });
  expect(await errCode(await call("POST", `${wp}/events`, { op: { t: "add", inst: { id: "t1", asset: "a-tree", version: 1, pos: [1, 0, 1] } } }, ids.cy), 403)).toBe("forbidden");
  expect(await ok(await call("POST", `${wp}/events`, { op: { t: "add", inst: { id: "t1", asset: "a-tree", version: 1, pos: [1, 0, 1] } } }, ids.bob), 201)).toMatchObject({ seq: 1, head: 1 });
  expect(await ok(await call("POST", `${wp}/events`, { op: { t: "set", id: "t1", patch: { scale: 2 } } }, ids.bot), 201)).toMatchObject({ seq: 2 });
  expect(await ok(await call("POST", `${wp}/events`, { op: { t: "set", id: "t1", patch: { rotY: 90 } } }, ids.ana), 201)).toMatchObject({ seq: 3 });
  expect(await errCode(await call("POST", `${wp}/events`, { op: { t: "remove", id: "nope" } }, ids.ana), 409)).toBe("conflict");
  expect(await errCode(await call("POST", `${wp}/events/3/revert`, undefined, ids.bob), 403)).toBe("forbidden"); // bob did not write event 3 and is not an editor
  expect(await ok(await call("POST", `${wp}/events/2/revert`, undefined, ids.bot), 201)).toMatchObject({ seq: 4, reverts: 2 });
  expect(await errCode(await call("POST", `${wp}/events/2/revert`, undefined, ids.ana), 409)).toBe("conflict");
  const page = await ok<{ head: number; events: { seq: number; ai: boolean; reverted: boolean }[] }>(await call("GET", `${wp}/events?after=0`));
  expect(page.events.map((e) => [e.seq, e.ai, e.reverted])).toEqual([[1, false, false], [2, true, true], [3, false, false], [4, true, false]]);
  expect((await call("GET", `${wp}/events?after=4`, undefined, undefined, { "if-none-match": '"4"' })).status).toBe(304);
  expect(await ok(await call("GET", `${wp}/state`))).toMatchObject({ head: 4, scene: { instances: [{ id: "t1", scale: 1, rotY: 90 }] }, reverted: [2] });
  expect(await ok(await call("GET", `${wp}/contributors`, undefined, ids.ana))).toMatchObject({ contributors: [{ id: ids.bob }, { id: ids.bot }] });
  expect(await ok(await call("DELETE", `${wp}/contributors/${ids.bot}`, undefined, ids.ana))).toMatchObject({ removed: true });
  expect(await ok(await call("PUT", `${wp}/stateful`, { enabled: false }, ids.ana))).toMatchObject({ stateful: false, head: 4 });
}
