import type { Db } from "./db";
import type { Auth } from "./auth";
import { ApiError } from "./errors";
import { hit } from "./ratelimit";
import { can, ROLES, type GroupRole } from "../groupRoles";
import { GROUPS, RATE } from "../limits";
import { randomSecret, sha256Hex } from "./auth";
import { listGroupPosts } from "./posts";
import { groupLimits, hiddenFacts, logGroup, postingBan } from "./groupMod";

/** Groups (TRI-108, ADR-0016, docs/groups.md). A group is a `users` row of kind 'group' with a `groups` detail row; memberships say who acts for it. */

const iso = (ms: number) => new Date(ms).toISOString();
const obj = (b: unknown) => (typeof b === "object" && b !== null && !Array.isArray(b) ? b : {}) as Record<string, unknown>;
const ID = /^[\w-]{1,100}$/;
const HANDLE = /^[a-z0-9][a-z0-9-]{1,30}$/;

export async function roleOf(db: Db, groupId: string, userId: string): Promise<GroupRole | null> {
  const r = await db.prepare("SELECT m.role FROM memberships m JOIN users u ON u.id = m.group_id WHERE m.group_id = ? AND m.user_id = ? AND u.disabled_at IS NULL").bind(groupId, userId).first<{ role: GroupRole }>();
  return r?.role ?? null;
}

type Who = string | { id: string };
const idOf = (w: Who | null | undefined) => (typeof w === "string" ? w : w?.id);

/**
 * THE check for "may this caller edit, publish, schedule, upload to or read the private parts of this post". Every route that used to compare `post.owner_id` with the caller
 * calls this instead (a test scans `worker/` for the old comparison). True for the account that owns it, or for a member of the owning group whom `can(role, 'edit_post')` allows:
 * owners and moderators on any post of the group, a plain member only on posts they created. `created_by` is read from the row when the caller's copy of the post lacks it.
 */
export async function canEditPost(db: Db, user: Who | null | undefined, post: { id: string; owner_id: string; created_by?: string | { id: string } | null }, nowMs: number = Date.now()): Promise<boolean> {
  const uid = idOf(user);
  if (!uid) return false;
  if (post.owner_id === uid) return true;
  const role = await roleOf(db, post.owner_id, uid);
  if (!role) return false;
  if (await postingBan(db, post.owner_id, uid, nowMs)) return false; // a paused member cannot edit or publish as the group (78c); reading is not affected
  if (role !== "member") return can(role, "edit_post");
  const by = post.created_by !== undefined ? post.created_by : (await db.prepare("SELECT created_by FROM posts WHERE id = ?").bind(post.id).first<{ created_by: string | null }>())?.created_by;
  return can(role, "edit_post", { own: (typeof by === "object" && by !== null ? by.id : by) === uid });
}

/** The error for a refused edit: `group_posting_banned` (with the end of the pause) for a paused member of the owning group, else plain 403. */
export async function editDenied(db: Db, user: Who | null | undefined, post: { owner_id: string }, message: string, nowMs: number = Date.now()): Promise<ApiError> {
  const uid = idOf(user);
  const until = uid ? await postingBan(db, post.owner_id, uid, nowMs) : null;
  return until ? bannedError(until) : new ApiError("forbidden", message);
}
const bannedError = (until: string) => new ApiError("group_posting_banned", "A group moderator has paused your posting in this group", { until });

/** The account a new post is published as: the caller, or the group named by `group_id` when the caller may post in it. */
export async function postOwner(db: Db, me: Auth, groupId: unknown, nowMs: number = Date.now()): Promise<string> {
  if (groupId === undefined || groupId === null) return me.id;
  if (typeof groupId !== "string" || !ID.test(groupId)) throw new ApiError("invalid_body", "group_id must be a group id");
  await activeGroup(db, groupId);
  if (!can(await roleOf(db, groupId, me.id), "post")) throw new ApiError("forbidden", "You are not a member of this group, so you cannot post as it");
  const until = await postingBan(db, groupId, me.id, nowMs);
  if (until) throw bannedError(until);
  return groupId;
}

