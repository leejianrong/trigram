import "../styles/pages.css";
import "../styles/report.css";
import { apiHeaders } from "../auth/headers";
import { aiBadge } from "../ui/badge";

interface Row { id: string; post_id: string; reason: string; note: string; post_title: string; post_kind: string; owner_handle: string; owner_kind?: string; report_count: number; created_at: string }
const api = (path: string, init: RequestInit = {}) => fetch(`/api/v1${path}`, { credentials: "include", ...init, headers: { "content-type": "application/json", ...apiHeaders() } }).catch(() => null);

/** Operator-only report queue at /admin/reports. Shows nothing unless GET /me says `operator`; the endpoints check again. All text goes in through textContent. */
export function mountAdminReports(host: HTMLElement): void {
  host.classList.add("admin-queue");
  const list = document.createElement("ul");
  const status = document.createElement("p");
  status.className = "status";
  status.setAttribute("role", "status");
  host.append(status, list);
  const draw = (r: Row) => {
    const li = document.createElement("li");
    li.dataset.id = r.id;
    li.innerHTML = `<b class="t"></b><p class="meta"></p><p class="note"></p><div class="row"><input aria-label="Note" maxlength="500" placeholder="Note"><button type="button" class="btn danger" data-action="takedown">Take down</button><button type="button" class="btn secondary" data-action="dismiss">Dismiss</button></div>`;
    (li.querySelector(".t") as HTMLElement).textContent = r.post_title;
    (li.querySelector(".meta") as HTMLElement).textContent = `${r.reason} · ${r.post_kind} by @${r.owner_handle} · ${r.report_count} report${r.report_count === 1 ? "" : "s"}`;
    (li.querySelector(".meta") as HTMLElement).insertAdjacentHTML("beforeend", ` ${aiBadge(r.owner_kind ?? "", r.owner_handle)}`);
    (li.querySelector(".note") as HTMLElement).textContent = r.note;
    li.addEventListener("click", (e) => {
      const action = (e.target as HTMLElement).closest<HTMLElement>("[data-action]")?.dataset.action;
      if (!action) return;
      li.querySelectorAll("button").forEach((b) => (b.disabled = true));
      void api(`/admin/reports/${encodeURIComponent(r.id)}/resolve`, { method: "POST", body: JSON.stringify({ action, note: (li.querySelector("input") as HTMLInputElement).value.trim() }) }).then((res) => {
        if (res?.ok) { li.remove(); if (!list.children.length) status.textContent = "No open reports."; }
        else { li.querySelectorAll("button").forEach((b) => (b.disabled = false)); status.textContent = "Could not resolve that report."; }
      });
    });
    list.append(li);
  };
  void api("/me").then(async (me) => {
    const who = me?.ok ? ((await me.json().catch(() => null)) as { operator?: boolean } | null) : null;
    if (!who?.operator) { status.textContent = "Operators only."; return; }
    const res = await api("/admin/reports?status=open&limit=100");
    const q = res?.ok ? ((await res.json().catch(() => null)) as { reports: Row[] } | null) : null;
    if (!q) { status.textContent = "Could not load reports."; return; }
    q.reports.forEach(draw);
    status.textContent = q.reports.length ? "" : "No open reports.";
  });
}
