import "../styles/pages.css";
import { parseTags } from "../feed/tags";
import { LICENSES } from "../upload/page";
import { aiBadge } from "../ui/badge";
import { libraryFieldset, wireLibrary } from "../library/choice";
import { apiHeaders } from "../auth/headers";

export interface EditablePost { id: string; title: string; description: string; tags: string[]; license: string; download_allowed: boolean; version: number; kind?: "asset" | "world"; remix_enabled?: boolean; library?: { add: boolean; in_feed: boolean }; status?: string; publish_at?: string | null }

/** The edit form, drawn in place of the grid. Save sends the version you opened; if the post changed meanwhile the fresh copy is loaded into the form and you save again. */
export function openEditor(host: HTMLElement, post: EditablePost, authorKind: string, done: (saved: EditablePost | null) => void): void {
  let cur = post;
  host.innerHTML = `
    <form class="composer editor" novalidate>
      <h1>Edit post ${aiBadge(authorKind)}</h1>
      <label>Title<input name="title" maxlength="120" autocomplete="off" required /></label>
      <label>Description<textarea name="description" rows="4" maxlength="2000"></textarea></label>
      <label>Tags<input name="tags" autocomplete="off" placeholder="#lowpoly #cozy" /></label>
      <label>Licence<select name="license">${LICENSES.map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}</select></label>
      <label class="check"><input type="checkbox" name="download" /> Let people download it</label>
      ${libraryFieldset()}
      <label class="check remix-opt" hidden><input type="checkbox" name="remix" /> Allow remixes</label>
      <p class="hint remix-hint" hidden>Others can copy this world into their own studio and publish a remix; every ancestor stays credited. Remixing also needs a licence that allows it (CC0, CC-BY or CC-BY-SA): with NC or All rights reserved this switch has no effect. A remix of a CC-BY-SA world stays CC-BY-SA.</p>
      <p class="hint">Turning download off hides the button and blocks the download link, but it is not copy protection: anyone who can view a 3D model in their browser can capture it (no DRM).</p>
      <div class="sched" hidden></div>
      <p class="status" role="status"></p>
      <div class="composer-actions"><button type="button" class="btn pill secondary cancel">Cancel</button><button type="submit" class="btn pill">Save</button></div>
    </form>`;
  const form = host.querySelector<HTMLFormElement>("form")!;
  const f = (n: string) => form.elements.namedItem(n) as HTMLInputElement;
  const status = form.querySelector<HTMLElement>(".status")!;
  const submit = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const say = (t: string, tone = "") => ((status.textContent = t), (status.dataset.tone = tone));
  const fill = (p: EditablePost) => {
    cur = p;
    f("title").value = p.title;
    f("description").value = p.description;
    f("tags").value = p.tags.map((t) => `#${t}`).join(" ");
    f("license").value = p.license;
    f("download").checked = p.download_allowed;
    f("remix").checked = p.remix_enabled !== false;
  };
  if (post.kind === "world") for (const el of form.querySelectorAll<HTMLElement>(".remix-opt, .remix-hint")) el.hidden = false;
  const libraryChoice = wireLibrary(form, () => cur.kind ?? "", () => f("license").value, post.library);
  fill(post);
  f("title").focus();
  let scheduled = false; // the schedule saves on its own; Cancel then still hands back the new time
  if (post.status === "draft") void import("./schedule").then((m) => m.mountScheduleControl(form.querySelector<HTMLElement>(".sched")!, post, authorKind, (at) => { scheduled = true; cur = { ...cur, publish_at: at }; }));
  form.querySelector(".cancel")!.addEventListener("click", () => done(scheduled ? cur : null));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!f("title").value.trim()) return say("Give it a title", "error");
    submit.disabled = true;
    say("Saving…");
    const body = { version: cur.version, title: f("title").value, description: f("description").value, tags: parseTags(f("tags").value), license: f("license").value, download_allowed: f("download").checked, ...(cur.kind === "world" ? { remix_allowed: f("remix").checked } : {}), ...(libraryChoice() ? { library: libraryChoice() } : {}) };
    const res = await fetch(`/api/v1/posts/${encodeURIComponent(cur.id)}`, { method: "PATCH", headers: { "content-type": "application/json", ...apiHeaders() }, body: JSON.stringify(body) }).catch(() => null);
    const json = (await res?.json().catch(() => null)) as (EditablePost & { error?: { code: string; message: string; current?: EditablePost } }) | null;
    if (res?.ok && json) {
      window.dispatchEvent(new CustomEvent("trigram:toast", { detail: "Saved" }));
      return done({ ...json, ...(scheduled ? { publish_at: cur.publish_at } : {}) });
    }
    submit.disabled = false;
    if (json?.error?.code === "stale_version" && json.error.current) {
      fill(json.error.current);
      say("This post changed somewhere else. We loaded the latest; check it and save again.", "error");
    } else say(json?.error?.message ?? "Could not reach the server. Try again.", "error");
  });
}
