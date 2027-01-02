import "../styles/comments.css";
import { apiHeaders } from "../auth/headers";
import { sanctionMessage, showSanction } from "../auth/sanction";
import { withAi } from "../ui/aiPref";
import { aiBadge } from "../ui/badge";

interface Comment { id: string; body: string; created_at: string; author: { id: string; handle: string; display_name: string; kind: string } }
interface Page { comments: Comment[]; next: string | null }
const MAX = 500;
const api = (path: string, init: RequestInit = {}) => fetch(`/api/v1${path}`, { ...init, headers: { "content-type": "application/json", ...apiHeaders() } }).catch(() => null);

let open: HTMLElement | null = null;

/** Bottom sheet with a post's comments and, for signed-in viewers, a composer. One at a time. Comment text only ever goes in through textContent. */
export function openComments(post: { id: string; title: string }, onPosted?: () => void): void {
  open?.remove();
  const root = document.createElement("div");
  root.className = "sheet-backdrop";
  root.innerHTML = `<section class="sheet" role="dialog" aria-modal="true" aria-label="Comments"><header><h2>Comments</h2><button type="button" class="btn ghost close" aria-label="Close comments">&times;</button></header><ul class="comment-list" aria-live="polite"></ul><p class="status" role="status"></p><button type="button" class="btn secondary more" hidden>Show more</button><div class="compose-area"></div></section>`;
  const q = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
  const list = q<HTMLUListElement>(".comment-list"), status = q(".status"), more = q<HTMLButtonElement>(".more"), area = q(".compose-area");
  const trigger = document.activeElement as HTMLElement | null;
  const close = () => { root.remove(); open = null; document.removeEventListener("keydown", onKey); trigger?.focus?.(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  root.addEventListener("click", (e) => { if (e.target === root || (e.target as Element).closest(".close")) close(); });
  document.body.append(root);
  open = root;
  q(".close").focus();

  const add = (c: Comment) => {
    const li = document.createElement("li");
    li.innerHTML = `<p class="who"><b></b> ${aiBadge(c.author.kind, c.author.id)} <span class="handle"></span> <button type="button" class="btn ghost report-comment" aria-label="Report comment">Report</button></p><p class="body"></p>`;
    li.querySelector(".report-comment")!.addEventListener("click", () => void import("./report").then((m) => m.openReport({ id: c.id, type: "comment" }, (msg) => window.dispatchEvent(new CustomEvent("trigram:toast", { detail: msg })))));
    (li.querySelector("b") as HTMLElement).textContent = c.author.display_name;
    (li.querySelector(".handle") as HTMLElement).textContent = `@${c.author.handle}`;
    (li.querySelector(".body") as HTMLElement).textContent = c.body;
    list.append(li);
  };
  let next: string | null = null;
  const load = async () => {
    const res = await api(withAi(`/posts/${encodeURIComponent(post.id)}/comments${next ? `?after=${encodeURIComponent(next)}` : ""}`));
    const page = res?.ok ? ((await res.json().catch(() => null)) as Page | null) : null;
    if (!page) { status.textContent = "Comments are not available for this post yet."; return false; }
    page.comments.forEach(add);
    next = page.next;
    more.hidden = !next;
    status.textContent = list.children.length ? "" : "No comments yet.";
    return true;
  };
  more.addEventListener("click", () => void load());

  const compose = (): void => {
    area.innerHTML = `<form><label class="sr" for="c-body">Add a comment</label><textarea id="c-body" name="body" maxlength="${MAX}" rows="2" placeholder="Add a comment"></textarea><button class="btn" type="submit">Post</button></form>`;
    const form = area.querySelector("form") as HTMLFormElement;
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const ta = form.body as HTMLTextAreaElement, btn = form.querySelector("button") as HTMLButtonElement;
      const body = ta.value.trim();
      if (!body) return;
      btn.disabled = true;
      void api(`/posts/${encodeURIComponent(post.id)}/comments`, { method: "POST", body: JSON.stringify({ body }) }).then(async (res) => {
        btn.disabled = false;
        if (res?.ok) { add((await res.json()) as Comment); onPosted?.(); ta.value = ""; status.textContent = ""; list.lastElementChild?.scrollIntoView({ block: "nearest" }); }
        else {
          const refused = await sanctionMessage(res);
          if (refused) showSanction(status, refused);
          else status.textContent = (res?.status === 401 ? "Sign in to comment." : res?.status === 429 ? "Slow down a little, then try again." : "Could not post your comment.");
        }
      });
    });
  };
  const signIn = () => { area.innerHTML = `<p class="signin"><a href="/login">Sign in</a> to comment.</p>`; };
  void load().then(async (ok) => {
    if (!ok) return;
    const me = await api("/me");
    if (me?.ok) compose(); else signIn();
  });
}
