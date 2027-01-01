import type { Db } from "./db";
import { ApiError } from "./errors";
import type { Auth } from "./auth";
import { modLog, revokeSanction, type Moderator, type Sanction } from "./sanctions";
import { restorePost, TARGETS, type Report, type TargetType } from "./moderation";
import { APPEAL, APPEAL_WINDOW_DAYS } from "../limits";

/** Appeals (TRI-100, decision D7): 14 days from the act, one appeal per sanction or takedown, decided by someone other than who acted. See docs/moderation.md. */
const DAY = 86_400_000;
const WINDOW_MS = APPEAL_WINDOW_DAYS * DAY;
const iso = (ms: number) => new Date(ms).toISOString();
const deadline = (fromIso: string) => iso(Date.parse(fromIso) + WINDOW_MS);
const obj = (b: unknown) => (typeof b === "object" && b !== null ? b : {}) as Record<string, unknown>;

export interface Appeal { id: string; sanction_id: string | null; report_id: string | null; user_id: string; text: string; status: "open" | "upheld" | "overturned"; created_at: string; decided_by: string | null; decided_at: string | null; decision_note: string | null }
/** What the appellant sees of an appeal: never who decided. */
export const appealView = (a: Appeal) => ({ id: a.id, sanction_id: a.sanction_id, report_id: a.report_id, text: a.text, status: a.status, created_at: a.created_at, decided_at: a.decided_at, decision_note: a.decision_note });

/** Who owns what a report was about (a comment's author, an asset's or post's owner); null when it is gone. */
async function targetOwner(db: Db, type: TargetType, id: string): Promise<string | null> {
  const row = type === "post" ? await db.prepare("SELECT owner_id AS o FROM posts WHERE id = ?").bind(id).first<{ o: string }>()
    : type === "asset" ? await db.prepare("SELECT owner_id AS o FROM assets WHERE id = ? LIMIT 1").bind(id).first<{ o: string }>()
    : type === "comment" ? await db.prepare("SELECT author_id AS o FROM comments WHERE id = ?").bind(id).first<{ o: string }>()
    : null;
  return row?.o ?? null;
}

/**
 * POST /appeals: `{sanction_id | report_id, text}`. A report_id is a takedown of the caller's own post, asset or comment (a report that was actioned).
 * 404 when it is not the caller's, 409 when it was appealed already (or the sanction is revoked), 410 `appeal_window_closed` after 14 days.
 * Not blocked by the suspended/banned guard. `limited` runs only once the appeal is valid.
 */
export async function fileAppeal(db: Db, me: Auth, body: unknown, nowMs: number, limited: () => Promise<void>) {
  const b = obj(body);
  const { sanction_id: sid, report_id: rid } = b;
  if ((sid === undefined) === (rid === undefined) || (sid !== undefined && typeof sid !== "string") || (rid !== undefined && typeof rid !== "string")) throw new ApiError("invalid_body", "Give exactly one of sanction_id or report_id");
  if (typeof b.text !== "string" || b.text.trim().length < 1 || b.text.length > APPEAL.maxText) throw new ApiError("invalid_body", `text must be 1 to ${APPEAL.maxText} characters`);
  const text = b.text.trim();
  let from: string;
  if (typeof sid === "string") {
    const s = await db.prepare("SELECT * FROM sanctions WHERE id = ?").bind(sid).first<Sanction>();
    if (!s || s.user_id !== me.id) throw new ApiError("not_found", "No such sanction");
    if (await db.prepare("SELECT 1 AS ok FROM appeals WHERE sanction_id = ?").bind(s.id).first()) throw new ApiError("conflict", "This sanction was already appealed");
    if (s.revoked_at) throw new ApiError("conflict", "This sanction is already revoked");
    from = s.starts_at;
  } else {
    const r = await db.prepare("SELECT * FROM reports WHERE id = ?").bind(rid as string).first<Report>();
    const owner = r && r.status === "actioned" && TARGETS.includes(r.target_type) && r.target_type !== "user" ? await targetOwner(db, r.target_type, r.target_id) : null;
    if (!r || owner !== me.id) throw new ApiError("not_found", "No such takedown");
    // Several reports on one target are settled by one act: one appeal covers it, whichever report it names.
    if (await db.prepare("SELECT 1 AS ok FROM appeals a JOIN reports x ON x.id = a.report_id WHERE x.target_type = ? AND x.target_id = ?").bind(r.target_type, r.target_id).first()) throw new ApiError("conflict", "This takedown was already appealed");
    from = r.resolved_at ?? r.created_at;
  }
  if (nowMs - Date.parse(from) > WINDOW_MS) throw new ApiError("appeal_window_closed", `An appeal must be filed within ${APPEAL_WINDOW_DAYS} days`, { deadline: deadline(from) });
  await limited();
  const id = crypto.randomUUID();
  await db.prepare("INSERT INTO appeals (id, sanction_id, report_id, user_id, \"text\", status, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?)").bind(id, typeof sid === "string" ? sid : null, typeof rid === "string" ? rid : null, me.id, text, iso(nowMs)).run();
  return appealView((await db.prepare("SELECT * FROM appeals WHERE id = ?").bind(id).first<Appeal>())!);
}

