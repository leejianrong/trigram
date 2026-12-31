// Fetches each distinct asset once (info + file link in one library call, then the glb) and keeps it in memory. Never fetched twice per session: the library limits fetches per hour and day.
import type { AssetInfo } from "./model";
import { assetKey } from "./model";
import type { ApiError, StudioApi } from "./api";
import type { Object3D } from "three";

export interface Parser { parseAsync(buf: ArrayBuffer, path: string): Promise<{ scene: Object3D }> }

export class AssetLoader {
  private infos = new Map<string, Promise<{ info: AssetInfo; glbUrl: string }>>();
  private templates = new Map<string, Promise<Object3D>>();
  private active = 0;
  private queue: (() => void)[] = [];
  constructor(private api: StudioApi, private parser: Parser, private getBytes: (url: string) => Promise<ArrayBuffer> = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`file ${r.status}`); return r.arrayBuffer(); }, private limit = 3) {}

  /** At most `limit` library calls or file downloads at once: a draft with 40 assets must not burst the rate limit. */
  private slot<T>(job: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const run = () => { this.active++; job().then(resolve, reject).finally(() => { this.active--; this.queue.shift()?.(); }); };
      if (this.active < this.limit) run(); else this.queue.push(run);
    });
  }
  private detail(id: string, version: number) {
    const k = assetKey({ id, version });
    let p = this.infos.get(k);
    if (!p) {
      p = this.slot(() => this.api.asset(id, version));
      this.infos.set(k, p);
      p.catch(() => this.infos.delete(k)); // a failed one can be retried (a 429 passes)
    }
    return p;
  }
  /** Footprint and credit of an asset (one library call, shared with `template`). */
  info(id: string, version: number): Promise<AssetInfo> { return this.detail(id, version).then((d) => d.info); }
  /** The parsed glb scene. Callers clone it per instance; the original stays here. */
  template(id: string, version: number): Promise<Object3D> {
    const k = assetKey({ id, version });
    let p = this.templates.get(k);
    if (!p) {
      p = this.detail(id, version).then(({ glbUrl }) => this.slot(async () => (await this.parser.parseAsync(await this.getBytes(glbUrl), "")).scene));
      this.templates.set(k, p);
      p.catch(() => this.templates.delete(k));
    }
    return p;
  }
  /** Drop what is held (the studio closed). */
  clear(): void { this.infos.clear(); this.templates.clear(); }
}
export const isRateLimit = (e: unknown): boolean => (e as ApiError | undefined)?.status === 429;
