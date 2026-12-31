// HTTP client for the Trigram API. Fetch is injected so tests need no network. The login token is exchanged once for a session cookie, kept in memory only.

export interface ClientOptions {
  base: string;
  token?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** An API refusal, in the API's own words. Never carries a secret: `redact` runs on everything that came from the wire. */
export class ApiFail extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
  toJSON() {
    return { code: this.code, message: this.message, status: this.status, ...this.extra };
  }
}

const COOKIE = "__Host-trigram_session";
const MAX_BODY = 2 * 1024 * 1024;

export class ApiClient {
  readonly base: string;
  private readonly token: string | undefined;
  private session: string | null = null;
  private readonly f: typeof fetch;
  private readonly timeoutMs: number;
  private login: Promise<void> | null = null;

  constructor(o: ClientOptions) {
    this.base = o.base.replace(/\/+$/, "");
    this.token = o.token || undefined;
    this.f = o.fetch ?? fetch;
    this.timeoutMs = o.timeoutMs ?? 30_000;
  }

  get signedIn(): boolean { return this.session !== null; }
  get hasToken(): boolean { return this.token !== undefined; }

  /** Replaces the token and the session cookie with a marker, wherever they appear in text that is about to leave this process. */
  redact(text: string): string {
    let out = text;
    for (const s of [this.token, this.session]) if (s && s.length >= 4) out = out.split(s).join("[redacted]");
    return out.replace(/tri_[A-Za-z0-9_-]{20,}/g, "[redacted]");
  }

  private async send(method: string, path: string, body: unknown, signal?: AbortSignal): Promise<{ status: number; headers: Headers; data: unknown }> {
    const headers: Record<string, string> = { accept: "application/json", "x-trigram-csrf": "1" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.session) headers.cookie = `${COOKIE}=${this.session}`;
    const timeout = AbortSignal.timeout(this.timeoutMs);
    let res: Response;
    try {
      res = await this.f(`${this.base}/api/v1${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: "manual" });
    } catch (e) {
      if (signal?.aborted) throw new ApiFail(0, "cancelled", "The request was cancelled");
      throw new ApiFail(0, "network", this.redact(`Could not reach ${this.base}: ${e instanceof Error ? e.message : "request failed"}`));
    }
    const text = (await res.text()).slice(0, MAX_BODY);
    let data: unknown = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 300) }; }
    }
    return { status: res.status, headers: res.headers, data };
  }

  private async signIn(signal?: AbortSignal): Promise<void> {
    if (!this.token) return;
    const r = await this.send("POST", "/auth/token", { token: this.token }, signal);
    if (r.status < 200 || r.status >= 300) throw this.failure(r, "Sign-in with TRIGRAM_TOKEN failed. The token may be wrong, expired or revoked: ask the operator for a new one.");
    const cookies = typeof r.headers.getSetCookie === "function" ? r.headers.getSetCookie() : [r.headers.get("set-cookie") ?? ""];
    const hit = cookies.map((c) => new RegExp(`${COOKIE}=([^;]+)`).exec(c)?.[1]).find(Boolean);
    if (!hit) throw new ApiFail(r.status, "no_session", "Sign-in succeeded but the server set no session cookie");
    this.session = hit;
  }

  private ensureSession(signal?: AbortSignal): Promise<void> {
    if (this.session || !this.token) return Promise.resolve();
    this.login ??= this.signIn(signal).finally(() => { this.login = null; });
    return this.login;
  }

  private failure(r: { status: number; headers: Headers; data: unknown }, fallback?: string): ApiFail {
    const e = (r.data as { error?: Record<string, unknown> } | null)?.error;
    const { code, message, ...rest } = e ?? {};
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rest)) extra[k] = typeof v === "string" ? this.redact(v).slice(0, 500) : v;
    const ra = r.headers.get("retry-after");
    if (ra) extra.retry_after_seconds = Number(ra) || ra;
    const text = JSON.stringify(extra);
    if (text.length > 3000) return new ApiFail(r.status, String(code ?? `http_${r.status}`), this.redact(String(message ?? fallback ?? `HTTP ${r.status}`)).slice(0, 500), { details_truncated: true });
    const base = typeof message === "string" ? message : fallback ?? `HTTP ${r.status}`;
    return new ApiFail(r.status, typeof code === "string" ? code : `http_${r.status}`, this.redact(base).slice(0, 500), extra);
  }

  /** One API call. Signs in on first use; a 401 on a signed-in call signs in again and repeats it once. Nothing else is retried (a 429 carries `retry_after_seconds`). */
  async call<T = unknown>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    await this.ensureSession(signal);
    let r = await this.send(method, path, body, signal);
    if (r.status === 401 && this.token) {
      this.session = null;
      await this.ensureSession(signal);
      r = await this.send(method, path, body, signal);
    }
    if (r.status < 200 || r.status >= 300) throw this.failure(r);
    return r.data as T;
  }
}
