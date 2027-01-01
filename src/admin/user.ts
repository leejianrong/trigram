import "../styles/pages.css";
import "../styles/report.css";
import { apiHeaders } from "../auth/headers";
import { aiBadge } from "../ui/badge";
import { SANCTIONS, sanctionBody } from "./reports";

interface Sanction { id: string; kind: string; reason: string; starts_at: string; ends_at: string | null; revoked_at: string | null; issued_by: string }
interface Detail { user: { id: string; handle: string; display_name: string; kind: string }; sanctions: Sanction[]; reports_against: { id: string; reason: string; status: string }[]; roles: { role: string; revoked_at: string | null }[] }
const api = (path: string, init: RequestInit = {}) => fetch(`/api/v1${path}`, { credentials: "include", ...init, headers: { "content-type": "application/json", ...apiHeaders() } }).catch(() => null);

/** /admin/users/<id>: an account's sanctions, reports against it and roles, with a form to sanction and a button to revoke. Operators and moderators only; the endpoints check again. All text goes in through textContent. */
export function mountAdminUser(host: HTMLElement): void {
  host.classList.add("admin-queue");
  const id = decodeURIComponent(location.pathname.split("/")[3] ?? "");
  const head = document.createElement("h2");
  const info = document.createElement("p");
  info.className = "meta";
  const status = document.createElement("p");
  status.className = "status";
  status.setAttribute("role", "status");
  const form = document.createElement("form");
  form.className = "row";
  form.hidden = true;
  form.innerHTML = `<select aria-label="Sanction">${SANCTIONS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select><input aria-label="Reason" maxlength="500" placeholder="Reason" required><button type="submit" class="btn danger">Sanction</button>`;
  const list = document.createElement("ul");
  host.append(head, info, form, status, list);
  const load = async () => {
    const res = await api(`/admin/users/${encodeURIComponent(id)}`);
    const d = res?.ok ? ((await res.json().catch(() => null)) as Detail | null) : null;
    if (!d) { status.textContent = res?.status === 404 ? "No such account." : "Moderators only."; return; }
    form.hidden = false;
    head.textContent = `@${d.user.handle} `;
    head.insertAdjacentHTML("beforeend", aiBadge(d.user.kind, d.user.handle));
    info.textContent = `${d.user.kind} · ${d.reports_against.length} report${d.reports_against.length === 1 ? "" : "s"} against · roles: ${d.roles.filter((r) => !r.revoked_at).map((r) => r.role).join(", ") || "none"}`;
    list.replaceChildren(...d.sanctions.map((s) => {
      const li = document.createElement("li");
      li.dataset.id = s.id;
      const t = document.createElement("p");
      t.textContent = `${s.kind}${s.ends_at ? ` until ${s.ends_at.slice(0, 10)}` : ""} · ${s.reason} · by ${s.issued_by}${s.revoked_at ? " · revoked" : ""}`;
      li.append(t);
      if (!s.revoked_at) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "btn secondary";
        b.textContent = "Revoke";
        b.dataset.action = "revoke";
        b.addEventListener("click", () => void api(`/admin/sanctions/${encodeURIComponent(s.id)}/revoke`, { method: "POST", body: "{}" }).then((r) => (r?.ok ? load() : void (status.textContent = "Could not revoke that sanction."))));
        li.append(b);
      }
      return li;
    }));
  };
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const reason = (form.querySelector("input") as HTMLInputElement).value.trim();
    void api(`/admin/users/${encodeURIComponent(id)}/sanction`, { method: "POST", body: JSON.stringify(sanctionBody((form.querySelector("select") as HTMLSelectElement).value, reason)) }).then(async (r) => {
      status.textContent = r?.ok ? "" : ((await r?.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? "Could not sanction this account.";
      if (r?.ok) { form.reset(); await load(); }
    });
  });
  void load();
}
