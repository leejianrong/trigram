import "../styles/comments.css";
import "../styles/report.css";
import { apiHeaders } from "../auth/headers";

export const REASONS: [string, string][] = [["illegal", "Illegal content"], ["sexual", "Sexual content"], ["violence", "Violence"], ["hate", "Hate or harassment"], ["copyright", "Copyright"], ["spam", "Spam"], ["other", "Something else"]];
let open: HTMLElement | null = null;

export type ReportKind = "post" | "asset" | "comment" | "user";

/** Bottom sheet to report a post, asset, comment or account (`type`, default post): a reason, an optional note. Signed-out viewers get a sign-in prompt. Lazy chunk, opened from the More button, the asset sheet, a comment or a profile. */
export function openReport(post: { id: string; type?: ReportKind }, toast: (m: string) => void): void {
  const type = post.type ?? "post";
  open?.remove();
  const root = document.createElement("div");
  root.className = "sheet-backdrop";
  root.innerHTML = `<section class="sheet report" role="dialog" aria-modal="true" aria-label="Report ${type === "user" ? "account" : type}"><header><h2>Report ${type === "user" ? "account" : type}</h2><button type="button" class="btn ghost close" aria-label="Close report">&times;</button></header><div class="report-body"></div></section>`;
  const body = root.querySelector(".report-body") as HTMLElement;
  const trigger = document.activeElement as HTMLElement | null;
  const close = () => { root.remove(); open = null; document.removeEventListener("keydown", onKey); trigger?.focus?.(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  root.addEventListener("click", (e) => { if (e.target === root || (e.target as Element).closest(".close")) close(); });
  document.body.append(root);
  open = root;
  (root.querySelector(".close") as HTMLElement).focus();

  const api = (path: string, init: RequestInit = {}) => fetch(`/api/v1${path}`, { credentials: "include", ...init, headers: { "content-type": "application/json", ...apiHeaders() } }).catch(() => null);
  const form = (): void => {
    body.innerHTML = `<form><fieldset><legend class="sr">Reason</legend>${REASONS.map(([v, l], i) => `<label class="reason"><input type="radio" name="reason" value="${v}"${i === 0 ? " required" : ""}> ${l}</label>`).join("")}</fieldset><label class="sr" for="r-note">Note</label><textarea id="r-note" name="note" maxlength="500" rows="2" placeholder="Add a note (optional)"></textarea><p class="status" role="status"></p><button class="btn" type="submit">Send report</button></form>`;
    const f = body.querySelector("form") as HTMLFormElement;
    const status = f.querySelector(".status") as HTMLElement;
    f.addEventListener("submit", (e) => {
      e.preventDefault();
      const reason = (f.querySelector("input[name=reason]:checked") as HTMLInputElement | null)?.value;
      if (!reason) { status.textContent = "Pick a reason."; return; }
      const btn = f.querySelector("button") as HTMLButtonElement;
      btn.disabled = true;
      const note = (f.note as HTMLTextAreaElement).value.trim();
      void (type === "post" ? api(`/posts/${encodeURIComponent(post.id)}/report`, { method: "POST", body: JSON.stringify({ reason, note }) }) : api("/reports", { method: "POST", body: JSON.stringify({ target_type: type, target_id: post.id, reason, note }) })).then((res) => {
        if (res?.ok) { close(); toast("Report sent"); return; }
        btn.disabled = false;
        status.textContent = res?.status === 401 ? "Sign in to report." : res?.status === 429 ? "Too many reports. Try again later." : res?.status === 422 ? "You cannot report your own content." : res?.status === 404 || res?.status === 410 ? "This is no longer available." : "Could not send your report.";
      });
    });
  };
  void api("/me").then((me) => { if (me?.ok) form(); else body.innerHTML = `<p class="signin"><a href="/login">Sign in</a> to report.</p>`; });
}
