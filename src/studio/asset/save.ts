// Saving an asset (TRI-103): the calls, in order, with fetch injected so the flow is unit-tested without a network. docs/assets.md "Flow":
// POST /posts (kind asset) when new, PUT /assets/a-<id>/doc (202), then poll GET /assets/a-<id>/doc until the compile says ok or failed.
import { apiHeaders } from "../../auth/headers";
import type { AssetDoc } from "../../../worker/validate/assetDoc";

export type SaveErrorKind = "invalid" | "optimizer" | "rate" | "auth" | "offline" | "too_big" | "forbidden" | "gone" | "other";
export class SaveError extends Error {
  constructor(readonly kind: SaveErrorKind, message: string, readonly status: number | null = null, readonly issues: { path: string; message: string }[] = [], readonly retryAfter?: number) { super(message); }
}
type Body = { error?: { code?: string; message?: string; suggestion?: string; errors?: { path: string; message: string }[] } } | null;

/** Plain words for a failed call. The server's own text wins where it carries advice. */
export function explainSave(status: number | null, body: Body): SaveError {
  const e = body?.error;
  const issues = Array.isArray(e?.errors) ? e!.errors! : [];
  if (status === null) return new SaveError("offline", "Could not reach the server. Your asset is kept on this device.");
  if (status === 401) return new SaveError("auth", "Sign in to save an asset. Until then it stays on this device.", status);
  if (status === 429) return new SaveError("rate", "Too many saves this hour. Your asset is kept here; try again later.", status, [], undefined);
  if (status === 501 || e?.code === "not_supported") return new SaveError("optimizer", "Saving needs the optimizer, which this deployment does not have yet. Your asset is kept on this device.", status);
  if (status === 413 || e?.code === "file_too_large") return new SaveError("too_big", "The asset is too big to save. Remove some parts.", status);
  if (e?.code === "asset_doc_invalid" || status === 422) return new SaveError("invalid", issues.length ? `The server found ${issues.length} problem${issues.length === 1 ? "" : "s"} with the asset.` : e?.message ?? "The server refused this asset.", status, issues);
  if (status === 403) return new SaveError("forbidden", e?.message ?? "You cannot save here.", status);
  if (status === 404 || status === 410) return new SaveError("gone", e?.message ?? "That asset does not exist, or it is not yours.", status);
  return new SaveError("other", e?.message ? (e.suggestion ? `${e.message} ${e.suggestion}` : e.message) : "Something went wrong. Try again.", status);
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
export interface DocStatus { asset_id: string; version: number; asset_version?: number | null; status?: "pending" | "ok" | "failed"; doc: AssetDoc; error?: { code?: string; message?: string; suggestion?: string } }
export interface Put { asset_id: string; post_id: string; version: number; derived?: boolean }

export class AssetApi {
  constructor(private f: Fetch = (u, i) => fetch(u, i), private headers: () => Record<string, string> = apiHeaders) {}
  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.f(`/api/v1${path}`, { method, credentials: "include", headers: { ...this.headers(), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    } catch { throw explainSave(null, null); }
    const json = (await res.json().catch(() => null)) as (T & Body) | null;
    if (!res.ok) { const e = explainSave(res.status, json); throw Object.assign(e, { retryAfter: Number(res.headers.get("retry-after")) || undefined }); }
    return json as T;
  }
  async signedIn(): Promise<string | null> {
    try {
      const r = await this.f("/api/v1/me", { credentials: "include", headers: this.headers() });
      return r.ok ? (((await r.json().catch(() => null)) as { id?: string } | null)?.id ?? null) : null;
    } catch { return null; }
  }
  async createPost(title: string, license: string): Promise<string> { return (await this.call<{ id: string }>("POST", "/posts", { kind: "asset", title: title || "Untitled asset", license })).id; }
  put(assetId: string, doc: AssetDoc): Promise<Put> { return this.call("PUT", `/assets/${encodeURIComponent(assetId)}/doc`, doc); }
  get(assetId: string): Promise<DocStatus> { return this.call("GET", `/assets/${encodeURIComponent(assetId)}/doc`); }
  /** Whether the caller may edit the post in place: the API's `can_edit` (the owner, or a member of the owning group who may edit it). False when unknown: the page then assumes a copy and the PUT answer corrects it. */
  async canEdit(postId: string): Promise<boolean> {
    try { return (await this.call<{ can_edit?: boolean }>("GET", `/posts/${encodeURIComponent(postId)}`)).can_edit === true; } catch { return false; }
  }
}

export const assetIdOf = (postId: string): string => `a-${postId}`;
export const postIdOf = (assetId: string): string => assetId.replace(/^a-/, "");
/** /studio/asset/<post id> opens that asset; /studio/asset starts a new one; anything else is not this page. */
export function assetRoute(pathname: string): { page: true; postId: string | null } | { page: false } {
  const m = /^\/studio\/asset(?:\/([^/]+))?\/?$/.exec(pathname);
  return m ? { page: true, postId: m[1] ? decodeURIComponent(m[1]) : null } : { page: false };
}

export type Stage = "creating" | "saving" | "compiling";
export type Outcome = { status: "ok"; assetId: string; postId: string; assetVersion: number | null; derived: boolean } | { status: "failed"; assetId: string; postId: string; derived: boolean; message: string } | { status: "timeout" | "cancelled"; assetId: string; postId: string; derived: boolean };
export interface SaveOptions {
  api: AssetApi;
  doc: AssetDoc;
  /** The existing post, or null to create one first. */
  postId: string | null;
  licence: string;
  onStage?: (s: Stage) => void;
  /** Called as soon as a post exists, so a later failure does not lose it (a retry saves to the same post). */
  onPost?: (postId: string) => void;
  signal?: AbortSignal;
  /** Polling: every `intervalMs`, for at most `maxMs`. */
  intervalMs?: number;
  maxMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export async function saveAsset(o: SaveOptions): Promise<Outcome> {
  const sleep = o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  let postId = o.postId;
  if (!postId) { o.onStage?.("creating"); postId = await o.api.createPost(o.doc.name, o.licence); o.onPost?.(postId); }
  o.onStage?.("saving");
  const put = await o.api.put(assetIdOf(postId), o.doc);
  if (put.post_id !== postId) { postId = put.post_id; o.onPost?.(postId); } // someone else's asset: the server made a new one for you
  const derived = !!put.derived, assetId = put.asset_id;
  o.onStage?.("compiling");
  const start = now(), every = o.intervalMs ?? 2000, max = o.maxMs ?? 120_000;
  while (!o.signal?.aborted) {
    await sleep(every);
    if (o.signal?.aborted) break;
    const d = await o.api.get(assetId);
    if (d.status === "ok") return { status: "ok", assetId, postId, assetVersion: d.asset_version ?? null, derived };
    if (d.status === "failed") return { status: "failed", assetId, postId, derived, message: d.error ? [d.error.message ?? d.error.code ?? "The compile failed.", d.error.suggestion].filter(Boolean).join(" ") : "The compile failed." };
    if (now() - start >= max) return { status: "timeout", assetId, postId, derived };
  }
  return { status: "cancelled", assetId, postId, derived };
}

/** Server issue paths (`parts[2].size[1]`) to one line each, using the document for the part's id. */
export const issueLines = (doc: AssetDoc, issues: { path: string; message: string }[]): string[] =>
  issues.map((i) => {
    const p = (/^parts\[(\d+)\]/.exec(i.path) ? doc.parts[Number(/^parts\[(\d+)\]/.exec(i.path)![1])] : undefined);
    const rest = i.path.replace(/^parts\[\d+\]\.?/, "");
    return `${p ? `${p.id}${rest ? ` ${rest}` : ""}` : i.path}: ${i.message}`;
  });
