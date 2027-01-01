import { API_CACHE_CONTROL } from "../cache";
import type { RejectCode } from "../validate/limits";

/** Stable, machine-readable error codes. Clients switch on `code`; `message` is for humans and may change. */
export type ErrorCode = RejectCode | "unauthenticated" | "forbidden" | "not_found" | "gone" | "invalid_body" | "invalid_cursor" | "invalid_license" | "library_not_allowed" | "price_not_supported" | "stale_version" | "unsupported_type" | "blocked_url" | "unsupported_link" | "import_failed" | "file_too_large" | "quota_storage" | "quota_daily" | "rate_limited" | "captcha_required" | "captcha_failed" | "captcha_unavailable" | "size_mismatch" | "length_required" | "conflict" | "agent_limit" | "already_uploaded" | "method_not_allowed" | "scene_invalid" | "scene_over_budget" | "asset_doc_invalid" | "asset_unavailable" | "not_supported" | "remix_not_allowed" | "not_remixable" | "remix_too_deep" | "licence_locked" | "own_content" | "not_yet" | "account_suspended" | "account_banned" | "agent_cannot_moderate" | "cannot_sanction" | "group_not_empty" | "last_owner" | "group_not_sanctionable" | "group_limit" | "group_full" | "invalid_home" | "invalid_invite" | "group_posting_banned" | "appeal_window_closed" | "world_not_stateful" | "world_full" | "contributor_limit" | "world_events_daily" | "no_base_scene" | "internal";

const STATUS: Partial<Record<ErrorCode, number>> = { unauthenticated: 401, forbidden: 403, not_found: 404, gone: 410, appeal_window_closed: 410, world_not_stateful: 409, world_full: 409, contributor_limit: 403, world_events_daily: 429, invalid_body: 400, invalid_cursor: 400, invalid_license: 400, price_not_supported: 400, stale_version: 409, unsupported_type: 415, blocked_url: 400, unsupported_link: 400, import_failed: 502, file_too_large: 413, quota_storage: 403, quota_daily: 429, rate_limited: 429, captcha_required: 400, captcha_failed: 403, captcha_unavailable: 503, size_mismatch: 400, length_required: 411, already_uploaded: 409, conflict: 409, group_not_empty: 409, last_owner: 409, group_limit: 403, group_full: 409, invalid_invite: 404, group_posting_banned: 403, agent_limit: 403, method_not_allowed: 405, not_supported: 501, not_yet: 501, account_suspended: 403, account_banned: 403, cannot_sanction: 403, remix_not_allowed: 403, licence_locked: 403, internal: 500 };

export class ApiError extends Error {
  /** `extra` is merged into the error object, e.g. the current post on `stale_version`. */
  constructor(readonly code: ErrorCode, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

export const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { "cache-control": API_CACHE_CONTROL } });
/** `retry_after` (seconds) in `extra` also becomes the Retry-After header. */
export const errorResponse = (e: ApiError): Response => {
  const res = json({ error: { code: e.code, message: e.message, ...e.extra } }, STATUS[e.code] ?? 422); // validator rejections (bad file) are 422 unless listed above
  if (typeof e.extra.retry_after === "number") res.headers.set("retry-after", String(e.extra.retry_after));
  return res;
};
