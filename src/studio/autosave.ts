// Autosave: a debounced, rate-limited writer with a status, plus a local copy for crash recovery. Timers and storage are injected/global so fake timers drive it in tests.
export type SaveStatus = "idle" | "saving" | "saved" | "offline" | "local";

export interface AutosaveOptions {
  /** Persist `doc` (a JSON string). Resolves when stored; rejects to retry later. */
  save: (doc: string) => Promise<unknown>;
  onStatus: (s: SaveStatus, detail?: string) => void;
  /** Quiet time after the last change before saving. */
  delay?: number;
  /** Never start two saves closer than this: the API allows 60 writes a minute (docs/api.md). */
  minGap?: number;
  now?: () => number;
}

export class Autosaver {
  private timer = 0;
  private saved: string | null = null;
  private pending: string | null = null;
  private busy = false;
  private lastStart = -Infinity;
  private failures = 0;
  private readonly delay: number;
  private readonly minGap: number;
  private readonly now: () => number;
  constructor(private o: AutosaveOptions) {
    this.delay = o.delay ?? 3000;
    this.minGap = o.minGap ?? 3000;
    this.now = o.now ?? Date.now;
  }

  /** Mark `doc` as what the server already has (after a load), so it is not saved again. */
  markSaved(doc: string): void { this.saved = doc; }
  get dirty(): boolean { return this.pending !== null || this.busy; }

  /** The document changed. Identical to what is saved: nothing happens. */
  change(doc: string): void {
    if (doc === this.saved && !this.busy) { this.pending = null; clearTimeout(this.timer); return; }
    this.pending = doc;
    this.schedule(this.delay);
  }

  private schedule(ms: number): void {
    clearTimeout(this.timer);
    const wait = Math.max(ms, this.lastStart + this.minGap - this.now());
    this.timer = window.setTimeout(() => void this.run(), wait);
  }

  private async run(): Promise<void> {
    if (this.busy) return; // finish() reschedules if something changed meanwhile
    const doc = this.pending;
    if (doc === null || doc === this.saved) { this.pending = null; return; }
    this.busy = true;
    this.lastStart = this.now();
    this.o.onStatus("saving");
    try {
      await this.o.save(doc);
      this.saved = doc;
      this.failures = 0;
      if (this.pending === doc) this.pending = null;
      this.busy = false;
      this.o.onStatus(this.pending === null ? "saved" : "saving");
      if (this.pending !== null) this.schedule(this.delay);
    } catch (e) {
      this.busy = false;
      this.failures++;
      this.o.onStatus("offline", e instanceof Error ? e.message : undefined);
      this.schedule(Math.min(60_000, 5000 * 2 ** (this.failures - 1))); // 5 s, 10 s, 20 s ... 60 s
    }
  }

  /** Save now (a Publish press): resolves when nothing is pending. Throws if the save fails. */
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    while (this.busy) await new Promise((r) => setTimeout(r, 50));
    if (this.pending === null || this.pending === this.saved) { this.pending = null; return; }
    const doc = this.pending;
    this.busy = true;
    this.lastStart = this.now();
    this.o.onStatus("saving");
    try {
      await this.o.save(doc);
      this.saved = doc;
      if (this.pending === doc) this.pending = null;
      this.failures = 0;
      this.o.onStatus("saved");
    } catch (e) {
      this.o.onStatus("offline", e instanceof Error ? e.message : undefined);
      this.schedule(5000);
      throw e;
    } finally { this.busy = false; }
  }

  /** The page is going away: hand the pending document to `send` (a keepalive request) instead of waiting for the timer. */
  flushNow(send: (doc: string) => void): void {
    clearTimeout(this.timer);
    if (this.pending !== null && this.pending !== this.saved && !this.busy) send(this.pending);
  }
  stop(): void { clearTimeout(this.timer); }
}

/** The on-device copy. One key per post (or `local` for an unsaved world); small JSON in localStorage. `synced` says the server has this exact text. */
export interface LocalDraft { doc: string; savedAt: number; synced: boolean; postId?: string }
const KEY = (id: string) => `trigram.studio.draft.${id}`;
export const LAST_KEY = "trigram.studio.last";
export function readDraft(id: string, store: Pick<Storage, "getItem"> = localStorage): LocalDraft | null {
  try {
    const d = JSON.parse(store.getItem(KEY(id)) ?? "null") as LocalDraft | null;
    return d && typeof d.doc === "string" ? d : null;
  } catch { return null; }
}
export function writeDraft(id: string, d: LocalDraft, store: Pick<Storage, "setItem"> = localStorage): void {
  try { store.setItem(KEY(id), JSON.stringify(d)); } catch { /* storage full or blocked: the server copy still exists */ }
}
export function moveDraft(from: string, to: string, store: Pick<Storage, "getItem" | "setItem" | "removeItem"> = localStorage): void {
  const d = readDraft(from, store);
  if (d) { writeDraft(to, { ...d, postId: to }, store); store.removeItem(KEY(from)); }
}
