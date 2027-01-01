// The studio's calls to the API, with fetch injected so they are unit-tested without a network. Every failure is an ApiError with words a person can act on.
import { apiHeaders } from "../auth/headers";
import type { AssetInfo } from "./model";
import type { ForkedFrom } from "./remixBanner";

export class ApiError extends Error {
  constructor(readonly status: number | null, readonly code: string, message: string, readonly detail: Record<string, unknown> = {}, readonly retryAfter?: number) {
    super(message);
  }
}

/** The plain-words text for a failed response (docs/scenes.md error codes). Server text wins when it carries advice. */
export function explain(status: number | null, body: { error?: { code?: string; message?: string; suggestion?: string; unavailable?: { asset: string; reason?: string }[] } } | null, what: "save" | "publish" | "library" | "load"): string {
  const e = body?.error;
  if (status === null) return "Could not reach the server. Your work is kept on this device.";
  if (status === 401) return what === "library" ? "Sign in to use the library from the studio." : "Sign in to save your world. Until then it stays on this device.";
  if (status === 429) return what === "library" ? "The library is busy. Wait a minute, then tap Retry." : "Too many saves. The studio will try again shortly.";
  if (status === 501) return "Publishing worlds needs the home server. This deployment cannot compile them yet; your scene is saved.";
  if (status === 409) return "This version is already compiling or published. Make a change to save a new version.";
  if (status === 413) return "The scene is too big. Remove some objects.";
  if (status === 404) return what === "library" ? "This asset is no longer in the library." : "That world does not exist, or it is not yours.";
  if (e?.code === "asset_unavailable") return `Some assets were removed from the library: ${(e.unavailable ?? []).map((u) => u.asset).slice(0, 5).join(", ")}. Delete those objects and publish again.`;
  if (e?.message) return e.suggestion && !e.message.includes(e.suggestion) ? `${e.message} ${e.suggestion}` : e.message;
  return what === "publish" ? "Could not publish. Try again." : "Something went wrong. Try again.";
}

export interface Card { id: string; version: number; title: string; credit_line?: string; poster_url?: string | null; footprint: { w: number; d: number; h: number }; author?: { kind?: string }; tags?: string[] }
export const toInfo = (c: Card): AssetInfo => ({ id: c.id, version: c.version, title: c.title, footprint: c.footprint, ...(c.credit_line ? { credit: c.credit_line } : {}), ...(c.author?.kind ? { kind: c.author.kind } : {}) });
export interface Compile { status: "pending" | "ok" | "failed"; scene_version?: number; error?: { message?: string; suggestion?: string; code?: string } }

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
export class StudioApi {
  constructor(private f: Fetch = (u, i) => fetch(u, i), private headers: () => Record<string, string> = apiHeaders) {}

  private async call<T>(what: "save" | "publish" | "library" | "load", method: string, path: string, body?: unknown, keepalive = false): Promise<T> {
    let res: Response;
    try {
      res = await this.f(`/api/v1${path}`, { method, credentials: "include", keepalive, headers: { ...this.headers(), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) });
    } catch {
      throw new ApiError(null, "offline", explain(null, null, what));
    }
    const json = (await res.json().catch(() => null)) as (T & { error?: { code?: string } }) | null;
    if (!res.ok) throw new ApiError(res.status, json?.error?.code ?? "error", explain(res.status, json, what), (json?.error ?? {}) as Record<string, unknown>, Number(res.headers.get("retry-after")) || undefined);
    return json as T;
  }

  /** Signed in? GET /me: 200 yes, anything else no (a network error is "no" too: the studio then works locally). */
  async signedIn(): Promise<boolean> {
    try {
      const r = await this.f("/api/v1/me", { credentials: "include", headers: this.headers() });
      return r.ok && !!((await r.json().catch(() => null)) as { id?: string } | null)?.id; // a 200 that is not the API (an SPA fallback) is not a session
    } catch { return false; }
  }
  async createWorld(title: string): Promise<string> {
    return (await this.call<{ id: string }>("save", "POST", "/posts", { kind: "world", title: title || "Untitled world", license: "CC-BY-4.0" })).id;
  }
  async saveScene(id: string, wire: string, keepalive = false): Promise<{ version: number }> {
    return this.call("save", "PUT", `/posts/${encodeURIComponent(id)}/scene`, wire, keepalive);
  }
  async loadScene(id: string): Promise<{ version: number; scene: unknown }> {
    return this.call("load", "GET", `/posts/${encodeURIComponent(id)}/scene`);
  }
  async publish(id: string, version: number): Promise<Compile> {
    return (await this.call<{ compile: Compile }>("publish", "POST", `/posts/${encodeURIComponent(id)}/publish-scene`, { version })).compile;
  }
  async compileStatus(id: string): Promise<Compile | null> {
    return (await this.call<{ compile?: Compile }>("load", "GET", `/posts/${encodeURIComponent(id)}`)).compile ?? null;
  }
  /** The world this draft was remixed from, or null (not a remix, or the call failed: the banner is a courtesy, never a blocker). */
  async forkedFrom(id: string): Promise<ForkedFrom | null> {
    try { return (await this.call<{ remix?: { forked_from?: ForkedFrom | null } }>("load", "GET", `/posts/${encodeURIComponent(id)}`)).remix?.forked_from ?? null; } catch { return null; }
  }
  /** HTTP status of GET /assets/:id/doc (200: has a source document and shares it, 404 uploaded as a file, 403 not shared), null when the call fails. The body is not read. */
  async docStatus(assetId: string): Promise<number | null> {
    try { return (await this.f(`/api/v1/assets/${encodeURIComponent(assetId)}/doc`, { credentials: "include", headers: this.headers() })).status; } catch { return null; }
  }
  async library(query: string): Promise<{ assets: Card[]; next: string | null }> {
    return this.call("library", "GET", `/library${query}`);
  }
  /** One call gives the footprint and the file link; it counts as one fetch of that asset against the library limits (docs/library.md). */
  async asset(id: string, version: number): Promise<{ info: AssetInfo; glbUrl: string }> {
    const a = await this.call<Card & { glb_url: string }>("library", "GET", `/library/${encodeURIComponent(id)}/versions/${version}`);
    return { info: toInfo(a), glbUrl: a.glb_url };
  }
}
