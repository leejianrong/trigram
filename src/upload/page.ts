import { UploadError, uploadFile } from "./client";
import { formatBytes, kindForFile, reasonFor } from "./reasons";

const LICENSES: [string, string][] = [
  ["CC0-1.0", "CC0 (public domain)"],
  ["CC-BY-4.0", "CC BY (credit me)"],
  ["CC-BY-SA-4.0", "CC BY-SA"],
  ["CC-BY-NC-4.0", "CC BY-NC"],
  ["ARR", "All rights reserved"],
];

/** Until accounts exist, a developer can set localStorage "trigram.devUser" to act as that user against a dev server. */
const authHeaders = (): Record<string, string> => {
  const dev = localStorage.getItem("trigram.devUser");
  return dev ? { "x-dev-user": dev } : {};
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
      <div class="fields" hidden>
        <label>Title<input name="title" maxlength="120" autocomplete="off" required /></label>
        <label>Licence<select name="license">${LICENSES.map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}</select></label>
        <label class="check"><input type="checkbox" name="download" /> Let people download it</label>
      </div>
      <progress class="meter" max="100" value="0" hidden></progress>
      <p class="status" role="status"></p>
      <div class="composer-actions"><button type="submit" class="btn pill" disabled>Post</button></div>
    </form>`;
  const form = host.querySelector<HTMLFormElement>("form")!;
  const file = form.elements.namedItem("file") as HTMLInputElement;
  const title = form.elements.namedItem("title") as HTMLInputElement;
  const license = form.elements.namedItem("license") as HTMLSelectElement;
  const download = form.elements.namedItem("download") as HTMLInputElement;
  const fields = form.querySelector<HTMLElement>(".fields")!;
  const meter = form.querySelector<HTMLProgressElement>(".meter")!;
  const status = form.querySelector<HTMLElement>(".status")!;
  const submit = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const dropTitle = form.querySelector<HTMLElement>(".drop-title")!;
  const dropHint = form.querySelector<HTMLElement>(".drop-hint")!;

  const say = (text: string, tone: "" | "error" | "ok" = "") => {
    status.textContent = text;
    status.dataset.tone = tone;
  };
  const ready = () => (submit.disabled = !file.files?.[0] || title.value.trim() === "");

  file.addEventListener("change", () => {
    const f = file.files?.[0];
    fields.hidden = !f;
    say("");
    if (!f) return;
    dropTitle.textContent = f.name;
    dropHint.textContent = `${formatBytes(f.size)} · ${kindForFile(f.name) === "asset" ? "3D asset" : "World"}`;
    if (!title.value) title.value = f.name.replace(/\.[^.]+$/, "");
    ready();
  });
  title.addEventListener("input", ready);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = file.files?.[0];
    if (!f || submit.disabled) return;
    submit.disabled = true;
    meter.hidden = false;
    meter.value = 0;
    say("Uploading…");
    try {
      const postId = await createDraft({ kind: kindForFile(f.name), title: title.value.trim(), license: license.value, download_allowed: download.checked });
      await uploadFile(postId, f, (sent, total) => {
        meter.value = Math.round((sent / total) * 100);
        say(`Uploading… ${formatBytes(sent)} of ${formatBytes(total)}`);
      }, authHeaders());
      meter.value = 100;
      say("Uploaded. It will appear in the feed when it's ready.", "ok");
      window.dispatchEvent(new CustomEvent("trigram:toast", { detail: "Uploaded" }));
    } catch (err) {
      meter.hidden = true;
      say(reasonFor(err instanceof UploadError ? err.code : "network"), "error");
      submit.disabled = false;
    }
  });
}