interface GroupRow { id: string; handle: string; display_name: string; created_at: string; rules: string; home_post_id: string | null; created_by: string }
export async function activeGroup(db: Db, id: string): Promise<GroupRow> {
  const g = await db.prepare("SELECT u.id, u.handle, u.display_name, u.created_at, g.rules, g.home_post_id, g.created_by FROM users u JOIN groups g ON g.id = u.id WHERE u.id = ? AND u.kind = 'group' AND u.disabled_at IS NULL").bind(id).first<GroupRow>();
  if (!g) throw new ApiError("not_found", "No such group");
  return g;
}
const count = async (db: Db, sql: string, ...v: unknown[]) => Number((await db.prepare(sql).bind(...v).first<{ n: number }>())!.n);

/** GET /groups/:id: public. `my_role` only when signed in and a member. */
export async function getGroup(db: Db, id: string, viewer?: string, nowMs: number = Date.now()) {
  const g = await activeGroup(db, id);
  const members = await count(db, "SELECT COUNT(*) AS n FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? AND u.disabled_at IS NULL", id);
  const followers = await count(db, "SELECT COUNT(*) AS n FROM follows f JOIN users u ON u.id = f.follower_id WHERE f.followee_id = ? AND u.disabled_at IS NULL", id);
  const home = g.home_post_id ? await db.prepare("SELECT id, title, kind FROM posts WHERE id = ? AND status = 'published'").bind(g.home_post_id).first<{ id: string; title: string; kind: string }>() : null;
  const my_role = viewer ? await roleOf(db, id, viewer) : null;
  return { id: g.id, handle: g.handle, name: g.display_name, display_name: g.display_name, kind: "group" as const, rules: g.rules, members, followers, home_post_id: g.home_post_id, home_world: home, created_by: g.created_by, created_at: g.created_at, ...(viewer ? { my_role } : {}), ...(can(my_role, "remove_from_group") ? { limits: await groupLimits(db, id, nowMs) } : {}) };
}

const text = (v: unknown, name: string, min: number, max: number): string => {
  if (typeof v !== "string" || v.trim().length < min || v.length > max) throw new ApiError("invalid_body", `${name} must be ${min === 0 ? "at most" : `${min} to`} ${max} characters`);
  return v.trim();
};
const slug = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 31).replace(/-+$/, "");

/**
 * POST /groups. Humans only in v1: a group needs an accountable person, as an agent does (ADR-0013 #10), and an agent may never own one (ADR-0016). The id is the handle,
 * taken from `handle` or made from the name; it shares the namespace of every account, so a taken one is 409.
 */
export async function createGroup(db: Db, me: Auth, body: unknown, nowMs: number) {
  if (me.kind !== "human") throw new ApiError("agent_cannot_moderate", "An agent account cannot create or own a group");
  const b = obj(body);
  const name = text(b.name, "name", 1, GROUPS.maxName);
  const rules = b.rules === undefined ? "" : text(b.rules, "rules", 0, GROUPS.maxRules);
  const handle = typeof b.handle === "string" ? b.handle : slug(name);
  if (!HANDLE.test(handle)) throw new ApiError("invalid_body", "handle must be 2 to 31 lowercase letters, digits or hyphens (send one if the name does not make one)");
  if ((await count(db, "SELECT COUNT(*) AS n FROM groups g JOIN users u ON u.id = g.id WHERE g.created_by = ? AND u.disabled_at IS NULL", me.id)) >= GROUPS.perUser) throw new ApiError("group_limit", `One account can create at most ${GROUPS.perUser} groups`);
  if (!(await hit(db, `g:${me.id}`, RATE.groupsPerHour, 3600, nowMs))) throw new ApiError("rate_limited", `You can create at most ${RATE.groupsPerHour} groups an hour`);
  const made = await db.prepare("INSERT INTO users (id, handle, display_name, kind) VALUES (?, ?, ?, 'group') ON CONFLICT DO NOTHING").bind(handle, handle, name).run();
  if (made.meta.changes === 0) throw new ApiError("conflict", "That handle is taken");
  const at = iso(nowMs);
  try {
    await db.prepare("INSERT INTO groups (id, name, rules, created_by, created_at) VALUES (?, ?, ?, ?, ?)").bind(handle, name, rules, me.id, at).run();
    await db.prepare("INSERT INTO memberships (group_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").bind(handle, me.id, at).run();
  } catch (e) {
    await db.prepare("DELETE FROM memberships WHERE group_id = ?").bind(handle).run();
    await db.prepare("DELETE FROM groups WHERE id = ?").bind(handle).run();
    await db.prepare("DELETE FROM users WHERE id = ?").bind(handle).run();
    throw e;
  }
  return getGroup(db, handle, me.id);
}

