// Contributing to a stateful world from the studio (TRI-111, `/studio?world=<postId>`, docs/stateful-worlds.md): what the person edits is diffed into world ops and sent as events,
// and the server's state is polled every POLL_MS. Fetch is injected so this is unit-tested without a network. No realtime: a poll with nothing new is a 304.
import { apiHeaders } from "../auth/headers";
import { applyOp, diffScenes } from "../../worker/validate/worldEvents";
import { normalise, type Scene } from "./model";

export const POLL_MS = 15_000;
type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
export interface SyncHandlers {
  /** The world changed on the server (someone else's event, a revert, or our own change was refused): show this scene. */
  remote(scene: Scene): void;
  /** Words for the person: `warn` for a refused change. */
  say(message: string, tone: "info" | "warn"): void;
}

export class WorldSync {
  scene: Scene | null = null;
  head = 0;
  private etag: string | null = null;
  private timer = 0;
  private pushing: Promise<void> | null = null;
  private dirty: Scene | null = null;
  private mine = new Set<number>();

  constructor(private id: string, private h: SyncHandlers, private f: Fetch = (u, i) => fetch(u, i), private headers: () => Record<string, string> = apiHeaders) {}

  private req(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    return this.f(`/api/v1/posts/${encodeURIComponent(this.id)}/world${path}`, { method, credentials: "include", headers: { ...this.headers(), ...extra, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  }

  /** Fetches the folded state. Throws an Error with the server's words when the world cannot be opened. */
  async load(): Promise<Scene> {
    const r = await this.req("GET", "/state");
    const d = (await r.json().catch(() => null)) as { head?: number; scene?: unknown; error?: { message?: string } } | null;
    if (!r.ok || !d?.scene) throw new Error(d?.error?.message ?? "Could not open this world.");
    this.scene = normalise(d.scene);
    this.head = d.head ?? 0;
    this.etag = r.headers.get("etag");
    this.mine.clear();
    return this.scene;
  }

  /** The person's scene changed: send the difference from what the server has, one event per op. Calls coalesce; the newest scene wins. */
  change(next: Scene): Promise<void> {
    this.dirty = next;
    this.pushing ??= this.drain().finally(() => { this.pushing = null; });
    return this.pushing;
  }

  private async drain(): Promise<void> {
    while (this.dirty && this.scene) {
      const want = this.dirty;
      this.dirty = null;
      for (const op of diffScenes(this.scene, want)) {
        const r = await this.req("POST", "/events", { op }).catch(() => null);
        const d = (await r?.json().catch(() => null)) as { seq?: number; head?: number; error?: { message?: string; code?: string } } | null;
        if (r?.ok && d?.seq !== undefined) {
          this.scene = applyOp(this.scene, op);
          this.mine.add(d.seq);
          continue;
        }
        this.dirty = null;
        this.h.say(r ? (d?.error?.message ?? "That change was not accepted.") : "Could not reach the server. Your last change was not sent.", "warn");
        await this.pull(true); // show what the world really looks like now
        return;
      }
    }
  }

  /** One poll: `after=<head>` with the validator. Nothing new is a 304. New events (not all ours) refetch the folded state and hand it to the page. */
  async poll(): Promise<void> {
    if (this.pushing || !this.scene) return;
    const r = await this.req("GET", `/events?after=${this.head}`, undefined, this.etag ? { "if-none-match": this.etag } : {}).catch(() => null);
    if (!r || r.status === 304 || !r.ok) return;
    const d = (await r.json().catch(() => null)) as { head?: number; events?: { seq: number }[] } | null;
    if (!d?.events?.length) return;
    if (d.events.every((e) => this.mine.has(e.seq))) { this.head = d.head ?? this.head; this.etag = r.headers.get("etag"); return; }
    await this.pull(false);
  }

  private async pull(force: boolean): Promise<void> {
    const before = this.scene;
    try {
      const s = await this.load();
      if (force || JSON.stringify(s) !== JSON.stringify(before)) this.h.remote(s);
    } catch { /* the next poll tries again */ }
  }

  /** Polls while the tab is visible. Returns a stop function. */
  start(active: () => boolean = () => !document.hidden): () => void {
    this.timer = window.setInterval(() => { if (active()) void this.poll(); }, POLL_MS);
    return () => clearInterval(this.timer);
  }
}