export async function myAppeals(db: Db, userId: string) {
  const { results } = await db.prepare("SELECT * FROM appeals WHERE user_id = ? ORDER BY created_at DESC, id").bind(userId).all<Appeal>();
  return { appeals: results.map(appealView) };
}

/**
 * GET /me/notices: the account's own sanctions and takedowns. Sanctions in force, plus any from the last 14 days, plus any that were appealed.
 * Each carries `appealable`, `appeal_deadline` and its appeal (`appeal_id`, `appeal_status`, `decision_note`). A takedown notice (`kind: "takedown"`) names the reason category and the kind of
 * content only: no reporter, and one notice per target however many reports were settled by the act. `id` is the sanction id, or the report id for a takedown (the handle to appeal with).
 * Never the moderator.
 */
export async function myNotices(db: Db, userId: string, nowMs: number) {
  const now = iso(nowMs);
  const since = iso(nowMs - WINDOW_MS);
  const { results: sanctions } = await db.prepare(
    `SELECT s.id, s.kind, s.reason, s.starts_at, s.ends_at, s.revoked_at, a.id AS appeal_id, a.status AS appeal_status, a.decision_note
     FROM sanctions s LEFT JOIN appeals a ON a.sanction_id = s.id
     WHERE s.user_id = ? AND (a.id IS NOT NULL OR (s.revoked_at IS NULL AND (s.ends_at IS NULL OR s.ends_at > ? OR s.starts_at >= ?)))
     ORDER BY s.starts_at DESC, s.id`,
  ).bind(userId, now, since).all<{ id: string; kind: string; reason: string; starts_at: string; ends_at: string | null; revoked_at: string | null; appeal_id: string | null; appeal_status: string | null; decision_note: string | null }>();
  const { results: takedowns } = await db.prepare(
    `SELECT r.id, r.target_type, r.target_id, r.reason, r.resolved_at AS starts_at
     FROM reports r
     WHERE r.status = 'actioned' AND r.resolved_at IS NOT NULL AND r.target_type <> 'user' AND (
       (r.target_type = 'post' AND EXISTS (SELECT 1 FROM posts p WHERE p.id = r.target_id AND p.owner_id = ?))
       OR (r.target_type = 'asset' AND EXISTS (SELECT 1 FROM assets x WHERE x.id = r.target_id AND x.owner_id = ?))
       OR (r.target_type = 'comment' AND EXISTS (SELECT 1 FROM comments c WHERE c.id = r.target_id AND c.author_id = ?)))
     ORDER BY r.created_at, r.id`,
  ).bind(userId, userId, userId).all<{ id: string; target_type: string; target_id: string; reason: string; starts_at: string }>();
  const { results: mine } = await db.prepare("SELECT a.id, a.status, a.decision_note, x.target_type, x.target_id FROM appeals a JOIN reports x ON x.id = a.report_id WHERE a.user_id = ?").bind(userId).all<{ id: string; status: string; decision_note: string | null; target_type: string; target_id: string }>();
  const appealOf = new Map(mine.map((m) => [`${m.target_type}:${m.target_id}`, m]));
  const seen = new Set<string>();
  const taken = takedowns.filter((t) => { const k = `${t.target_type}:${t.target_id}`; return seen.has(k) ? false : (seen.add(k), true); }); // the first report of a target stands for the act
  const notices = [
    ...sanctions.map((s) => ({
      id: s.id, kind: s.kind, reason: s.reason, starts_at: s.starts_at, ends_at: s.ends_at, revoked: !!s.revoked_at,
      appealable: !s.appeal_id && !s.revoked_at && nowMs - Date.parse(s.starts_at) <= WINDOW_MS, appeal_deadline: deadline(s.starts_at),
      appeal_id: s.appeal_id, appeal_status: s.appeal_status, decision_note: s.decision_note,
    })),
    ...taken.flatMap((t) => {
      const ap = appealOf.get(`${t.target_type}:${t.target_id}`);
      if (!ap && nowMs - Date.parse(t.starts_at) > WINDOW_MS) return [];
      return [{
        id: t.id, kind: "takedown", reason: t.reason, target_type: t.target_type, starts_at: t.starts_at, ends_at: null, revoked: ap?.status === "overturned",
        appealable: !ap && nowMs - Date.parse(t.starts_at) <= WINDOW_MS, appeal_deadline: deadline(t.starts_at),
        appeal_id: ap?.id ?? null, appeal_status: ap?.status ?? null, decision_note: ap?.decision_note ?? null,
      }];
    }),
  ].sort((x, y) => (x.starts_at < y.starts_at ? 1 : x.starts_at > y.starts_at ? -1 : 0));
  return { notices };
}

