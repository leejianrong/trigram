import fs from "node:fs";
import path from "node:path";
import type { PgQueryable } from "./pg";

/** A client that can hold a lock and a transaction (pg.PoolClient). */
export type PgClient = PgQueryable;

const LOCK = 7_294_153; // arbitrary app-wide key: two pods starting together run the migrations one after the other

/** Applies each *.sql file in `dir` once, in name order, each in its own transaction. Safe to call from every pod at start. Returns the names it applied. */
export async function migrate(client: PgClient, dir: string): Promise<string[]> {
  await client.query("SELECT pg_advisory_lock($1)", [LOCK]);
  try {
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
    const done = new Set(((await client.query("SELECT name FROM schema_migrations")).rows as { name: string }[]).map((r) => r.name));
    const applied: string[] = [];
    for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
      if (done.has(name)) continue;
      await client.query("BEGIN");
      try {
        await client.query(fs.readFileSync(path.join(dir, name), "utf8"));
        await client.query("INSERT INTO schema_migrations (name, applied_at) VALUES ($1, $2)", [name, new Date().toISOString()]);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK");
        throw new Error(`migration ${name} failed: ${(e as Error).message}`);
      }
      applied.push(name);
    }
    return applied;
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK]);
  }
}