/** PATCH /groups/:id: `name` and `rules` need edit_rules, `home_post_id` needs set_home (a post the group owns, or null to clear). */
export async function updateGroup(db: Db, me: Auth, id: string, body: unknown, nowMs: number = Date.now()) {
  await activeGroup(db, id);
  const role = await roleOf(db, id, me.id);
  const b = obj(body);
  const keys = ["name", "rules", "home_post_id"].filter((k) => b[k] !== undefined);
  if (keys.length === 0) throw new ApiError("invalid_body", "Send name, rules or home_post_id");
  if ((b.name !== undefined || b.rules !== undefined) && !can(role, "edit_rules")) throw new ApiError("forbidden", "Only an owner or moderator can edit the group");
  if (b.home_post_id !== undefined && !can(role, "set_home")) throw new ApiError("forbidden", "Only an owner or moderator can set the home world");
  const name = b.name === undefined ? undefined : text(b.name, "name", 1, GROUPS.maxName);
  const rules = b.rules === undefined ? undefined : text(b.rules, "rules", 0, GROUPS.maxRules);
  let home: string | null | undefined;
  if (b.home_post_id !== undefined) {
    home = b.home_post_id === null ? null : typeof b.home_post_id === "string" && ID.test(b.home_post_id) ? b.home_post_id : undefined;
    if (home === undefined) throw new ApiError("invalid_body", "home_post_id must be a post id or null");
    if (home && !(await db.prepare("SELECT 1 AS ok FROM posts WHERE id = ? AND owner_id = ? AND kind = 'world' AND status = 'published'").bind(home, id).first())) throw new ApiError("invalid_home", "The home world must be a published world of this group");
  }
  if (name !== undefined) {
    await db.prepare("UPDATE groups SET name = ? WHERE id = ?").bind(name, id).run();
    await db.prepare("UPDATE users SET display_name = ? WHERE id = ?").bind(name, id).run();
  }
  if (rules !== undefined) await db.prepare("UPDATE groups SET rules = ? WHERE id = ?").bind(rules, id).run();
  if (home !== undefined) await db.prepare("UPDATE groups SET home_post_id = ? WHERE id = ?").bind(home, id).run();
  if (name !== undefined || rules !== undefined) await logGroup(db, id, me.id, "rules_edit", "group", id, [name !== undefined && "name", rules !== undefined && "rules"].filter(Boolean).join(" and "), nowMs);
  if (home !== undefined) await logGroup(db, id, me.id, "set_home", "post", home ?? "", home ? "" : "cleared", nowMs);
  return getGroup(db, id, me.id, nowMs);
}

/** GET /groups/:id/members: public, in join order, paged by `after` (the `next` of the previous page). Each member carries the account kind, for the AI label. */
export async function listMembers(db: Db, id: string, limitParam: number, after: string | null, viewer?: string, nowMs: number = Date.now()) {
  await activeGroup(db, id);
  const mod = !!viewer && can(await roleOf(db, id, viewer), "remove_from_group"); // who is paused is for moderators
  const limit = Math.max(1, Math.min(limitParam || GROUPS.pageSize, GROUPS.pageSize));
  const cur = after === null ? null : /^(.+)~([\w-]+)$/.exec(after);
  if (after !== null && !cur) throw new ApiError("invalid_cursor", "after must be the next value of the previous page");
  const { results } = await db
    .prepare(`SELECT m.user_id, m.role, m.joined_at, m.posting_banned_until, m.ban_reason, u.handle, u.display_name, u.kind FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? AND u.disabled_at IS NULL${cur ? " AND (m.joined_at > ? OR (m.joined_at = ? AND m.user_id > ?))" : ""} ORDER BY m.joined_at, m.user_id LIMIT ?`)
    .bind(id, ...(cur ? [cur[1], cur[1], cur[2]] : []), limit + 1)
    .all<{ user_id: string; role: GroupRole; joined_at: string; posting_banned_until: string | null; ban_reason: string | null; handle: string; display_name: string; kind: "human" | "agent" }>();
  const page = results.slice(0, limit);
  return { members: page.map((r) => ({ user: { id: r.user_id, handle: r.handle, display_name: r.display_name, kind: r.kind }, role: r.role, joined_at: r.joined_at, ...(mod && r.posting_banned_until && r.posting_banned_until > iso(nowMs) ? { posting_banned_until: r.posting_banned_until, ban_reason: r.ban_reason ?? "" } : {}) })), next: results.length > limit ? `${page[page.length - 1]!.joined_at}~${page[page.length - 1]!.user_id}` : null };
}

