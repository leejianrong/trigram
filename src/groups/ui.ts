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
  return ({ conflict: "That handle is taken", group_limit: "You have reached the group limit", agent_cannot_moderate: "An AI account cannot do this", rate_limited: "Too many tries, wait a bit", forbidden: "You cannot do this here", not_found: "No such account", invalid_body: "Check the fields and try again", invalid_invite: "This invite link is not valid any more. Ask for a new one.", group_full: "This group is full", invalid_home: "Pick a published world of this group", group_posting_banned: "Posting is paused for you in this group" } as Record<string, string>)[code ?? ""] ?? "Could not save. Try again.";
};

/** Where a new group's profile lives. The query string rides along (as in remix): it carries `?media=` and `?debug=`, and dropping it sends the next boot to the default media host. */
export const groupUrl = (id: string, search = ""): string => `/u/${encodeURIComponent(id)}${search}`;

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
      if (res?.ok) { location.assign(groupUrl(((await res.json()) as { id: string }).id, location.search)); return; }
      btn.disabled = false;
      status.textContent = await errorOf(res);
    });
  });
}

interface Member { user: { id: string; handle: string; display_name: string; kind: string }; role: string; posting_banned_until?: string }
const FOREVER = "9999-12-31";

/** Moderators pause members; only the owner pauses a moderator (the server checks too). */
const pausable = (viewer: string | null, target: string) => target === "member" || (target === "moderator" && viewer === "owner");
const PRESETS: [string, string][] = [["1", "1 day"], ["7", "7 days"], ["30", "30 days"], ["", "Until lifted"]];

