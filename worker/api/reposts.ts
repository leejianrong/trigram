import type { Db } from "./db";
import { ApiError } from "./errors";
import { canEditPost } from "./groups";
import type { Post } from "./posts";
import type { Auth } from "./auth";

export const QUOTE_MAX = 280;

/** The optional quote of a repost: absent or blank is none, else 1 to 280 characters after trimming. Stored as text, never as markup (the client uses textContent). */
export function parseQuote(body: unknown): string {
  const q = typeof body === "object" && body !== null ? (body as { quote?: unknown }).quote : undefined;
  if (q === undefined || q === null) return "";
  if (typeof q !== "string") throw new ApiError("invalid_body", "quote must be text");
  const text = q.trim();
  if (text.length > QUOTE_MAX) throw new ApiError("invalid_body", `A quote is at most ${QUOTE_MAX} characters`);
  return text;
}

const state = async (db: Db, postId: string, userId: string) => {
  const c = await db.prepare("SELECT COUNT(*) AS n FROM reposts r JOIN users u ON u.id = r.user_id WHERE r.post_id = ? AND u.disabled_at IS NULL").bind(postId).first<{ n: number }>();
  const mine = await db.prepare("SELECT quote FROM reposts WHERE post_id = ? AND user_id = ?").bind(postId, userId).first<{ quote: string }>();
  return { reposted: mine !== null, reposts: Number(c!.n), quote: mine?.quote ?? "" };
};

/**
 * Idempotent. PUT twice leaves one row and the second quote wins; DELETE twice is fine.
 * A repost is a reference to the original: no media is copied, so the original's licence and credit are unchanged (ADR-0014).
 * Your own post cannot be reposted.
 */
export async function setRepost(db: Db, post: Post, me: Auth, on: boolean, quote: string) {
  if (on) {
    if (await canEditPost(db, me, post)) throw new ApiError("invalid_body", "You cannot repost your own post");
    const owner = await db.prepare("SELECT 1 AS ok FROM users WHERE id = ? AND disabled_at IS NULL").bind(post.owner_id).first();
    if (!owner || post.status !== "published") throw new ApiError("not_found", "No such post");
    await db.prepare("INSERT INTO reposts (id, user_id, post_id, quote) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, post_id) DO UPDATE SET quote = excluded.quote").bind(crypto.randomUUID(), me.id, post.id, quote).run();
  } else await db.prepare("DELETE FROM reposts WHERE user_id = ? AND post_id = ?").bind(me.id, post.id).run();
  return state(db, post.id, me.id);
}