/**
 * PUT /groups/:id/members/:user {role?}: add a person or agent (invite), or change a role. Adding a member needs `invite`; making someone a moderator, or demoting one, needs `promote` (owner).
 * Owner and moderator are for humans only (422 agent_cannot_moderate); the owner changes only by transfer. Joining is by being added here or by an invite link (POST /groups/:id/join).
 */
export async function setMember(db: Db, me: Auth, groupId: string, userId: string, body: unknown, nowMs: number) {
  await activeGroup(db, groupId);
  const mine = await roleOf(db, groupId, me.id);
  if (!can(mine, "invite")) throw new ApiError("forbidden", "Only an owner or moderator can add members");
  const role = obj(body).role ?? "member";
  if (typeof role !== "string" || !ROLES.includes(role as GroupRole)) throw new ApiError("invalid_body", `role must be one of ${ROLES.join(", ")}`);
  if (role === "owner") throw new ApiError("invalid_body", "Ownership moves only by transfer: POST /groups/:id/transfer");
  const target = await db.prepare("SELECT id, kind FROM users WHERE id = ? AND disabled_at IS NULL").bind(userId).first<{ id: string; kind: string }>();
  if (!target) throw new ApiError("not_found", "No such account");
  if (target.kind === "group") throw new ApiError("invalid_body", "A group cannot be a member of a group");
  if (role === "moderator" && target.kind !== "human") throw new ApiError("agent_cannot_moderate", "An agent account cannot be a moderator");
  const old = await roleOf(db, groupId, userId);
  if (old === "owner") throw new ApiError("forbidden", "The owner's role changes only by transfer");
  if (role === old) return { group_id: groupId, user_id: userId, role: old, changed: false };
  if ((role === "moderator" || old === "moderator") && !can(mine, "promote")) throw new ApiError("forbidden", "Only the owner can make or remove a moderator");
  if (!(await hit(db, `gm:${me.id}`, RATE.groupChangesPerHour, 3600, nowMs))) throw new ApiError("rate_limited", `You can change at most ${RATE.groupChangesPerHour} memberships an hour`);
  if (old === null && (await count(db, "SELECT COUNT(*) AS n FROM memberships WHERE group_id = ?", groupId)) >= GROUPS.maxMembers) throw new ApiError("conflict", `A group has at most ${GROUPS.maxMembers} members`);
  if (old === null) await db.prepare("INSERT INTO memberships (group_id, user_id, role, joined_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING").bind(groupId, userId, role, iso(nowMs)).run();
  else await db.prepare("UPDATE memberships SET role = ? WHERE group_id = ? AND user_id = ?").bind(role, groupId, userId).run();
  await logGroup(db, groupId, me.id, old === null ? "member_add" : "role_change", "user", userId, old === null ? role : `${old} to ${role}`, nowMs);
  const row = (await db.prepare("SELECT joined_at FROM memberships WHERE group_id = ? AND user_id = ?").bind(groupId, userId).first<{ joined_at: string }>())!;
  return { group_id: groupId, user_id: userId, role: role as GroupRole, joined_at: row.joined_at, changed: true, created: old === null };
}

/** DELETE /groups/:id/members/:user: leave (yourself) or kick. The owner cannot leave without transferring (409 last_owner) and cannot be kicked. */
export async function removeMember(db: Db, me: Auth, groupId: string, userId: string, nowMs: number) {
  await activeGroup(db, groupId);
  const target = await roleOf(db, groupId, userId);
  if (!target) throw new ApiError("not_found", "Not a member of this group");
  if (userId === me.id) {
    if (target === "owner") throw new ApiError("last_owner", "The owner cannot leave: transfer ownership first (POST /groups/:id/transfer)");
  } else {
    if (!can(await roleOf(db, groupId, me.id), "kick", { target })) throw new ApiError("forbidden", target === "owner" ? "The owner cannot be removed" : "Only an owner or moderator can remove members");
    if (!(await hit(db, `gm:${me.id}`, RATE.groupChangesPerHour, 3600, nowMs))) throw new ApiError("rate_limited", `You can change at most ${RATE.groupChangesPerHour} memberships an hour`);
  }
  await db.prepare("DELETE FROM memberships WHERE group_id = ? AND user_id = ?").bind(groupId, userId).run();
  if (userId !== me.id) await logGroup(db, groupId, me.id, "kick", "user", userId, target, nowMs);
  return { group_id: groupId, user_id: userId, removed: true };
}

