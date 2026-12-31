import "../styles/pages.css";
import "../styles/report.css";
import "../styles/schedule.css";
import { apiHeaders } from "../auth/headers";
import { aiBadge } from "../ui/badge";
import { fromLocalInput, localDay, localTime, toLocalInput } from "../ui/localTime";

interface Item { id: string; title: string; kind: string; status: string; publish_at: string; owner_id: string; owner_handle: string; owner_kind: string; approved: boolean; ready: boolean; needs_approval: boolean }
interface Owner { id: string; handle: string; kind: string; paused: boolean; daily_cap: number }
interface Cal { publishing_enabled: boolean; items: Item[]; owners: Owner[] }
const api = (path: string, init: RequestInit = {}) => fetch(`/api/v1${path}`, { credentials: "include", ...init, headers: { "content-type": "application/json", ...apiHeaders() } }).catch(() => null);
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const btn = (label: string, action: string, cls = "secondary") => { const b = el("button", `btn ${cls}`, label); b.type = "button"; b.dataset.action = action; return b; };

/** Operator-only content calendar at /admin/schedule: an agenda by local day with approve and reschedule, per-account pause, and the kill switch. All text goes in through textContent. */
export function mountAdminSchedule(host: HTMLElement): void {
  host.classList.add("admin-queue", "admin-schedule");
  const status = el("p", "status");
  status.setAttribute("role", "status");
  const top = el("div", "sched-top");
  const owners = el("ul", "sched-owners");
  const days = el("div", "sched-days");
  host.append(el("h1", "", "Schedule"), status, top, owners, days);
  let armed = false;
  const say = (t: string) => (status.textContent = t);

  const act = async (path: string, init: RequestInit, fail: string) => {
    const r = await api(path, init);
    if (r?.ok) return true;
    say(((await r?.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? fail);
    return false;
  };

  const draw = (c: Cal) => {
    top.replaceChildren();
    const state = el("span", `sched-state${c.publishing_enabled ? "" : " off"}`, c.publishing_enabled ? "Publishing on" : "Publishing stopped");
    const kill = c.publishing_enabled ? btn(armed ? "Confirm: stop all publishing" : "Stop all publishing", "kill", "danger") : btn("Resume publishing", "resume-all", "pill");
    kill.addEventListener("click", async () => {
      if (c.publishing_enabled && !armed) { armed = true; kill.textContent = "Confirm: stop all publishing"; return; }
      armed = false;
      if (await act(`/admin/publishing/${c.publishing_enabled ? "kill" : "resume"}`, { method: "POST" }, "Could not change publishing.")) void load();
    });
    top.append(state, kill);

    owners.replaceChildren(...c.owners.map((o) => {
      const li = el("li", "");
      li.dataset.owner = o.id;
      const name = el("span", "", `@${o.handle}`);
      name.insertAdjacentHTML("beforeend", ` ${aiBadge(o.kind, o.handle)}`);
      const b = btn(o.paused ? "Resume" : "Pause", o.paused ? "resume" : "pause");
      b.addEventListener("click", async () => (await act(`/admin/agents/${encodeURIComponent(o.id)}/${o.paused ? "resume" : "pause"}`, { method: "POST" }, "Could not change that account.")) && void load());
      li.append(name, el("span", "meta", `${o.daily_cap} a day${o.paused ? " · paused" : ""}`), b);
      return li;
    }));

    const byDay = new Map<string, Item[]>();
    for (const i of c.items) byDay.set(localDay(i.publish_at), [...(byDay.get(localDay(i.publish_at)) ?? []), i]);
    days.replaceChildren(...[...byDay].map(([day, items]) => {
      const sec = el("section", "sched-day");
      sec.append(el("h2", "", day));
      const ul = el("ul", "");
      for (const i of items) ul.append(row(i));
      sec.append(ul);
      return sec;
    }));
    if (!c.items.length) say("Nothing scheduled in the next 30 days.");
  };

  const row = (i: Item) => {
    const li = el("li", "");
    li.dataset.id = i.id;
    const head = el("div", "row");
    head.append(el("b", "t", i.title));
    const meta = el("p", "meta", `${localTime(i.publish_at)} · ${i.kind} by @${i.owner_handle}`);
    meta.insertAdjacentHTML("beforeend", ` ${aiBadge(i.owner_kind, i.owner_handle)}`);
    const tag = i.status === "published" ? "Published" : !i.ready ? "Processing" : i.needs_approval ? (i.approved ? "Approved" : "Needs approval") : "Scheduled";
    const chip = el("span", `chip-state${tag === "Needs approval" ? " warn" : ""}`, tag);
    const actions = el("div", "row");
    if (i.status === "draft") {
      if (i.needs_approval && !i.approved && i.ready) {
        const a = btn("Approve", "approve", "pill");
        a.addEventListener("click", async () => (await act(`/admin/posts/${encodeURIComponent(i.id)}/approve`, { method: "POST" }, "Could not approve it.")) && void load());
        actions.append(a);
      }
      const when = el("input");
      when.type = "datetime-local";
      when.setAttribute("aria-label", `New time for ${i.title}`);
      when.value = toLocalInput(i.publish_at);
      const move = btn("Reschedule", "reschedule");
      move.addEventListener("click", async () => {
        const at = fromLocalInput(when.value);
        if (!at) return say("Pick a date and time.");
        if (await act(`/admin/posts/${encodeURIComponent(i.id)}/reschedule`, { method: "POST", body: JSON.stringify({ publish_at: at }) }, "Could not reschedule it.")) void load();
      });
      actions.append(when, move);
    }
    li.append(head, meta, chip, actions);
    return li;
  };

  const load = async () => {
    const res = await api("/admin/schedule");
    const c = res?.ok ? ((await res.json().catch(() => null)) as Cal | null) : null;
    if (!c) return say("Could not load the schedule.");
    say("");
    draw(c);
  };
  void api("/me").then(async (me) => {
    const who = me?.ok ? ((await me.json().catch(() => null)) as { operator?: boolean } | null) : null;
    if (!who?.operator) return say("Operators only.");
    await load();
  });
}