const STATUSES = ["open", "upheld", "overturned"];
/** GET /admin/appeals?status=open: oldest first, each with what was appealed. Moderators see who acted (as in the queue); the appellant never does. */
export async function listAppeals(db: Db, statusParam: string | null, limitParam: number) {
  const status = statusParam ?? "open";
  if (!STATUSES.includes(status)) throw new ApiError("invalid_body", "status must be open, upheld or overturned");
  const limit = Math.max(1, Math.min(limitParam || APPEAL.pageSize, 100));
  const { results } = await db.prepare(
    `SELECT a.*, u.handle AS user_handle, s.kind AS s_kind, s.reason AS s_reason, s.ends_at AS s_ends_at, s.starts_at AS s_starts_at, s.issued_by AS s_by, s.revoked_at AS s_revoked_at,
       r.target_type AS r_type, r.target_id AS r_target, r.reason AS r_reason, r.resolution_note AS r_note, r.resolved_by AS r_by, r.resolved_at AS r_at
     FROM appeals a JOIN users u ON u.id = a.user_id LEFT JOIN sanctions s ON s.id = a.sanction_id LEFT JOIN reports r ON r.id = a.report_id
     WHERE a.status = ? ORDER BY a.created_at ${status === "open" ? "ASC" : "DESC"}, a.id LIMIT ?`,
  ).bind(status, limit).all<Appeal & Record<string, string | null>>();
  return {
    appeals: results.map((a) => ({
      ...appealView(a), user_id: a.user_id, user_handle: a.user_handle, decided_by: a.decided_by,
      context: a.sanction_id
        ? { type: "sanction", kind: a.s_kind, reason: a.s_reason, starts_at: a.s_starts_at, ends_at: a.s_ends_at, issued_by: a.s_by, revoked_at: a.s_revoked_at }
        : { type: "takedown", target_type: a.r_type, target_id: a.r_target, reason: a.r_reason, note: a.r_note, resolved_by: a.r_by, resolved_at: a.r_at },
    })),
  };
}

/**
 * POST /admin/appeals/:id/decide: `{decision: "upheld" | "overturned", note?}`. Operator or moderator, never an agent (requireModerator). The decider is not the appellant and not the person
 * who acted (issued the sanction, resolved the report), except the operator who acted while no other moderator role exists. Overturning revokes the sanction (and restores
 * what a ban hid) or restores the taken-down content; upholding changes nothing. One `moderation_log` row records before and after.
 */