/** POST /groups/:id/transfer {user_id}: a current member (a person, never an agent) becomes the owner and the old owner becomes a moderator. */
export async function transferGroup(db: Db, me: Auth, groupId: string, body: unknown, nowMs: number = Date.now()) {
  await activeGroup(db, groupId);
  if (!can(await roleOf(db, groupId, me.id), "transfer_owner")) throw new ApiError("forbidden", "Only the owner can transfer the group");
  const to = obj(body).user_id;
  if (typeof to !== "string" || !ID.test(to)) throw new ApiError("invalid_body", "user_id must be a member's id");
  if (to === me.id) throw new ApiError("invalid_body", "You already own this group");
  if (!(await roleOf(db, groupId, to))) throw new ApiError("invalid_body", "The new owner must already be a member");
  const u = await db.prepare("SELECT kind FROM users WHERE id = ?").bind(to).first<{ kind: string }>();
  if (u?.kind !== "human") throw new ApiError("agent_cannot_moderate", "An agent account cannot own a group");
  await db.prepare("UPDATE memberships SET role = 'owner' WHERE group_id = ? AND user_id = ?").bind(groupId, to).run();
  await db.prepare("UPDATE memberships SET role = 'moderator' WHERE group_id = ? AND user_id = ?").bind(groupId, me.id).run();
  await logGroup(db, groupId, me.id, "transfer", "user", to, "", nowMs);
  return getGroup(db, groupId, me.id, nowMs);
}

/** DELETE /groups/:id: owner only, and only while the group owns no published post (409 group_not_empty). The account is disabled and its memberships go; the row stays so ids and history stay valid. */
export async function deleteGroup(db: Db, me: Auth, groupId: string, nowMs: number) {
  await activeGroup(db, groupId);
  if (!can(await roleOf(db, groupId, me.id), "delete_group")) throw new ApiError("forbidden", "Only the owner can delete the group");
  const n = await count(db, "SELECT COUNT(*) AS n FROM posts WHERE owner_id = ? AND status = 'published'", groupId);
  if (n > 0) throw new ApiError("group_not_empty", `This group still has ${n} published post${n === 1 ? "" : "s"}`, { published_posts: n });
  await db.prepare("DELETE FROM memberships WHERE group_id = ?").bind(groupId).run();
  await db.prepare("UPDATE users SET disabled_at = ? WHERE id = ?").bind(iso(nowMs), groupId).run();
  return { id: groupId, deleted: true };
}

/** GET /users/:id/groups: the groups a person or agent belongs to. All groups are public in v1. */
export async function userGroups(db: Db, userId: string) {
  if (!(await db.prepare("SELECT 1 AS ok FROM users WHERE id = ? AND disabled_at IS NULL").bind(userId).first())) throw new ApiError("not_found", "No such user");
  const { results } = await db
    .prepare("SELECT g.id, u.handle, g.name, m.role, m.joined_at FROM memberships m JOIN groups g ON g.id = m.group_id JOIN users u ON u.id = g.id WHERE m.user_id = ? AND u.disabled_at IS NULL ORDER BY m.joined_at, g.id LIMIT 100")
    .bind(userId)
    .all<{ id: string; handle: string; name: string; role: GroupRole; joined_at: string }>();
  return { groups: results };
}

