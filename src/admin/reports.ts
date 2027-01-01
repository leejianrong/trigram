import "../styles/pages.css";
import "../styles/report.css";
import { apiHeaders } from "../auth/headers";
import { aiBadge } from "../ui/badge";
import { adminNav } from "./nav";

interface Target { title: string; excerpt?: string; post_kind?: string; owner_handle: string; owner_kind?: string }
interface Row { id: string; target_type: string; target_id: string; reason: string; note: string; target: Target | null; report_count: number; created_at: string }
const KINDS = ["post", "asset", "comment", "user"];
/** value is `kind` or `suspend:<days>`. */
export const SANCTIONS: [string, string][] = [["warn", "Warn"], ["suspend:1", "Suspend 1 day"], ["suspend:7", "Suspend 7 days"], ["suspend:30", "Suspend 30 days"], ["ban", "Ban"]];
/** The request body for a sanction choice: the reason is required. */
export const sanctionBody = (choice: string, reason: string, now = Date.now()) => {
  const [kind, days] = choice.split(":");
  return { kind, reason, ...(days ? { ends_at: new Date(now + Number(days) * 86_400_000).toISOString() } : {}) };
};
const api = (path: string, init: RequestInit = {}) => fetch(`/api/v1${path}`, { credentials: "include", ...init, headers: { "content-type": "application/json", ...apiHeaders() } }).catch(() => null);

/** Operator-only report queue at /admin/reports. Shows nothing unless GET /me says `operator`; the endpoints check again. All text goes in through textContent. */
export function mountAdminReports(host: HTMLElement): void {
  if (location.pathname.startsWith("/admin/users/")) { void import("./user").then((m) => m.mountAdminUser(host)); return; } // one lazy entry for the admin pages that are not the calendar
  host.classList.add("admin-queue");
  const list = document.createElement("ul");
  const status = document.createElement("p");
  status.className = "status";
  status.setAttribute("role", "status");
  const filter = document.createElement("div");
  filter.className = "row kinds";
  filter.hidden = true;
  filter.innerHTML = `<button type="button" class="chip" data-kind="" aria-pressed="true">All</button>${KINDS.map((k) => `<button type="button" class="chip" data-kind="${k}" aria-pressed="false">${k}</button>`).join("")}`;
  host.append(adminNav(), filter, status, list);
  const draw = (r: Row) => {
    const li = document.createElement("li");
    li.dataset.id = r.id;
    li.innerHTML = `<span class="chip kind"></span> <b class="t"></b><p class="meta"></p><p class="note"></p><div class="row"><input aria-label="Note" maxlength="500" placeholder="Note"><button type="button" class="btn danger" data-action="takedown">Take down</button><button type="button" class="btn secondary" data-action="dismiss">Dismiss</button></div>`;
    const t = r.target;
    if (r.target_type === "user") { // an account is sanctioned, not taken down (TRI-99)
      li.querySelector("[data-action=takedown]")!.outerHTML = `<select aria-label="Sanction">${SANCTIONS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select><button type="button" class="btn danger" data-action="sanction">Sanction</button><a class="btn secondary" href="/admin/users/${encodeURIComponent(r.target_id)}">Account</a>`;
    }
    (li.querySelector(".kind") as HTMLElement).textContent = r.target_type;
    (li.querySelector(".t") as HTMLElement).textContent = t?.title ?? "(gone)";
    (li.querySelector(".meta") as HTMLElement).textContent = `${r.reason}${t ? ` · ${r.target_type === "user" ? "account" : `${t.post_kind ?? r.target_type} by`} @${t.owner_handle}` : ""} · ${r.report_count} report${r.report_count === 1 ? "" : "s"}`;
    if (t) (li.querySelector(".meta") as HTMLElement).insertAdjacentHTML("beforeend", ` ${aiBadge(t.owner_kind ?? "", t.owner_handle)}`);
    (li.querySelector(".note") as HTMLElement).textContent = [t?.excerpt ? `"${t.excerpt}"` : "", r.note].filter(Boolean).join(" ");
    li.addEventListener("click", (e) => {
      const action = (e.target as HTMLElement).closest<HTMLElement>("[data-action]")?.dataset.action;
      if (!action) return;
      const note = (li.querySelector("input") as HTMLInputElement).value.trim();
      if (action === "sanction" && !note) { status.textContent = "Write a reason for the sanction."; return; }
      li.querySelectorAll("button").forEach((b) => (b.disabled = true));
      void api(`/admin/reports/${encodeURIComponent(r.id)}/resolve`, { method: "POST", body: JSON.stringify(action === "sanction" ? { action, ...sanctionBody((li.querySelector("select") as HTMLSelectElement).value, note) } : { action, note }) }).then((res) => {
        if (res?.ok) { li.remove(); if (!list.children.length) status.textContent = "No open reports."; }
        else { li.querySelectorAll("button").forEach((b) => (b.disabled = false)); status.textContent = "Could not resolve that report."; }
      });
    });
    list.append(li);
  };
  const load = async (kind: string) => {
    list.replaceChildren();
    const res = await api(`/admin/reports?status=open&limit=100${kind ? `&target_type=${kind}` : ""}`);
    const q = res?.ok ? ((await res.json().catch(() => null)) as { reports: Row[] } | null) : null;
    if (!q) { status.textContent = "Could not load reports."; return; }
    q.reports.forEach(draw);
    status.textContent = q.reports.length ? "" : "No open reports.";
  };
  filter.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-kind]");
    if (!b) return;
    filter.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    void load(b.dataset.kind ?? "");
  });
  void api("/me").then(async (me) => {
    const who = me?.ok ? ((await me.json().catch(() => null)) as { operator?: boolean; moderator?: boolean } | null) : null;
    if (!who?.operator && !who?.moderator) { status.textContent = "Moderators only."; return; }
    filter.hidden = false;
    await load("");
  });
}
