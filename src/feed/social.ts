import { apiHeaders } from "../auth/headers";

export type LikeResult = { liked: boolean; likes: number } | "signin" | "error";

/** Sets the viewer's like on a post. Lazy chunk: the feed loads this on the first tap, not at startup. */
export async function sendLike(postId: string, liked: boolean): Promise<LikeResult> {
  const res = await fetch(`/api/v1/posts/${encodeURIComponent(postId)}/like`, { method: liked ? "PUT" : "DELETE", headers: apiHeaders() }).catch(() => null);
  if (res?.status === 401) return "signin";
  const body = res?.ok ? ((await res.json().catch(() => null)) as { liked?: boolean; likes?: number } | null) : null;
  return body && typeof body.liked === "boolean" && typeof body.likes === "number" ? { liked: body.liked, likes: body.likes } : "error";
}