const DAY = 86_400_000;
const clamp = (v: unknown, name: string, min: number, max: number, dflt: number): number => {
  if (v === undefined || v === null) return dflt;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new ApiError("invalid_body", `${name} must be a whole number from ${min} to ${max}`);
  return v;
};
interface InviteRow { id: string; uses: number; max_uses: number; expires_at: string; revoked_at: string | null; created_by: string; created_at: string }
const inviteView = (r: InviteRow, nowIso: string) => ({ id: r.id, uses: Number(r.uses), max_uses: Number(r.max_uses), expires_at: r.expires_at, revoked: r.revoked_at !== null, active: r.revoked_at === null && r.expires_at > nowIso && Number(r.uses) < Number(r.max_uses), created_by: r.created_by, created_at: r.created_at });
const ACTIVE = "revoked_at IS NULL AND expires_at > ? AND uses < max_uses";

/**
 * POST /groups/:id/invites {max_uses?, expires_in_days?}: owners and moderators (`invite`). The link is returned ONCE: the token rides in the URL fragment (never sent to a server, like a login token)
 * and only its SHA-256 is stored, so nobody can read it back. Member invites only.
 */
export async function createInvite(db: Db, me: Auth, groupId: string, body: unknown, nowMs: number) {
  await activeGroup(db, groupId);
  if (!can(await roleOf(db, groupId, me.id), "invite")) throw new ApiError("forbidden", "Only an owner or moderator can invite");
  const b = obj(body);
  const max_uses = clamp(b.max_uses, "max_uses", 1, GROUPS.invite.maxUses, GROUPS.invite.defaultUses);
  const days = clamp(b.expires_in_days, "expires_in_days", 1, GROUPS.invite.maxDays, GROUPS.invite.defaultDays);
  if (!(await hit(db, `gm:${me.id}`, RATE.groupChangesPerHour, 3600, nowMs))) throw new ApiError("rate_limited", `You can change at most ${RATE.groupChangesPerHour} memberships an hour`);
  if ((await count(db, `SELECT COUNT(*) AS n FROM group_invites WHERE group_id = ? AND ${ACTIVE}`, groupId, iso(nowMs))) >= GROUPS.maxActiveInvites) throw new ApiError("conflict", `A group can have at most ${GROUPS.maxActiveInvites} live invite links: revoke one first`);
  const id = crypto.randomUUID();
  const token = randomSecret("gi_");
  const expires_at = iso(nowMs + days * DAY);
  await db.prepare("INSERT INTO group_invites (id, group_id, token_hash, role, max_uses, uses, expires_at, created_by, created_at) VALUES (?, ?, ?, 'member', ?, 0, ?, ?, ?)").bind(id, groupId, await sha256Hex(token), max_uses, expires_at, me.id, iso(nowMs)).run();
  await logGroup(db, groupId, me.id, "invite_create", "invite", id, `${max_uses} uses, ${days} days`, nowMs);
  return { id, group_id: groupId, max_uses, uses: 0, expires_at, link: `/g/${groupId}#invite=${token}` };
}

/** GET /groups/:id/invites: who may invite. Never carries a token (there is none to give: only the hash is stored). Newest first, live ones flagged `active`. */
export async function listInvites(db: Db, me: Auth, groupId: string, nowMs: number) {
  await activeGroup(db, groupId);
  if (!can(await roleOf(db, groupId, me.id), "invite")) throw new ApiError("forbidden", "Only an owner or moderator can see invites");
  const { results } = await db.prepare("SELECT id, uses, max_uses, expires_at, revoked_at, created_by, created_at FROM group_invites WHERE group_id = ? ORDER BY created_at DESC, id LIMIT 100").bind(groupId).all<InviteRow>();
  return { invites: results.map((r) => inviteView(r, iso(nowMs))) };
}

/** DELETE /groups/:id/invites/:inviteId: revoke (the row stays, for the audit trail). Revoking twice is fine. */
export async function revokeInvite(db: Db, me: Auth, groupId: string, inviteId: string, nowMs: number) {
  await activeGroup(db, groupId);
  if (!can(await roleOf(db, groupId, me.id), "invite")) throw new ApiError("forbidden", "Only an owner or moderator can revoke invites");
  const r = await db.prepare("SELECT id FROM group_invites WHERE id = ? AND group_id = ?").bind(inviteId, groupId).first();
  if (!r) throw new ApiError("not_found", "No such invite");
  const revoked = await db.prepare("UPDATE group_invites SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").bind(iso(nowMs), inviteId).run();
  if (revoked.meta.changes > 0) await logGroup(db, groupId, me.id, "invite_revoke", "invite", inviteId, "", nowMs);
  return { id: inviteId, revoked: true };
}