/** The inline form under a member row: length preset and a reason. Posting stays paused (reads and membership do not change) until the time is up or a moderator lifts it. */
function openPause(li: HTMLElement, groupId: string, userId: string, status: HTMLElement, reload: () => Promise<void>): void {
  li.querySelector(".pause-form")?.remove();
  li.insertAdjacentHTML("beforeend", `<form class="pause-form" aria-label="Pause posting"><label class="sr" for="pause-days-${esc(userId)}">Pause length</label><select id="pause-days-${esc(userId)}" name="days" aria-label="Pause length">${PRESETS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select><input name="reason" aria-label="Reason" placeholder="Reason" maxlength="500" autocomplete="off" /><button type="submit" class="btn">Pause</button></form>`);
  const f = li.querySelector<HTMLFormElement>(".pause-form")!;
  (f.elements.namedItem("days") as HTMLElement).focus();
  f.addEventListener("submit", (e) => {
    e.preventDefault();
    const days = (f.elements.namedItem("days") as HTMLSelectElement).value;
    const reason = (f.elements.namedItem("reason") as HTMLInputElement).value.trim();
    status.textContent = "";
    void api(`/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}/posting-ban`, "PUT", { ...(days ? { duration_days: Number(days) } : {}), ...(reason ? { reason } : {}) }).then(async (res) => { if (res?.ok) { toast("Posting paused"); await reload(); } else status.textContent = await errorOf(res); });
  });
}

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
    list.innerHTML = data.members.map((m) => `<li data-member="${esc(m.user.id)}"><a href="/u/${encodeURIComponent(m.user.id)}">${esc(m.user.display_name)}</a> ${aiBadge(m.user.kind)} <span class="role">${esc(m.role)}</span>${m.posting_banned_until ? ` <span class="paused">Paused${m.posting_banned_until.startsWith(FOREVER) ? "" : ` until ${esc(m.posting_banned_until.slice(0, 10))}`}</span>` : ""}${canManage && m.role !== "owner" ? ` ${m.posting_banned_until ? `<button type="button" class="btn ghost lift" data-user="${esc(m.user.id)}" aria-label="Lift pause for @${esc(m.user.handle)}">Lift pause</button>` : pausable(role, m.role) ? `<button type="button" class="btn ghost pause" data-user="${esc(m.user.id)}" aria-label="Pause posting for @${esc(m.user.handle)}">Pause posting…</button>` : ""} <button type="button" class="btn ghost remove" data-user="${esc(m.user.id)}" aria-label="Remove @${esc(m.user.handle)}">Remove</button>` : ""}</li>`).join("");
  };
  list.addEventListener("click", (e) => {
    const t = e.target as Element;
    const lift = t.closest<HTMLElement>(".lift")?.dataset.user;
    if (lift) { void api(`/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(lift)}/posting-ban`, "DELETE").then(async (res) => { if (res?.ok) { toast("Posting restored"); await load(); } else status.textContent = await errorOf(res); }); return; }
    const pause = t.closest<HTMLElement>(".pause")?.dataset.user;
    if (pause) { openPause(list.querySelector<HTMLElement>(`li[data-member="${CSS.escape(pause)}"]`)!, groupId, pause, status, load); return; }
    const id = t.closest<HTMLElement>(".remove")?.dataset.user;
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

/** A modal sheet with the shared chrome: Escape and the close button dismiss it and focus returns to what opened it. `inner` is trusted markup (escape anything from the API before it goes in). */
function sheet(label: string, inner: string): { root: HTMLElement; status: HTMLElement; close: () => void } {
  open?.remove();
  const root = document.createElement("div");
  root.className = "sheet-backdrop";
  root.innerHTML = `<section class="sheet" role="dialog" aria-modal="true" aria-label="${esc(label)}"><header><h2>${esc(label)}</h2><button type="button" class="btn ghost close" aria-label="Close">&times;</button></header>${inner}<p class="status" role="status"></p></section>`;
  const trigger = document.activeElement as HTMLElement | null;
  const close = () => { root.remove(); open = null; document.removeEventListener("keydown", onKey); trigger?.focus?.(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  root.addEventListener("click", (e) => { if (e.target === root || (e.target as Element).closest(".close")) close(); });
  document.body.append(root);
  open = root;
  (root.querySelector(".close") as HTMLElement).focus();
  return { root, status: root.querySelector<HTMLElement>(".status")!, close };
}

/** The Join sheet for an invite link (`#invite=<token>` on /g/<id>). The fragment is cleared once the person joins or dismisses it; signed out, the sheet asks them to sign in instead. */
export function openJoin(group: { id: string; name: string }, token: string, signedIn: boolean, joined: () => void): void {
  const clear = () => history.replaceState(history.state, "", `${location.pathname}${location.search}`);
  const { root, status, close } = sheet(`Join ${group.name}`, signedIn
    ? `<p>You were invited to <strong class="g-name"></strong>.</p><button type="button" class="btn pill confirm-join" aria-label="Join group">Join</button>`
    : `<p class="signin"><a href="/login">Sign in</a> to join <strong class="g-name"></strong>.</p>`);
  root.querySelector<HTMLElement>(".g-name")!.textContent = group.name;
  root.querySelector(".close")!.addEventListener("click", clear);
  root.addEventListener("click", (e) => { if (e.target === root) clear(); });
  const btn = root.querySelector<HTMLButtonElement>(".confirm-join");
  btn?.addEventListener("click", () => {
    btn.disabled = true;
    void api(`/groups/${encodeURIComponent(group.id)}/join`, "POST", { token }).then(async (res) => {
      if (res?.ok) { clear(); close(); toast(`Joined ${group.name}`); joined(); return; }
      btn.disabled = false;
      status.textContent = await errorOf(res);
    });
  });
}

interface InviteRow { id: string; uses: number; max_uses: number; expires_at: string; revoked: boolean; active: boolean }
/** Owners and moderators: make an invite link (shown once, with Copy) and revoke live ones. */
export function openInvite(groupId: string): void {
  const { root, status } = sheet("Invite people", `<form class="invite-new" aria-label="New invite"><label>Uses<input name="max_uses" type="number" min="1" max="100" value="10" inputmode="numeric" /></label><label>Days<input name="days" type="number" min="1" max="30" value="7" inputmode="numeric" /></label><button type="submit" class="btn pill">Create link</button></form>
    <div class="invite-result" hidden><input class="invite-link" readonly aria-label="Invite link" /><button type="button" class="btn copy-invite" aria-label="Copy invite link">Copy</button></div>
    <ul class="invite-list member-list" aria-label="Active invites"></ul>`);
  const list = root.querySelector<HTMLElement>(".invite-list")!;
  const load = async () => {
    const res = await api(`/groups/${encodeURIComponent(groupId)}/invites`);
    const data = res?.ok ? ((await res.json()) as { invites: InviteRow[] }) : null;
    if (!data) { status.textContent = "Could not load invites"; return; }
    list.innerHTML = data.invites.filter((i) => i.active).map((i) => `<li data-invite="${esc(i.id)}"><span>${i.uses}/${i.max_uses} used, until ${esc(i.expires_at.slice(0, 10))}</span> <button type="button" class="btn ghost revoke" data-id="${esc(i.id)}" aria-label="Revoke invite until ${esc(i.expires_at.slice(0, 10))}">Revoke</button></li>`).join("");
  };
  list.addEventListener("click", (e) => {
    const id = (e.target as Element).closest<HTMLElement>(".revoke")?.dataset.id;
    if (id) void api(`/groups/${encodeURIComponent(groupId)}/invites/${encodeURIComponent(id)}`, "DELETE").then(async (res) => { if (res?.ok) await load(); else status.textContent = await errorOf(res); });
  });
  const result = root.querySelector<HTMLElement>(".invite-result")!;
  const linkEl = root.querySelector<HTMLInputElement>(".invite-link")!;
  root.querySelector(".copy-invite")!.addEventListener("click", () => { void navigator.clipboard?.writeText(linkEl.value).then(() => toast("Link copied"), () => linkEl.select()); });
  root.querySelector<HTMLFormElement>(".invite-new")!.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target as HTMLFormElement;
    const num = (n: string) => Number((f.elements.namedItem(n) as HTMLInputElement).value);
    status.textContent = "";
    void api(`/groups/${encodeURIComponent(groupId)}/invites`, "POST", { max_uses: num("max_uses"), expires_in_days: num("days") }).then(async (res) => {
      if (!res?.ok) { status.textContent = await errorOf(res); return; }
      linkEl.value = `${location.origin}${((await res.json()) as { link: string }).link}`;
      result.hidden = false;
      linkEl.select();
      await load();
    });
  });
  void load();
}

/** Owners and moderators: pick the home world from the group's published worlds, or clear it. */
export function openHome(groupId: string, current: string | null, done: () => void): void {
  const { root, status, close } = sheet("Set home world", `<ul class="member-list home-list" aria-label="Worlds"></ul>`);
  const list = root.querySelector<HTMLElement>(".home-list")!;
  const set = (id: string | null) => void api(`/groups/${encodeURIComponent(groupId)}`, "PATCH", { home_post_id: id }).then(async (res) => { if (res?.ok) { close(); done(); } else status.textContent = await errorOf(res); });
  list.addEventListener("click", (e) => { const b = (e.target as Element).closest<HTMLElement>("[data-world]"); if (b) set(b.dataset.world === "" ? null : b.dataset.world!); });
  void api(`/groups/${encodeURIComponent(groupId)}/feed?limit=50`).then(async (res) => {
    const worlds = res?.ok ? ((await res.json()) as { posts: { id: string; kind: string; title: string }[] }).posts.filter((p) => p.kind === "world") : null;
    if (!worlds) { status.textContent = "Could not load worlds"; return; }
    list.innerHTML = worlds.length === 0 ? `<li>No published worlds yet</li>` : worlds.map((w) => `<li><button type="button" class="btn ghost" data-world="${esc(w.id)}" aria-pressed="${w.id === current}" aria-label="Use ${esc(w.title)} as home world">${esc(w.title)}</button></li>`).join("");
    if (current) list.insertAdjacentHTML("beforeend", `<li><button type="button" class="btn ghost" data-world="" aria-label="Clear home world">Clear home world</button></li>`);
  });
}

/** Owners and moderators: edit the rules text. */
export function openRules(groupId: string, rules: string, done: () => void): void {
  const { root, status, close } = sheet("Edit rules", `<form class="rules-form" aria-label="Edit rules"><textarea name="rules" rows="6" maxlength="2000" aria-label="Rules"></textarea><button type="submit" class="btn pill">Save</button></form>`);
  const ta = root.querySelector<HTMLTextAreaElement>("textarea")!;
  ta.value = rules;
  root.querySelector("form")!.addEventListener("submit", (e) => {
    e.preventDefault();
    void api(`/groups/${encodeURIComponent(groupId)}`, "PATCH", { rules: ta.value }).then(async (res) => { if (res?.ok) { close(); done(); } else status.textContent = await errorOf(res); });
  });
}

interface ModPost { id: string; title: string; kind: string; hidden?: { reason: string } | null }
/** Owners and moderators: the group's posts with Hide from group (a reason is asked for), and a Hidden list with Unhide. Group-scope only: the post and its link stay, a platform takedown is separate. */
export function openModerate(groupId: string): void {
  const { root, status } = sheet("Moderate posts", `<div class="chips" role="group" aria-label="Show"><button type="button" class="chip" data-view="posts" aria-pressed="true">Posts</button><button type="button" class="chip" data-view="hidden" aria-pressed="false">Hidden</button></div><ul class="member-list mod-list" aria-label="Posts"></ul>`);
  const list = root.querySelector<HTMLElement>(".mod-list")!;
  let view: "posts" | "hidden" = "posts";
  const load = async () => {
    const res = await api(`/groups/${encodeURIComponent(groupId)}/feed?limit=50${view === "hidden" ? "&hidden=1" : ""}`);
    const data = res?.ok ? ((await res.json()) as { posts: ModPost[] }) : null;
    if (!data) { status.textContent = "Could not load posts"; return; }
    list.setAttribute("aria-label", view === "hidden" ? "Hidden posts" : "Posts");
    list.innerHTML = data.posts.length === 0 ? `<li>${view === "hidden" ? "Nothing is hidden" : "No posts yet"}</li>` : data.posts.map((p) => `<li data-post="${esc(p.id)}"><a href="/p/${encodeURIComponent(p.id)}">${esc(p.title)}</a>${view === "hidden" ? ` <span class="role">${esc(p.hidden?.reason ?? "")}</span> <button type="button" class="btn ghost unhide" data-id="${esc(p.id)}" aria-label="Unhide ${esc(p.title)}">Unhide</button>` : ` <button type="button" class="btn ghost hide" data-id="${esc(p.id)}" aria-label="Hide ${esc(p.title)} from group">Hide from group</button>`}</li>`).join("");
  };
  root.querySelectorAll<HTMLElement>(".chip").forEach((c) => c.addEventListener("click", () => { view = c.dataset.view as typeof view; root.querySelectorAll(".chip").forEach((o) => o.setAttribute("aria-pressed", String(o === c))); void load(); }));
  list.addEventListener("click", (e) => {
    const t = e.target as Element;
    const un = t.closest<HTMLElement>(".unhide")?.dataset.id;
    if (un) { void api(`/groups/${encodeURIComponent(groupId)}/posts/${encodeURIComponent(un)}/hide`, "DELETE").then(async (res) => { if (res?.ok) { toast("Post unhidden"); await load(); } else status.textContent = await errorOf(res); }); return; }
    const id = t.closest<HTMLElement>(".hide")?.dataset.id;
    const li = id ? list.querySelector<HTMLElement>(`li[data-post="${CSS.escape(id)}"]`) : null;
    if (!id || !li || li.querySelector(".hide-form")) return;
    li.insertAdjacentHTML("beforeend", `<form class="hide-form" aria-label="Hide from group"><input name="reason" aria-label="Reason" placeholder="Reason" maxlength="500" required autocomplete="off" /><button type="submit" class="btn">Hide</button></form>`);
    const f = li.querySelector<HTMLFormElement>(".hide-form")!;
    (f.elements.namedItem("reason") as HTMLElement).focus();
    f.addEventListener("submit", (ev) => {
      ev.preventDefault();
      void api(`/groups/${encodeURIComponent(groupId)}/posts/${encodeURIComponent(id)}/hide`, "POST", { reason: (f.elements.namedItem("reason") as HTMLInputElement).value.trim() }).then(async (res) => { if (res?.ok) { toast("Hidden from the group"); await load(); } else status.textContent = await errorOf(res); });
    });
  });
  void load();
}

interface LogRow { id: string; actor_handle: string | null; actor_id: string; action: string; target_id: string; note: string; at: string }
/** Owners and moderators: the audit log of what was done in the group, newest first, with Load older. */
export function openLog(groupId: string): void {
  const { root, status } = sheet("Group log", `<ul class="member-list log-list" aria-label="Log entries"></ul><button type="button" class="btn ghost more" hidden>Load older</button>`);
  const list = root.querySelector<HTMLElement>(".log-list")!;
  const more = root.querySelector<HTMLButtonElement>(".more")!;
  let before: string | null = null;
  const load = async () => {
    const res = await api(`/groups/${encodeURIComponent(groupId)}/log?limit=50${before ? `&before=${encodeURIComponent(before)}` : ""}`);
    const data = res?.ok ? ((await res.json()) as { log: LogRow[]; next_before: string | null }) : null;
    if (!data) { status.textContent = "Could not load the log"; return; }
    list.insertAdjacentHTML("beforeend", data.log.map((l) => `<li data-log="${esc(l.id)}"><span>${esc(l.at.slice(0, 16).replace("T", " "))}</span> <strong>${esc(l.action.replace(/_/g, " "))}</strong> <span>@${esc(l.actor_handle ?? l.actor_id)} on ${esc(l.target_id || "the group")}${l.note ? `: ${esc(l.note)}` : ""}</span></li>`).join(""));
    if (list.children.length === 0) list.innerHTML = `<li>Nothing logged yet</li>`;
    before = data.next_before;
    more.hidden = !before;
  };
  more.addEventListener("click", () => void load());
  void load();
}

interface Limits { posts_today: number; posts_cap: number; member_posts_cap: number; members: number; members_cap: number; invites_active: number; invites_cap: number }
export interface GroupInfo { id: string; name: string; my_role: string | null; home_world: { id: string; title: string } | null; home_post_id: string | null; rules: string; limits?: Limits }
/** Group-only parts of the profile (/u/<id> and /g/<id>): the home world card, the owner and moderator tools, and the invite-link Join sheet. `reload` redraws the page after a change. */
export function mountGroupExtras(host: HTMLElement, g: GroupInfo, signedIn: boolean, reload: () => void): void {
  const box = host.querySelector<HTMLElement>(".about-group");
  if (!box) return;
  const manage = g.my_role === "owner" || g.my_role === "moderator";
  box.insertAdjacentHTML("beforeend", `${g.home_world ? `<p class="home-world"><a class="btn home-card" href="/p/${encodeURIComponent(g.home_world.id)}" aria-label="Open home world"><span class="home-title"></span></a></p>` : ""}
    ${g.my_role ? `<p class="handle member-state">You are ${g.my_role === "owner" ? "the owner" : g.my_role === "moderator" ? "a moderator" : "a member"}</p>` : ""}
    ${manage ? `<p class="handle group-tools"><button type="button" class="btn ghost invite-open" aria-label="Invite people">Invite</button> <button type="button" class="btn ghost home-open" aria-label="Set home world">Set home world</button> <button type="button" class="btn ghost rules-open" aria-label="Edit rules">Edit rules</button> <button type="button" class="btn ghost moderate-open" aria-label="Moderate posts">Moderate posts</button> <button type="button" class="btn ghost log-open" aria-label="Group log">Group log</button></p>
      ${g.limits ? `<p class="handle group-limits" aria-label="Group limits">Uploads today ${g.limits.posts_today}/${g.limits.posts_cap} (up to ${g.limits.member_posts_cap} each) · Members ${g.limits.members}/${g.limits.members_cap} · Live invites ${g.limits.invites_active}/${g.limits.invites_cap}</p>` : ""}` : ""}`);
  const title = box.querySelector<HTMLElement>(".home-title");
  if (title) title.textContent = `Home world: ${g.home_world!.title}`;
  box.querySelector(".invite-open")?.addEventListener("click", () => openInvite(g.id));
  box.querySelector(".home-open")?.addEventListener("click", () => openHome(g.id, g.home_post_id, reload));
  box.querySelector(".rules-open")?.addEventListener("click", () => openRules(g.id, g.rules, reload));
  box.querySelector(".moderate-open")?.addEventListener("click", () => openModerate(g.id));
  box.querySelector(".log-open")?.addEventListener("click", () => openLog(g.id));
  const token = /^#invite=([\w-]{10,200})$/.exec(location.hash)?.[1];
  if (token && !g.my_role) openJoin({ id: g.id, name: g.name }, token, signedIn, reload);
  else if (token) history.replaceState(history.state, "", `${location.pathname}${location.search}`); // already a member: nothing to confirm
}
