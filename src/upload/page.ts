import "../styles/pages.css";
import { importFromLink, UploadError, uploadFile } from "./client";
import { libraryFieldset, wireLibrary } from "../library/choice";
import { uploadMode } from "./mode";
import { formatBytes, kindForFile, reasonFor } from "./reasons";

export const LICENSES: [string, string][] = [
  ["CC0-1.0", "CC0 (public domain)"],
  ["CC-BY-4.0", "CC BY (credit me)"],
  ["CC-BY-SA-4.0", "CC BY-SA"],
  ["CC-BY-NC-4.0", "CC BY-NC"],
  ["ARR", "All rights reserved"],
];

/** The session cookie (set at /login) identifies you; writes carry x-trigram-csrf. A developer can still set localStorage "trigram.devUser" against a DEV_AUTH server. */
let humanToken = "";
let resetHuman: (() => void) | null = null;
const authHeaders = (): Record<string, string> => {
  const dev = localStorage.getItem("trigram.devUser");
  return { "x-trigram-csrf": "1", ...(dev ? { "x-dev-user": dev } : {}), ...(humanToken ? { "x-turnstile-token": humanToken } : {}) };
};

async function createDraft(body: object): Promise<string> {
  const res = await fetch("/api/v1/posts", { method: "POST", headers: { "content-type": "application/json", ...authHeaders() }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as { id?: string; error?: { code?: string } };
  if (!res.ok || !json.id) throw new UploadError(json.error?.code ?? "network", json.error?.code ?? "failed");
  return json.id;
}

/** The New post form: pick a file, name it, choose a licence, send it with a progress bar and plain-words errors. */
export function mountUpload(host: HTMLElement): void {
  host.classList.add("compose");
  host.innerHTML = `
    <form class="composer" novalidate>
      <h1>New post</h1>
      <label class="drop">
        <input type="file" name="file" accept=".glb,.ply,.spz,.splat" />
        <span class="drop-title">Choose a file</span>
        <span class="drop-hint">.glb, .ply, .spz, .splat · up to 100 MB</span>
      </label>
      <label class="link">Or paste a link to a file<input name="link" type="url" inputmode="url" placeholder="https://…/world.spz" autocomplete="off" /></label>
      <div class="fields" hidden>
        <label>Title<input name="title" maxlength="120" autocomplete="off" required /></label>
        <label>Licence<select name="license">${LICENSES.map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}</select></label>
        <label class="check"><input type="checkbox" name="download" /> Let people download it</label>
        ${libraryFieldset()}
      </div>
      <div class="human"></div>
      <progress class="meter" max="100" value="0" hidden></progress>
      <p class="status" role="status"></p>
      <div class="composer-actions"><button type="submit" class="btn pill" disabled>Post</button></div>
    </form>`;
  const form = host.querySelector<HTMLFormElement>("form")!;
  const file = form.elements.namedItem("file") as HTMLInputElement;
  const title = form.elements.namedItem("title") as HTMLInputElement;
  const license = form.elements.namedItem("license") as HTMLSelectElement;
  license.value = "CC-BY-4.0"; // ADR-0014 #2: the library default is selected, credit required
  const download = form.elements.namedItem("download") as HTMLInputElement;
  const fields = form.querySelector<HTMLElement>(".fields")!;
  const meter = form.querySelector<HTMLProgressElement>(".meter")!;
  const status = form.querySelector<HTMLElement>(".status")!;
  const submit = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const link = form.elements.namedItem("link") as HTMLInputElement;
  const kindNow = () => kindForFile(file.files?.[0]?.name ?? link.value.trim().split("?")[0]!);
  const libraryChoice = wireLibrary(form, kindNow, () => license.value);
  const syncLibrary = () => license.dispatchEvent(new Event("change"));
  const wantLink = () => { if (uploadMode(location.search, location.hash) === "link") link.focus(); }; // Create > Import from a link, or /upload#link
  window.addEventListener("trigram:upload-mode", wantLink);
  wantLink();
  const dropTitle = form.querySelector<HTMLElement>(".drop-title")!;
  const dropHint = form.querySelector<HTMLElement>(".drop-hint")!;

  void import("./turnstile").then((m) => m.mountTurnstile(form.querySelector<HTMLElement>(".human")!, (t) => (humanToken = t))).then((r) => (resetHuman = r), () => undefined); // the form works without the widget
  const say = (text: string, tone: "" | "error" | "ok" = "") => {
    status.textContent = text;
    status.dataset.tone = tone;
  };
  const ready = () => (submit.disabled = (!file.files?.[0] && !link.value.trim()) || title.value.trim() === "");

  file.addEventListener("change", () => {
    const f = file.files?.[0];
    fields.hidden = !f;
    say("");
    if (!f) return;
    syncLibrary();
    dropTitle.textContent = f.name;
    dropHint.textContent = `${formatBytes(f.size)} · ${kindForFile(f.name) === "asset" ? "3D asset" : "World"}`;
    if (!title.value) title.value = f.name.replace(/\.[^.]+$/, "");
    ready();
  });
  title.addEventListener("input", ready);
  link.addEventListener("input", () => {
    const has = link.value.trim() !== "";
    fields.hidden = !has && !file.files?.[0];
    syncLibrary();
    if (has && !title.value) title.value = decodeURIComponent(link.value.split("?")[0]!.split("/").pop() ?? "").replace(/\.[^.]+$/, "");
    ready();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = file.files?.[0];
    const url = link.value.trim();
    if ((!f && !url) || submit.disabled) return;
    submit.disabled = true;
    meter.hidden = false;
    meter.value = 0;
    say("Uploading…");
    try {
      const postId = await createDraft({ kind: kindForFile(f?.name ?? url.split("?")[0]!), title: title.value.trim(), license: license.value, download_allowed: download.checked, ...(libraryChoice() ? { library: libraryChoice() } : {}) });
      if (f) {
        await uploadFile(postId, f, (sent, total) => {
          meter.value = Math.round((sent / total) * 100);
          say(`Uploading… ${formatBytes(sent)} of ${formatBytes(total)}`);
        }, authHeaders());
      } else {
        meter.removeAttribute("value"); // size unknown until the server has fetched it: an indeterminate bar
        say("Fetching your file…");
        await importFromLink(postId, url, authHeaders());
      }
      meter.value = 100;
      say("Uploaded. It will appear in the feed when it's ready.", "ok");
      window.dispatchEvent(new CustomEvent("trigram:toast", { detail: "Uploaded" }));
    } catch (err) {
      meter.hidden = true;
      resetHuman?.(); // a Turnstile token works once
      say(err instanceof UploadError ? reasonFor(err.code, err.message) : reasonFor("network"), "error");
      submit.disabled = false;
    }
  });
}
