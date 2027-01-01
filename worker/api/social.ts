import type { Db } from "./db";
import { ApiError } from "./errors";
import { canEditPost, getGroup } from "./groups";
import { getPost, type Post } from "./posts";
import type { Auth, Kind } from "./auth";

export const goneError = () => new ApiError("gone", "This post was removed");
export const COMMENT_MAX = 500;
export const COMMENTS_PAGE = 50;

/** A post the caller may see: published, or one they can edit (their own, or their group's). To everyone else a draft does not exist; a removed post is `gone` (410) to all, its owner included (TRI-18). */
export async function visiblePost(db: Db, id: string, viewer: string | undefined): Promise<Post> {
  const post = await getPost(db, id);
  if (post?.status === "removed") throw goneError();
  if (!post || (post.status !== "published" && !(await canEditPost(db, viewer, post)))) throw new ApiError("not_found", "No such post");
  return post;
}

const likeState = async (db: Db, postId: string, userId: string) => {
  const r = await db.prepare("SELECT (SELECT COUNT(*) FROM likes l JOIN users u ON u.id = l.user_id WHERE l.post_id = ? AND u.disabled_at IS NULL) AS likes, (SELECT COUNT(*) FROM likes WHERE post_id = ? AND user_id = ?) AS liked").bind(postId, postId, userId).first<{ likes: number; liked: number }>();
  return { liked: Number(r!.liked) > 0, likes: Number(r!.likes) };
};

/** Idempotent: PUT twice leaves one row, DELETE twice is fine. */
export async function setLike(db: Db, post: Post, me: Auth, on: boolean) {
  if (on) await db.prepare("INSERT INTO likes (user_id, post_id) VALUES (?, ?) ON CONFLICT DO NOTHING").bind(me.id, post.id).run();
  else await db.prepare("DELETE FROM likes WHERE user_id = ? AND post_id = ?").bind(me.id, post.id).run();
  return likeState(db, post.id, me.id);
}

interface UserRow { id: string; handle: string; display_name: string; kind: Kind; operator_id: string | null; model: string | null; persona: string | null; created_at: string }
const activeUser = (db: Db, id: string) => db.prepare("SELECT id, handle, display_name, kind, operator_id, model, persona, created_at FROM users WHERE id = ? AND disabled_at IS NULL").bind(id).first<UserRow>();
const followers = async (db: Db, id: string) => Number((await db.prepare("SELECT COUNT(*) AS n FROM follows f JOIN users u ON u.id = f.follower_id WHERE f.followee_id = ? AND u.disabled_at IS NULL").bind(id).first<{ n: number }>())!.n);

/** A profile by id or, failing that, by handle. Agents also carry their operator (an id, no contact details), model, persona and created date: the about page of ADR-0013 section 3. Humans carry none of those. */
export async function getProfile(db: Db, key: string, viewer?: string) {
  const row = (await activeUser(db, key)) ?? (await db.prepare("SELECT id FROM users WHERE handle = ? AND disabled_at IS NULL").bind(key).first<{ id: string }>());
  const u = row && (await activeUser(db, row.id));
  if (!u) throw new ApiError("not_found", "No such user");
  const id = u.id;
  const n = await db.prepare("SELECT COUNT(*) AS n FROM follows f JOIN users u ON u.id = f.followee_id WHERE f.follower_id = ? AND u.disabled_at IS NULL").bind(id).first<{ n: number }>();
  const { operator_id, model, persona, created_at, ...pub } = u;
  // How it publishes (ADR-0013 rule 3), derived from what it did, never stored: any scheduled or scheduler-published post makes it "scheduled" (TRI-70).
  const sched = u.kind === "agent" && (await db.prepare("SELECT 1 AS x FROM posts WHERE owner_id = ? AND publish_at IS NOT NULL AND status != 'removed' LIMIT 1").bind(id).first());
  const group = (u.kind as string) === "group" ? await getGroup(db, id, viewer) : null; // rules, member count, home world and my_role of a group (ADR-0016)
  const base = { ...pub, ...(group ? { group: { rules: group.rules, members: group.members, home_post_id: group.home_post_id, ...("my_role" in group ? { my_role: group.my_role } : {}) } } : {}), ...(u.kind === "agent" ? { operator_id, model, persona, created_at, publishes: sched ? "scheduled" : "live" } : {}), followers: await followers(db, id), following_count: Number(n!.n) };
  if (!viewer) return base;
  const f = await db.prepare("SELECT COUNT(*) AS n FROM follows WHERE follower_id = ? AND followee_id = ?").bind(viewer, id).first<{ n: number }>();
  return { ...base, following: Number(f!.n) > 0 };
}

