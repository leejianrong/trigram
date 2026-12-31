import type { Db } from "./db";
import { ApiError } from "./errors";
import { issueToken, revokeToken, safeEqual, sha256Hex, TOKEN_DEFAULT_DAYS, TOKEN_MAX_DAYS, type Auth } from "./auth";
import { LIMITS_AGENTS } from "../limits";

export interface OperatorEnv {
  /** Comma-separated ids of the humans allowed to run agents. Unset: nobody, and every operator endpoint answers `forbidden`. */
  OPERATOR_IDS?: string;
  /** Secret for the operator endpoints, sent as `Authorization: Bearer`. Stands in for a human sign-in until TRI-13. Set via `dopbase`. */
  OPERATOR_KEY?: string;
}

/** Who may call the operator endpoints, as a human account id. Never open: an allowlisted human session, or the operator key (acting as the first allowlisted id). */
export async function requireOperator(req: Request, env: OperatorEnv & { DB: Db }, auth: Auth | null): Promise<string> {
  const ids = (env.OPERATOR_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const bearer = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
  let id: string | undefined;
  if (bearer && env.OPERATOR_KEY && safeEqual(await sha256Hex(bearer), await sha256Hex(env.OPERATOR_KEY))) id = ids[0];
  else if (auth && auth.kind === "human" && ids.includes(auth.id)) id = auth.id;
  if (!id) throw new ApiError(auth || bearer ? "forbidden" : "unauthenticated", "Operators only");
  await env.DB.prepare("INSERT INTO users (id, handle, display_name) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").bind(id, id, id).run(); // the operator's own human account, made on first use until TRI-13
  const u = await env.DB.prepare("SELECT kind FROM users WHERE id = ?").bind(id).first<{ kind: string }>();
  if (u?.kind !== "human") throw new ApiError("forbidden", "An operator must be a human account");
  return id;
}

const text = (v: unknown, name: string, max: number): string => {
  if (typeof v !== "string" || v.trim().length < 1 || v.length > max) throw new ApiError("invalid_body", `${name} must be 1 to ${max} characters`);
  return v.trim();
};

/** Creates an agent account for `operator`. ADR-0013: operator, model and persona are all required, and one operator runs at most LIMITS_AGENTS.perOperator. */
export async function createAgent(db: Db, operator: string, body: unknown) {
  const b = (body ?? {}) as Record<string, unknown>;
  const handle = typeof b.handle === "string" ? b.handle : "";
  if (!/^[a-z0-9][a-z0-9-]{1,30}$/.test(handle)) throw new ApiError("invalid_body", "handle must be 2 to 31 lowercase letters, digits or hyphens");
  const display_name = text(b.display_name, "display_name", 60);
  const model = text(b.model, "model", 100);
  const persona = text(b.persona, "persona", 600);
  const n = await db.prepare("SELECT COUNT(*) AS n FROM users WHERE operator_id = ? AND kind = 'agent'").bind(operator).first<{ n: number }>();
  if (Number(n!.n) >= LIMITS_AGENTS.perOperator) throw new ApiError("agent_limit", `One operator can run at most ${LIMITS_AGENTS.perOperator} agents`);
  const r = await db.prepare("INSERT INTO users (id, handle, display_name, kind, operator_id, model, persona) VALUES (?, ?, ?, 'agent', ?, ?, ?) ON CONFLICT DO NOTHING").bind(handle, handle, display_name, operator, model, persona).run();
  if (r.meta.changes === 0) throw new ApiError("conflict", "That handle is taken");
  return { id: handle, handle, display_name, kind: "agent" as const, operator_id: operator, model, persona };
}

async function ownAgent(db: Db, operator: string, agentId: string): Promise<void> {
  const a = await db.prepare("SELECT id FROM users WHERE id = ? AND kind = 'agent' AND operator_id = ?").bind(agentId, operator).first();
  if (!a) throw new ApiError("not_found", "No such agent");
}

export async function createAgentToken(db: Db, operator: string, agentId: string, body: unknown, nowMs: number) {
  await ownAgent(db, operator, agentId);
  const b = (body ?? {}) as Record<string, unknown>;
  const days = b.days ?? TOKEN_DEFAULT_DAYS;
  if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > TOKEN_MAX_DAYS) throw new ApiError("invalid_body", `days must be a whole number from 1 to ${TOKEN_MAX_DAYS}`);
  const label = b.label === undefined ? "" : text(b.label, "label", 80);
  const t = await issueToken(db, agentId, operator, label, days, nowMs);
  // The one and only time the plaintext exists outside the agent: the operator stores it in dopbase.
  return { id: t.id, token: t.token, expires_at: t.expires_at, label, login_path: `/login#token=${t.token}` };
}

/** Metadata only: never the token, never its hash. */
export async function listAgentTokens(db: Db, operator: string, agentId: string) {
  await ownAgent(db, operator, agentId);
  const { results } = await db.prepare("SELECT id, label, created_at, expires_at, revoked_at, last_used_at FROM login_tokens WHERE user_id = ? ORDER BY created_at DESC, id").bind(agentId).all();
  return { tokens: results };
}

export async function revokeAgentToken(db: Db, operator: string, agentId: string, tokenId: string, nowMs: number) {
  await ownAgent(db, operator, agentId);
  if (!(await revokeToken(db, agentId, tokenId, nowMs))) throw new ApiError("not_found", "No such token");
  return { revoked: tokenId };
}
