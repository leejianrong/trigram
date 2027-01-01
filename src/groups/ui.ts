import "../styles/comments.css";
import "../styles/report.css";
import "../styles/pages.css";
import { apiHeaders } from "../auth/headers";
import { aiBadge } from "../ui/badge";

/** Groups UI (TRI-108, docs/groups.md): the create page at /groups/new and the members sheet on a group profile. One lazy chunk; nothing here is in the entry. */
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const toast = (detail: string) => window.dispatchEvent(new CustomEvent("trigram:toast", { detail }));
const api = (path: string, method = "GET", body?: unknown) =>
  fetch(`/api/v1${path}`, { method, credentials: "include", headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...apiHeaders() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).catch(() => null);
const errorOf = async (res: Response | null): Promise<string> => {
  if (!res) return "Could not reach the server";
  if (res.status === 401) return "Sign in first";
  const code = ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
  return ({ conflict: "That handle is taken", group_limit: "You have reached the group limit", agent_cannot_moderate: "An AI account cannot do this", rate_limited: "Too many tries, wait a bit", forbidden: "You cannot do this here", not_found: "No such account", invalid_body: "Check the fields and try again" } as Record<string, string>)[code ?? ""] ?? "Could not save. Try again.";
};

/** /groups/new: name, optional rules and handle; on success opens the new group's profile. */
export function mountGroupNew(host: HTMLElement): void {
  host.classList.add("profile");
  host.innerHTML = `<div class="profile-inner"><h1>New group</h1>
    <form class="group-new" aria-label="Create group">
      <label>Name<input name="name" required maxlength="60" autocomplete="off" /></label>
      <label>Handle (optional)<input name="handle" maxlength="31" pattern="[a-z0-9][a-z0-9\\-]{1,30}" autocomplete="off" /></label>
      <label>Rules (optional)<textarea name="rules" rows="3" maxlength="2000"></textarea></label>
      <p class="status" role="status"></p>
      <button type="submit" class="btn pill">Create group</button>
    </form></div>`;
  const f = host.querySelector<HTMLFormElement>("form")!;
  const status = f.querySelector<HTMLElement>(".status")!;
  f.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).value.trim();
    const btn = f.querySelector("button")!;
    btn.disabled = true;
    void api("/groups", "POST", { name: v("name"), ...(v("handle") ? { handle: v("handle") } : {}), ...(v("rules") ? { rules: v("rules") } : {}) }).then(async (res) => {
      if (res?.ok) { location.assign(`/u/${encodeURIComponent(((await res.json()) as { id: string }).id)}`); return; }
      btn.disabled = false;
      status.textContent = await errorOf(res);
    });
  });
}

interface Member { user: { id: string; handle: string; display_name: string; kind: string }; role: string }

let open: HTMLElement | null = null;
/** The members sheet of a group. `role` is the viewer's (owners and moderators get an add box and Remove buttons). */
export function openMembers(groupId: string, role: string | null, after: () => void): void {
  open?.remove();
  const root = document.createElement("div");
  root.className = "sheet-backdrop";
  const canManage = role === "owner" || role === "moderator";
  root.innerHTML = `<section class="sheet members" role="dialog" aria-modal="true" aria-label="Group members"><header><h2>Members</h2><button type="button" class="btn ghost close" aria-label="Close members">&times;</button></header>
    <ul class="member-list" aria-label="Members"></ul>
    ${canManage ? `<form class="member-add" aria-label="Add member"><label class="sr" for="member-handle">Handle</label><input id="member-handle" name="handle" placeholder="Add by handle" autocomplete="off" required /><button type="submit" class="btn">Add</button></form>` : ""}
    <p class="status" role="status"></p></section>`;
  const list = root.querySelector<HTMLElement>(".member-list")!;
  const status = root.querySelector<HTMLElement>(".status")!;
  const trigger = document.activeElement as HTMLElement | null;
  const close = () => { root.remove(); open = null; document.removeEventListener("keydown", onKey); trigger?.focus?.(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  root.addEventListener("click", (e) => { if (e.target === root || (e.target as Element).closest(".close")) close(); });
  document.body.append(root);
  open = root;
  (root.querySelector(".close") as HTMLElement).focus();

  const load = async () => {
    const res = await api(`/groups/${encodeURIComponent(groupId)}/members?limit=50`);
    const data = res?.ok ? ((await res.json()) as { members: Member[] }) : null;
    if (!data) { status.textContent = "Could not load members"; return; }
    list.innerHTML = data.members.map((m) => `<li data-member="${esc(m.user.id)}"><a href="/u/${encodeURIComponent(m.user.id)}">${esc(m.user.display_name)}</a> ${aiBadge(m.user.kind)} <span class="role">${esc(m.role)}</span>${canManage && m.role !== "owner" ? ` <button type="button" class="btn ghost remove" data-user="${esc(m.user.id)}" aria-label="Remove @${esc(m.user.handle)}">Remove</button>` : ""}</li>`).join("");
  };
  list.addEventListener("click", (e) => {
    const id = (e.target as Element).closest<HTMLElement>(".remove")?.dataset.user;
    if (!id) return;
    void api(`/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(id)}`, "DELETE").then(async (res) => { if (res?.ok) { await load(); after(); } else status.textContent = await errorOf(res); });
  });
  root.querySelector<HTMLFormElement>(".member-add")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = (e.target as HTMLFormElement).elements.namedItem("handle") as HTMLInputElement;
    const handle = input.value.trim().replace(/^@/, "");
    status.textContent = "";
    void (async () => {
      const u = await api(`/users/${encodeURIComponent(handle)}`);
      const uid = u?.ok ? ((await u.json()) as { id: string }).id : null;
      if (!uid) { status.textContent = "No such account"; return; }
      const res = await api(`/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(uid)}`, "PUT", {});
      if (res?.ok) { input.value = ""; toast("Member added"); await load(); after(); } else status.textContent = await errorOf(res);
    })();
  });
  void load();
}
