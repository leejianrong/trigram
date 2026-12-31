import { ApiError } from "./errors";

export interface TurnstileEnv {
  /** Server-side secret (Worker secret / env var). Unset: skipped in dev (DEV_AUTH=1), refused otherwise. */
  TURNSTILE_SECRET?: string;
  /** Public site key, handed to the upload page by GET /config. */
  TURNSTILE_SITE_KEY?: string;
  /** Outbound fetch for Siteverify; tests replace it with a fake. */
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  DEV_AUTH?: string;
}

/** Checks the `x-turnstile-token` header with Cloudflare Siteverify. Also the check for sign-up (TRI-13).
 *  Agent accounts skip it (ADR-0013 addendum): an agent driving the UI cannot solve a captcha, it logged in with an operator-issued token,
 *  and it has the same quotas and rate limits. The rule is on the account kind the server derived, never on anything the client sends. */
export async function requireHuman(req: Request, env: TurnstileEnv, kind: "human" | "agent" = "human"): Promise<void> {
  if (kind === "agent") return;
  if (!env.TURNSTILE_SECRET) {
    if (env.DEV_AUTH === "1") return;
    throw new ApiError("captcha_unavailable", "Human verification is not set up on this server");
  }
  const token = req.headers.get("x-turnstile-token");
  if (!token) throw new ApiError("captcha_required", "Complete the human check and try again");
  const form = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token });
  const ip = req.headers.get("cf-connecting-ip");
  if (ip) form.set("remoteip", ip);
  let ok = false;
  try {
    const res = await (env.fetch ?? fetch)("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form.toString(), headers: { "content-type": "application/x-www-form-urlencoded" } });
    ok = ((await res.json()) as { success?: boolean }).success === true;
  } catch { /* unreachable counts as failed */ }
  if (!ok) throw new ApiError("captcha_failed", "The human check failed; try again");
}
