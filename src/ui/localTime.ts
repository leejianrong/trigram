/** Local-time helpers for the scheduling UI. The API speaks UTC ISO strings; people pick local times. */
const pad = (n: number) => String(n).padStart(2, "0");
/** `YYYY-MM-DDTHH:mm` in the viewer's zone, the value format of <input type="datetime-local">. */
export const toLocalInput = (iso: string): string => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
/** A datetime-local value (local zone) as a UTC ISO string, or null when empty or invalid. */
export const fromLocalInput = (v: string): string | null => {
  const t = v ? new Date(v).getTime() : NaN;
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
/** The viewer's UTC offset right now, e.g. `UTC+08:00`. */
export const utcOffsetLabel = (d = new Date()): string => {
  const m = -d.getTimezoneOffset();
  return `UTC${m < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(m) / 60))}:${pad(Math.abs(m) % 60)}`;
};
export const localDay = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
export const localTime = (iso: string): string => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
export const localDateTime = (iso: string): string => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
