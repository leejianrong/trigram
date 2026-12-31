import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The unit suite runs every query on SQLite, but production on the homelab runs the same SQL on Postgres (ADR-0011, TRI-94).
 * A construct that only one engine knows passes here and fails there, so the source is scanned for them. Migrations are per-engine (migrations/ and migrations/pg/) and are not scanned.
 */
const FORBIDDEN: [RegExp, string][] = [
  [/strftime\s*\(/i, "strftime: bind an ISO timestamp from the injected clock instead"],
  [/\bdatetime\s*\(/i, "datetime(): bind an ISO timestamp from the injected clock instead"],
  [/\bdate\s*\(\s*'now'/i, "date('now'): bind an ISO timestamp from the injected clock instead"],
  [/\bjulianday\s*\(/i, "julianday"],
  [/'now'/i, "'now' (SQLite time modifier)"],
  [/(?<![.\w])now\s*\(\s*\)/i, "now() (Postgres only): bind an ISO timestamp from the injected clock instead"],
  [/\bINSERT\s+OR\s+(IGNORE|REPLACE)/i, "INSERT OR IGNORE/REPLACE: use ON CONFLICT"],
  [/\bREPLACE\s+INTO\b/i, "REPLACE INTO: use ON CONFLICT"],
  [/\bIFNULL\s*\(/i, "IFNULL: use COALESCE"],
  [/\bGROUP_CONCAT\s*\(/i, "GROUP_CONCAT: aggregate in code"],
  [/\bjson_(extract|each|tree|array|object|group_array)\s*\(/i, "SQLite JSON functions: parse in code"],
  [/\bAUTOINCREMENT\b/i, "AUTOINCREMENT"],
  [/\bPRAGMA\b/i, "PRAGMA"],
  [/\brandomblob\s*\(|\blast_insert_rowid\s*\(|\bchanges\s*\(\s*\)/i, "SQLite built-in function"],
  [/\bCOLLATE\s+NOCASE\b/i, "COLLATE NOCASE: use LOWER() on both sides"],
  [/\bGLOB\b(?=\s*['?])/i, "GLOB"],
  [/\bILIKE\b/i, "ILIKE (Postgres only): use LOWER(x) LIKE ?"],
  [/\bgen_random_uuid\s*\(|\buuid_generate_v4\s*\(/i, "Postgres-only id function: ids come from crypto.randomUUID()"],
  [/\)\s*::\s*(text|int|integer|bigint|date|timestamp\w*|jsonb?|numeric)\b/i, "Postgres :: cast: use CAST(x AS type)"],
  [/\b(IS|=|!=)\s*(TRUE|FALSE)\b(?=[^'"`]*['"`]?\s*(?:ORDER|AND|OR|LIMIT|\)|$))/i, "boolean literal: flags are INTEGER 0/1 in both schemas"],
];

const ROOTS = ["worker", "server", "optimizer"];
const files = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? (e.name === "node_modules" ? [] : files(p)) : /\.(ts|js|mjs)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });

describe("SQL stays portable between SQLite (D1) and Postgres", () => {
  const sources = ROOTS.flatMap(files).map((f) => ({ f, text: fs.readFileSync(f, "utf8") }));

  it("scans a sensible number of files", () => expect(sources.length).toBeGreaterThan(30));

  for (const [re, why] of FORBIDDEN) {
    it(`no ${why}`, () => {
      const hits = sources.flatMap(({ f, text }) => text.split("\n").flatMap((line, i) => (re.test(line) ? [`${f}:${i + 1}: ${line.trim().slice(0, 120)}`] : [])));
      expect(hits).toEqual([]);
    });
  }

  it("catches the TRI-94 bug (guard against the scanner going blind)", () => {
    expect(FORBIDDEN[0]![0].test("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')")).toBe(true);
  });
});
