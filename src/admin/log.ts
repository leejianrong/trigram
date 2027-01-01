import "../styles/pages.css";
import "../styles/report.css";
import { apiHeaders } from "../auth/headers";
import { adminNav } from "./nav";

interface Entry { id: string; actor: string; action: string; target_type: string; target_id: string; note: string; at: string }
const FILTERS: [string, string][] = [["actor", "Actor"], ["action", "Action"], ["target_type", "Target type"], ["target_id", "Target id"]];
const api = (path: string) => fetch(`/api/v1${path}`, { credentials: "include", headers: apiHeaders() }).catch(() => null);

/** /admin/log: the moderation log as a table, filtered by actor, action and target, paged with "Older". Moderators and operators. All text goes in through textContent. */
export function mountAdminLog(host: HTMLElement): void {
  host.classList.add("admin-queue");
  const form = document.createElement("form");
  form.className = "row";
  for (const [name, label] of FILTERS) {
    const i = document.createElement("input");
    i.name = name;
    i.setAttribute("aria-label", label);
    i.placeholder = label;
    form.append(i);
  }
  const go = document.createElement("button");
  go.type = "submit";
  go.className = "btn secondary";
  go.textContent = "Filter";
  form.append(go);
  const status = document.createElement("p");
  status.className = "status";
  status.setAttribute("role", "status");
  const table = document.createElement("table");
  table.dataset.testid = "log-table";
  table.innerHTML = `<thead><tr><th scope="col">When</th><th scope="col">Actor</th><th scope="col">Action</th><th scope="col">Target</th><th scope="col">Note</th></tr></thead><tbody></tbody>`;
  const older = document.createElement("button");
  older.type = "button";
  older.className = "btn secondary";
  older.textContent = "Older";
  older.hidden = true;
  host.append(adminNav(), form, status, table, older);
  const body = table.querySelector("tbody")!;
  let next: string | null = null;
  const load = async (more: boolean) => {
    const p = new URLSearchParams();
    for (const [name] of FILTERS) { const v = (form.elements.namedItem(name) as HTMLInputElement).value.trim(); if (v) p.set(name, v); }
    if (more && next) p.set("before", next);
    const res = await api(`/admin/log?${p}`);
    const d = res?.ok ? ((await res.json().catch(() => null)) as { log: Entry[]; next_before: string | null } | null) : null;
    if (!d) { status.textContent = "Moderators only."; return; }
    if (!more) body.replaceChildren();
    for (const e of d.log) {
      const tr = document.createElement("tr");
      for (const v of [e.at.slice(0, 19).replace("T", " "), e.actor, e.action, `${e.target_type} ${e.target_id}`, e.note]) {
        const td = document.createElement("td");
        td.textContent = v;
        tr.append(td);
      }
      body.append(tr);
    }
    next = d.next_before;
    older.hidden = !next;
    status.textContent = body.children.length ? "" : "No entries.";
  };
  form.addEventListener("submit", (e) => { e.preventDefault(); void load(false); });
  older.addEventListener("click", () => void load(true));
  void load(false);
}