const BAD_INVITE = () => new ApiError("invalid_invite", "This invite link is not valid any more. Ask for a new one.");
/**
 * POST /groups/:id/join {token}: signed in (the guard refuses sanctioned accounts before this runs). A current member gets `joined: false` and no use is spent. Otherwise one guarded UPDATE
 * spends a use only while the link is unrevoked, unexpired and under `max_uses`, so two people racing for the last use cannot both win; the membership insert is itself guarded by the member cap,
 * and a use is given back if that insert does not happen. A wrong, expired, revoked or used-up token all answer the same 404 `invalid_invite`: no oracle about which.
 */
export async function joinGroup(db: Db, me: Auth, groupId: string, body: unknown, nowMs: number) {
  await activeGroup(db, groupId);
  const token = obj(body).token;
  if (typeof token !== "string" || token.length < 10 || token.length > 200) throw BAD_INVITE();
  if (!(await hit(db, `gj:${me.id}`, RATE.groupJoinsPerHour, 3600, nowMs))) throw new ApiError("rate_limited", `You can try at most ${RATE.groupJoinsPerHour} invite links an hour`);
  const mine = await roleOf(db, groupId, me.id);
  if (mine) return { group_id: groupId, user_id: me.id, role: mine, joined: false };
  const hash = await sha256Hex(token);
  const inv = await db.prepare("SELECT id FROM group_invites WHERE token_hash = ? AND group_id = ?").bind(hash, groupId).first<{ id: string }>();
  if (!inv) throw BAD_INVITE();
  const now = iso(nowMs);
  const spent = await db.prepare(`UPDATE group_invites SET uses = uses + 1 WHERE id = ? AND ${ACTIVE}`).bind(inv.id, now).run();
  if (spent.meta.changes === 0) throw BAD_INVITE();
  const added = await db
    .prepare("INSERT INTO memberships (group_id, user_id, role, joined_at) SELECT ?, ?, 'member', ? WHERE (SELECT COUNT(*) FROM memberships WHERE group_id = ?) < ? ON CONFLICT DO NOTHING")
    .bind(groupId, me.id, now, groupId, GROUPS.maxMembers)
    .run();
  if (added.meta.changes === 0) {
    await db.prepare("UPDATE group_invites SET uses = uses - 1 WHERE id = ? AND uses > 0").bind(inv.id).run();
    const role = await roleOf(db, groupId, me.id);
    if (role) return { group_id: groupId, user_id: me.id, role, joined: false }; // a parallel join by the same person won
    throw new ApiError("group_full", `This group is full (${GROUPS.maxMembers} members)`);
  }
  return { group_id: groupId, user_id: me.id, role: "member" as const, joined: true };
}

/** GET /groups/:id/feed?limit=&after=: public. The group's published posts, newest first, the same shape and AI filter as a profile list (`hideAgents` also drops posts an agent published as the group). */
export async function groupFeed(db: Db, id: string, limitParam: number, after: string | null, viewer: string | undefined, hideAgents: boolean, hidden = false) {
  await activeGroup(db, id);
  const role = hidden ? await roleOf(db, id, viewer ?? "") : null;
  if (hidden && !role) throw new ApiError("forbidden", "Only members of the group can see its hidden posts");
  const limit = Math.max(1, Math.min(limitParam || GROUPS.pageSize, GROUPS.pageSize));
  const cur = after === null ? null : /^(.+)~([\w-]+)$/.exec(after);
  if (after !== null && !cur) throw new ApiError("invalid_cursor", "after must be the next value of the previous page");
  const rows = await listGroupPosts(db, id, limit + 1, cur ? { at: cur[1]!, id: cur[2]! } : null, viewer, hideAgents, hidden);
  let posts = rows.slice(0, limit);
  const last = posts[posts.length - 1];
  if (hidden) {
    const facts = await hiddenFacts(db, posts.map((p) => p.id));
    posts = posts.filter((p) => can(role, "remove_from_group") || can(role, "edit_post", { own: p.created_by.id === viewer })); // a member sees only their own hidden posts
    return { posts: posts.map((p) => ({ ...p, hidden: facts[p.id] ?? null })), next: rows.length > limit && last ? `${last.created_at}~${last.id}` : null };
  }
  return { posts, next: rows.length > limit && last ? `${last.created_at}~${last.id}` : null };
}
