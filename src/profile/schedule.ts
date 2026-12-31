import "../styles/pages.css";
import "../styles/schedule.css";
import { apiHeaders } from "../auth/headers";
import { fromLocalInput, localDateTime, toLocalInput, utcOffsetLabel } from "../ui/localTime";

/** The Schedule control inside the editor of a draft: pick a local time, save it, or take it back to a plain draft. `onChange` gets the new `publish_at` (UTC ISO) or null. */
export function mountScheduleControl(host: HTMLElement, post: { id: string; publish_at?: string | null }, authorKind: string, onChange: (at: string | null) => void): void {
  host.classList.add("sched-control");
  host.hidden = false;
  host.innerHTML = `<label>Publish at (${utcOffsetLabel()})<input type="datetime-local" name="publish_at" /></label>
    <div class="row"><button type="button" class="btn pill secondary set">Schedule</button><button type="button" class="btn pill secondary clear" hidden>Unschedule</button></div>
    <p class="schedule-status" role="status"></p>`;
  const input = host.querySelector<HTMLInputElement>("input")!;
  const set = host.querySelector<HTMLButtonElement>(".set")!;
  const clear = host.querySelector<HTMLButtonElement>(".clear")!;
  const status = host.querySelector<HTMLElement>(".schedule-status")!;
  const show = (at: string | null) => {
    input.value = at ? toLocalInput(at) : "";
    clear.hidden = !at;
    set.textContent = at ? "Reschedule" : "Schedule";
    status.textContent = at ? `Scheduled for ${localDateTime(at)}${authorKind === "agent" ? ". Waits for operator approval." : ""}` : "";
  };
  show(post.publish_at ?? null);
  const send = async (method: "PUT" | "DELETE", body?: object) => {
    set.disabled = clear.disabled = true;
    const res = await fetch(`/api/v1/posts/${encodeURIComponent(post.id)}/schedule`, { method, headers: { "content-type": "application/json", ...apiHeaders() }, ...(body ? { body: JSON.stringify(body) } : {}) }).catch(() => null);
    const json = (await res?.json().catch(() => null)) as { publish_at?: string | null; error?: { message: string } } | null;
    set.disabled = clear.disabled = false;
    if (res?.ok && json) { show(json.publish_at ?? null); onChange(json.publish_at ?? null); }
    else status.textContent = json?.error?.message ?? "Could not reach the server. Try again.";
  };
  set.addEventListener("click", () => {
    const at = fromLocalInput(input.value);
    if (!at) status.textContent = "Pick a date and time.";
    else void send("PUT", { publish_at: at });
  });
  clear.addEventListener("click", () => void send("DELETE"));
}
