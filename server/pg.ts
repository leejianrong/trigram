import type { Db, Stmt } from "../worker/api/db";

/** The slice of node-postgres we use, so tests can pass a fake. */
export interface PgQueryable {
  query(sql: string, values?: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
}

/** Our SQL is written with `?` placeholders (D1 and SQLite style). Postgres wants $1, $2. `?N` keeps its number. No literal in our SQL contains a `?`. */
export function toPgSql(sql: string): string {
  let n = 0;
  return sql.replace(/\?(\d+)?/g, (_, num?: string) => `$${num ?? ++n}`);
}

/** Postgres behind the same interface as D1, so the API handlers run unchanged (ADR-0011). */
export function pgDb(pool: PgQueryable): Db {
  const stmt = (sql: string, values: unknown[] = []): Stmt => {
    const run = () => pool.query(toPgSql(sql), values);
    return {
      bind: (...v) => stmt(sql, v),
      first: async <T>() => ((await run()).rows[0] as T | undefined) ?? null,
      all: async <T>() => ({ results: (await run()).rows as T[] }),
      run: async () => ({ meta: { changes: (await run()).rowCount ?? 0 } }),
    };
  };
  return { prepare: (sql) => stmt(sql) };
}
