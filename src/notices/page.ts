import "../styles/pages.css";
import "../styles/report.css";
import { apiHeaders } from "../auth/headers";

interface Notice { id: string; kind: string; reason: string; target_type?: string; starts_at: string; ends_at: string | null; revoked: boolean; appealable: boolean; appeal_deadline: string; appeal_id: string | null; appeal_status: string | null; decision_note: string | null }
const MAX = 1000;
const api = (path: string, init: RequestInit = {}) => fetch(`/api/v1${path}`, { credentials: "include", ...init, headers: { "content-type": "application/json", ...apiHeaders() } }).catch(() => null);
const day = (iso: string) => iso.slice(0, 10);
const STATE: Record<string, string> = { open: "Appeal sent, waiting for a decision", upheld: "Appeal decided: the decision stands", overturned: "Appeal decided: the decision was reversed" };

/** /notices: your warnings, suspensions, bans and takedowns, each with its appeal. Works while suspended or banned. All text goes in through textContent. */
export function mountNotices(host: HTMLElement): void {
  host.classList.add("admin-queue", "notices");
  const h = document.createElement("h1");
  h.textContent = "Notices";
  const status = document.createElement("p");
  status.className = "status";
  status.setAttribute("role", "status");
  const list = document.createElement("ul");
  list.dataset.testid = "notice-list";
  host.append(h, status, list);

  const draw = (n: Notice) => {
    const li = document.createElement("li");
    li.dataset.id = n.id;
    li.dataset.testid = "notice";
    const head = document.createElement("p");
    const chip = document.createElement("span");
    chip.className = "chip kind";
    chip.textContent = n.kind;
    const why = document.createElement("b");
    why.textContent = ` ${n.reason}${n.target_type ? ` (your ${n.target_type})` : ""}`;
    head.append(chip, why);
    const meta = document.createElement("p");
    meta.className = "meta";
    meta.textContent = `${day(n.starts_at)}${n.ends_at ? ` to ${day(n.ends_at)}` : ""}${n.revoked ? " · lifted" : ""}`;
    li.append(head, meta);
    const state = document.createElement("p");
    state.className = "note";
    state.dataset.testid = "appeal-state";
    const showState = (s: string, note: string | null) => { state.textContent = `${STATE[s] ?? s}${note ? `: ${note}` : ""}`; };
    if (n.appeal_status) { showState(n.appeal_status, n.decision_note); li.append(state); }
    else if (n.appealable) {
      const form = document.createElement("form");
      form.className = "appeal-form";
      const ta = document.createElement("textarea");
      ta.setAttribute("aria-label", "Appeal text");
      ta.maxLength = MAX;
      ta.rows = 4;
      ta.required = true;
      const count = document.createElement("span");
      count.className = "meta";
      count.dataset.testid = "appeal-count";
      const sync = () => { count.textContent = `${ta.value.length}/${MAX}`; };
      sync();
      ta.addEventListener("input", sync);
      const row = document.createElement("div");
      row.className = "row";
      const send = document.createElement("button");
      send.type = "submit";
      send.className = "btn";
      send.textContent = "Appeal";
      row.append(send, count);
      const due = document.createElement("p");
      due.className = "meta";
      due.textContent = `Appeal by ${day(n.appeal_deadline)}`;
      form.append(ta, row, due);
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const text = ta.value.trim();
        if (!text) { state.textContent = "Write why this was wrong."; form.append(state); return; }
        send.disabled = true;
        void api("/appeals", { method: "POST", body: JSON.stringify({ [n.kind === "takedown" ? "report_id" : "sanction_id"]: n.id, text }) }).then(async (res) => {
          if (res?.ok) { form.replaceWith(state); showState("open", null); return; }
          send.disabled = false;
          const err = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
          state.textContent = err?.error?.message ?? "Could not send your appeal.";
          form.append(state);
        });
      });
      li.append(form);
    }
    list.append(li);
  };

  void api("/me/notices").then(async (res) => {
    if (res?.status === 401) { status.textContent = "Sign in to see your notices."; return; }
    const d = res?.ok ? ((await res.json().catch(() => null)) as { notices: Notice[] } | null) : null;
    if (!d) { status.textContent = "Could not load your notices."; return; }
    d.notices.forEach(draw);
    status.textContent = d.notices.length ? "" : "No notices.";
  });
}
