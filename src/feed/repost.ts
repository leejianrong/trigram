import "../styles/comments.css";
import "../styles/report.css";
import { apiHeaders } from "../auth/headers";
import type { FeedItem } from "./manifest";

export const QUOTE_MAX = 280;
let open: HTMLElement | null = null;

type Result = { reposted: boolean; reposts: number } | "signin" | "error";

/** PUT (with the quote) or DELETE the viewer's repost. A repost is a reference: the original keeps its licence and credit. */
export async function sendRepost(postId: string, on: boolean, quote = ""): Promise<Result> {
  const res = await fetch(`/api/v1/posts/${encodeURIComponent(postId)}/repost`, { method: on ? "PUT" : "DELETE", credentials: "include", headers: { "content-type": "application/json", ...apiHeaders() }, ...(on ? { body: JSON.stringify({ quote }) } : {}) }).catch(() => null);
  if (res?.status === 401) return "signin";
  const b = res?.ok ? ((await res.json().catch(() => null)) as { reposted?: boolean; reposts?: number } | null) : null;
  return b && typeof b.reposted === "boolean" && typeof b.reposts === "number" ? { reposted: b.reposted, reposts: b.reposts } : "error";
}

const apply = (post: FeedItem, r: { reposted: boolean; reposts: number }) => { if (post.api) { post.api.reposted = r.reposted; post.api.reposts = r.reposts; } };

/** Undo needs no sheet. */
export async function undoRepost(post: FeedItem, toast: (m: string) => void): Promise<void> {
  const r = await sendRepost(post.id, false);
  if (typeof r === "string") return toast(r === "signin" ? "Sign in to repost" : "Could not undo your repost");
  apply(post, r);
  toast("Repost removed");
}

/** Small sheet with an optional quote (280 characters), then Repost. Lazy chunk, opened from the More menu. */
export function openRepost(post: FeedItem, toast: (m: string) => void): void {
  open?.remove();
  const root = document.createElement("div");
  root.className = "sheet-backdrop";
  root.innerHTML = `<section class="sheet repost" role="dialog" aria-modal="true" aria-label="Repost"><header><h2>Repost</h2><button type="button" class="btn ghost close" aria-label="Close repost">&times;</button></header><form><label class="sr" for="rp-quote">Quote</label><textarea id="rp-quote" name="quote" maxlength="${QUOTE_MAX}" rows="2" placeholder="Add a quote (optional)"></textarea><button class="btn" type="submit">Repost</button></form><p class="status" role="status"></p></section>`;
  const trigger = document.activeElement as HTMLElement | null;
  const close = () => { root.remove(); open = null; document.removeEventListener("keydown", onKey); trigger?.focus?.(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  root.addEventListener("click", (e) => { if (e.target === root || (e.target as Element).closest(".close")) close(); });
  document.body.append(root);
  open = root;
  const f = root.querySelector("form") as HTMLFormElement;
  const status = root.querySelector(".status") as HTMLElement;
  (f.quote as HTMLTextAreaElement).focus();
  f.addEventListener("submit", (e) => {
    e.preventDefault();
    const btn = f.querySelector("button") as HTMLButtonElement;
    btn.disabled = true;
    void sendRepost(post.id, true, (f.quote as HTMLTextAreaElement).value.trim()).then((r) => {
      if (typeof r !== "string") { apply(post, r); close(); toast("Reposted"); return; }
      btn.disabled = false;
      status.textContent = r === "signin" ? "Sign in to repost." : "Could not repost. Try again.";
      if (r === "signin") toast("Sign in to repost");
    });
  });
}