export async function decideAppeal(db: Db, mod: Moderator, id: string, body: unknown, nowMs: number) {
  const b = obj(body);
  if (b.decision !== "upheld" && b.decision !== "overturned") throw new ApiError("invalid_body", "decision must be upheld or overturned");
  if (b.note !== undefined && (typeof b.note !== "string" || b.note.length > APPEAL.maxNote)) throw new ApiError("invalid_body", `note must be at most ${APPEAL.maxNote} characters`);
  const note = ((b.note as string | undefined) ?? "").trim();
  const a = await db.prepare("SELECT * FROM appeals WHERE id = ?").bind(id).first<Appeal>();
  if (!a) throw new ApiError("not_found", "No such appeal");
  if (a.status !== "open") throw new ApiError("conflict", `This appeal is already ${a.status}`);
  const sanction = a.sanction_id ? await db.prepare("SELECT * FROM sanctions WHERE id = ?").bind(a.sanction_id).first<Sanction>() : null;
  const report = a.report_id ? await db.prepare("SELECT * FROM reports WHERE id = ?").bind(a.report_id).first<Report>() : null;
  if (mod.id === a.user_id) throw new ApiError("forbidden", "You cannot decide your own appeal");
  const actedBy = sanction?.issued_by ?? report?.resolved_by ?? null;
  if (actedBy === mod.id) {
    const others = await db.prepare("SELECT 1 AS ok FROM user_roles WHERE role = 'moderator' AND scope_type = 'platform' AND revoked_at IS NULL AND user_id <> ? LIMIT 1").bind(mod.id).first();
    if (!mod.operator || others) throw new ApiError("forbidden", "Another moderator must decide an appeal of your own decision");
  }
  const at = iso(nowMs);
  const claimed = await db.prepare("UPDATE appeals SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ? AND status = 'open'").bind(b.decision, mod.id, at, note, id).run();
  if (claimed.meta.changes === 0) throw new ApiError("conflict", "This appeal was just decided");
  const after: Record<string, unknown> = { status: b.decision };
  if (b.decision === "overturned") {
    if (sanction) {
      after.sanction_revoked = !sanction.revoked_at;
      after.restored_posts = sanction.revoked_at ? 0 : (await revokeSanction(db, mod, sanction.id, { note: `appeal ${id}: ${note}`.slice(0, 500) }, nowMs)).restored_posts;
    } else if (report) {
      if (report.target_type === "post") {
        const p = await db.prepare("SELECT status, hidden_by_sanction_id AS h FROM posts WHERE id = ?").bind(report.target_id).first<{ status: string; h: string | null }>();
        after.post_restored = !!p && p.status === "removed" && !p.h;
        if (after.post_restored) await restorePost(db, mod.id, report.target_id, { note: `appeal ${id}` }, nowMs);
      } else if (report.target_type === "asset") {
        after.asset_restored = (await db.prepare("UPDATE assets SET removed_at = NULL WHERE id = ? AND removed_at IS NOT NULL").bind(report.target_id).run()).meta.changes > 0;
      } else {
        after.comment_restored = (await db.prepare("UPDATE comments SET hidden_at = NULL WHERE id = ? AND hidden_at IS NOT NULL").bind(report.target_id).run()).meta.changes > 0;
      }
    }
  }
  await modLog(db, mod.id, "decide_appeal", "appeal", id, JSON.stringify({ before: { status: "open", sanction_id: a.sanction_id, report_id: a.report_id, user_id: a.user_id }, after, note }), at);
  return { id, status: b.decision as "upheld" | "overturned", decided_at: at, ...after };
}

export interface LogQuery { actor: string | null; target_type: string | null; target_id: string | null; action: string | null; limit: number; before: string | null }
/** GET /admin/log: the moderation log newest first. `before` is the `next_before` of the previous page (`<at>,<id>`); the rest are exact-match filters. */
export async function auditLog(db: Db, q: LogQuery) {
  const limit = Math.max(1, Math.min(q.limit || APPEAL.pageSize, 100));
  const where: string[] = [];
  const args: unknown[] = [];
  for (const [col, v] of [["actor", q.actor], ["target_type", q.target_type], ["target_id", q.target_id], ["action", q.action]] as const) if (v) { where.push(`${col} = ?`); args.push(v); }
  if (q.before) {
    const m = /^([^,]{1,40}),([\w-]{1,100})$/.exec(q.before);
    if (!m) throw new ApiError("invalid_cursor", "before must be the next_before of a previous page");
    where.push('("at" < ? OR ("at" = ? AND id < ?))');
    args.push(m[1], m[1], m[2]);
  }
  const { results } = await db.prepare(`SELECT id, actor, action, target_type, target_id, note, "at" FROM moderation_log${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY "at" DESC, id DESC LIMIT ?`).bind(...args, limit + 1).all<{ id: string; at: string }>();
  const page = results.slice(0, limit);
  const last = page[page.length - 1];
  return { log: page, next_before: results.length > limit && last ? `${last.at},${last.id}` : null };
}
