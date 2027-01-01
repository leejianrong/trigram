import "../styles/comments.css";
import "../styles/report.css";
import { apiHeaders } from "../auth/headers";
import { aiBadge } from "../ui/badge";

interface Contributor { id: string; handle: string; display_name: string; kind: string; ai: boolean }
let open: HTMLElement | null = null;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Contributors sheet for an editor of a world (TRI-111): the switch for contributions, who is invited, invite by handle, remove. Lazy chunk, opened from the More sheet. */
export function openContributors(post: { id: string }, toast: (m: string) => void): void {
  open?.remove();
  const root = document.createElement("div");
  root.className = "sheet-backdrop";
  root.innerHTML = `<section class="sheet contrib" role="dialog" aria-modal="true" aria-label="Contributors" data-testid="contributors"><header><h2>Contributors</h2><button type="button" class="btn ghost close" aria-label="Close contributors">&times;</button></header><div class="menu-body" aria-live="polite"><label class="reason"><input type="checkbox" data-testid="stateful-toggle" disabled> Let invited people edit this world</label><form class="invite" hidden><label class="sr" for="c-handle">Handle</label><input id="c-handle" name="handle" maxlength="100" autocomplete="off" autocapitalize="none" placeholder="Handle"><button class="btn" type="submit">Invite</button></form><p class="status" role="status"></p><ul class="people"></ul></div></section>`;
  const trigger = document.activeElement as HTMLElement | null;
  const close = () => { root.remove(); open = null; document.removeEventListener("keydown", onKey); trigger?.focus?.(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  document.body.append(root);
  open = root;
  (root.querySelector(".close") as HTMLElement).focus();
  const q = <T extends HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const toggle = q<HTMLInputElement>("[data-testid=stateful-toggle]"), form = q<HTMLFormElement>("form"), list = q("ul"), status = q(".status");
  const api = (method: string, path: string, body?: unknown) =>
    fetch(`/api/v1/posts/${encodeURIComponent(post.id)}/world${path}`, { method, credentials: "include", headers: { ...apiHeaders(), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }).catch(() => null);
  const say = async (r: Response | null, fallback: string) => { status.textContent = r ? ((await r.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? fallback : "Could not reach the server"; };

  const paint = async (): Promise<void> => {
    const r = await api("GET", "/contributors");
    if (!r?.ok) return void (await say(r, "Could not load contributors"));
    const d = (await r.json()) as { stateful: boolean; contributors: Contributor[] };
    toggle.checked = d.stateful; toggle.disabled = false; form.hidden = !d.stateful;
    list.innerHTML = d.contributors.map((c) => `<li class="row"><span>${esc(c.display_name || c.handle)} <small>@${esc(c.handle)}</small> ${aiBadge(c.kind, c.handle)}</span><button type="button" class="btn ghost" data-remove="${esc(c.handle)}" aria-label="Remove ${esc(c.handle)}">Remove</button></li>`).join("");
  };
  toggle.addEventListener("change", () => {
    toggle.disabled = true;
    void api("PUT", "/stateful", { enabled: toggle.checked }).then(async (r) => { if (!r?.ok) await say(r, "Could not change this"); else status.textContent = ""; await paint(); toggle.disabled = false; });
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const handle = (form.elements.namedItem("handle") as HTMLInputElement).value.trim().replace(/^@/, "");
    if (!handle) return;
    void api("POST", `/contributors/${encodeURIComponent(handle)}`).then(async (r) => {
      if (!r?.ok) return say(r, "Could not invite");
      (form.elements.namedItem("handle") as HTMLInputElement).value = "";
      status.textContent = "";
      toast(`Invited @${handle}`);
      await paint();
    });
  });
  root.addEventListener("click", (e) => {
    const t = e.target as Element;
    if (t === root || t.closest(".close")) return close();
    const h = t.closest<HTMLElement>("[data-remove]")?.dataset.remove;
    if (h) void api("DELETE", `/contributors/${encodeURIComponent(h)}`).then(async (r) => { if (!r?.ok) await say(r, "Could not remove"); else toast(`Removed @${h}`); await paint(); });
  });
  void paint();
}
