import "../styles/pages.css";
import "../styles/report.css";
import { apiHeaders } from "../auth/headers";
import { adminNav } from "./nav";

interface Ctx { type: "sanction" | "takedown"; kind?: string; reason: string; ends_at?: string | null; issued_by?: string; target_type?: string; target_id?: string; resolved_by?: string; note?: string }
interface Row { id: string; user_handle: string; text: string; created_at: string; context: Ctx }
const api = (path: string, init: RequestInit = {}) => fetch(`/api/v1${path}`, { credentials: "include", ...init, headers: { "content-type": "application/json", ...apiHeaders() } }).catch(() => null);

/** /admin/appeals: open appeals with what was appealed, and a form to uphold or overturn with a note. Moderators and operators; the endpoint checks again, and refuses the person who acted. All text goes in through textContent. */
export function mountAdminAppeals(host: HTMLElement): void {
  host.classList.add("admin-queue");
  const status = document.createElement("p");
  status.className = "status";
  status.setAttribute("role", "status");
  const list = document.createElement("ul");
  host.append(adminNav(), status, list);
  const draw = (a: Row) => {
    const li = document.createElement("li");
    li.dataset.id = a.id;
    li.dataset.testid = "appeal";
    li.innerHTML = `<p><span class="chip kind"></span> <b class="t"></b></p><p class="meta"></p><p class="note text"></p><div class="row"><input aria-label="Decision note" maxlength="500" placeholder="Note to the user"><button type="button" class="btn danger" data-action="overturned">Overturn</button><button type="button" class="btn secondary" data-action="upheld">Uphold</button></div>`;
    const c = a.context;
    const q = (s: string) => li.querySelector<HTMLElement>(s)!;
    q(".kind").textContent = c.type === "sanction" ? (c.kind ?? "") : "takedown";
    q(".t").textContent = `@${a.user_handle}: ${c.reason}`;
    q(".meta").textContent = c.type === "sanction" ? `by ${c.issued_by}${c.ends_at ? ` until ${c.ends_at.slice(0, 10)}` : ""} · filed ${a.created_at.slice(0, 10)}` : `${c.target_type} ${c.target_id} · by ${c.resolved_by} · filed ${a.created_at.slice(0, 10)}`;
    q(".text").textContent = a.text;
    li.addEventListener("click", (e) => {
      const decision = (e.target as HTMLElement).closest<HTMLElement>("[data-action]")?.dataset.action;
      if (!decision) return;
      li.querySelectorAll("button").forEach((b) => (b.disabled = true));
      void api(`/admin/appeals/${encodeURIComponent(a.id)}/decide`, { method: "POST", body: JSON.stringify({ decision, note: li.querySelector("input")!.value.trim() }) }).then(async (res) => {
        if (res?.ok) { li.remove(); if (!list.children.length) status.textContent = "No open appeals."; return; }
        li.querySelectorAll("button").forEach((b) => (b.disabled = false));
        status.textContent = ((await res?.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? "Could not decide that appeal.";
      });
    });
    list.append(li);
  };
  void api("/admin/appeals?status=open&limit=100").then(async (res) => {
    const d = res?.ok ? ((await res.json().catch(() => null)) as { appeals: Row[] } | null) : null;
    if (!d) { status.textContent = "Moderators only."; return; }
    d.appeals.forEach(draw);
    status.textContent = d.appeals.length ? "" : "No open appeals.";
  });
}