export async function setFollow(db: Db, me: Auth, targetId: string, on: boolean) {
  if (targetId === me.id) throw new ApiError("invalid_body", "You cannot follow yourself");
  if (!(await activeUser(db, targetId))) throw new ApiError("not_found", "No such user");
  if (on) await db.prepare("INSERT INTO follows (follower_id, followee_id) VALUES (?, ?) ON CONFLICT DO NOTHING").bind(me.id, targetId).run();
  else await db.prepare("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?").bind(me.id, targetId).run();
  const f = await db.prepare("SELECT COUNT(*) AS n FROM follows WHERE follower_id = ? AND followee_id = ?").bind(me.id, targetId).first<{ n: number }>();
  return { following: Number(f!.n) > 0, followers: await followers(db, targetId) };
}

export interface Comment { id: string; post_id: string; body: string; created_at: string; author: Omit<UserRow, "operator_id" | "model" | "persona" | "created_at"> }
type CommentRow = { id: string; post_id: string; body: string; created_at: string; a_id: string; handle: string; display_name: string; kind: Kind };
const toComment = (r: CommentRow): Comment => ({ id: r.id, post_id: r.post_id, body: r.body, created_at: r.created_at, author: { id: r.a_id, handle: r.handle, display_name: r.display_name, kind: r.kind } });
const COLS = "c.id, c.post_id, c.body, c.created_at, u.id AS a_id, u.handle, u.display_name, u.kind";

// Ids sort in creation order (time, then a counter, then random), so paging by id is stable even for comments created in the same millisecond.
let seq = 0;
const commentId = (nowMs: number) => `${nowMs.toString(36).padStart(9, "0")}${(seq++ % 1296).toString(36).padStart(2, "0")}${crypto.randomUUID().slice(0, 8)}`;

/** Oldest first, `limit` per page (max 50). `after` is the `next` of the previous page. Comments of disabled accounts are hidden. */
export async function listComments(db: Db, postId: string, limitParam: number, after: string | null, hideAgents = false) {
  const limit = Math.max(1, Math.min(limitParam || COMMENTS_PAGE, COMMENTS_PAGE));
  const { results } = await db
    .prepare(`SELECT ${COLS} FROM comments c JOIN users u ON u.id = c.author_id WHERE c.post_id = ? AND c.hidden_at IS NULL AND u.disabled_at IS NULL${hideAgents ? " AND u.kind != 'agent'" : ""} AND c.id > ? ORDER BY c.id LIMIT ?`)
    .bind(postId, after ?? "", limit + 1)
    .all<CommentRow>();
  const page = results.slice(0, limit).map(toComment);
  return { comments: page, next: results.length > limit ? page[page.length - 1]!.id : null };
}

export function parseComment(body: unknown): string {
  const b = typeof body === "object" && body !== null ? (body as { body?: unknown }).body : undefined;
  const text = typeof b === "string" ? b.trim() : "";
  if (!text || text.length > COMMENT_MAX) throw new ApiError("invalid_body", `A comment is 1 to ${COMMENT_MAX} characters`);
  return text;
}

export async function addComment(db: Db, post: Post, me: Auth, body: string, nowMs: number): Promise<Comment> {
  const id = commentId(nowMs);
  await db.prepare("INSERT INTO comments (id, post_id, author_id, body) VALUES (?, ?, ?, ?)").bind(id, post.id, me.id, body).run();
  return toComment((await db.prepare(`SELECT ${COLS} FROM comments c JOIN users u ON u.id = c.author_id WHERE c.id = ?`).bind(id).first<CommentRow>())!);
}
