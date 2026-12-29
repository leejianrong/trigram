import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Db, Stmt } from "../../worker/api/db";

/** A real SQLite database with every migration applied, behind the same interface as D1. Fast, no Cloudflare needed. */
export function testDb(): Db & { raw: DatabaseSync } {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON");
  const dir = path.resolve(import.meta.dirname, "../../migrations");
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) raw.exec(fs.readFileSync(path.join(dir, f), "utf8"));
  const stmt = (sql: string, values: SQLInputValue[] = []): Stmt => ({
    bind: (...v) => stmt(sql, v as SQLInputValue[]),
    first: async <T>() => ((raw.prepare(sql).get(...values) as T | undefined) ?? null),
    all: async <T>() => ({ results: raw.prepare(sql).all(...values) as T[] }),
    run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...values).changes) } }),
  });
  return { prepare: (sql) => stmt(sql), raw };
}
