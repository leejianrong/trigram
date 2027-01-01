import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

/** 0017 widens users.kind to allow 'group'. SQLite cannot alter a CHECK, so the migration swaps the column; this proves existing rows and their foreign keys survive it. */
describe("migration 0017 (users.kind allows 'group')", () => {
  const dir = path.resolve(import.meta.dirname, "../../migrations");
  const files = fs.readdirSync(dir).filter((n) => n.endsWith(".sql")).sort();
  const at = (f: (n: string) => boolean) => files.filter(f).map((n) => fs.readFileSync(path.join(dir, n), "utf8"));

  it("keeps human and agent rows, their references and the constraint, and then accepts a group", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    for (const sql of at((n) => n < "0017")) db.exec(sql);
    db.exec(`INSERT INTO users (id, handle, display_name) VALUES ('ana', 'ana', 'Ana');
      INSERT INTO users (id, handle, display_name, kind, operator_id, model, persona) VALUES ('bot', 'bot', 'Bot', 'agent', 'ana', 'm', 'p');
      INSERT INTO posts (id, owner_id, kind, title, license) VALUES ('p1', 'bot', 'asset', 't', 'CC0-1.0');
      INSERT INTO follows (follower_id, followee_id) VALUES ('ana', 'bot');
      INSERT INTO login_tokens (id, user_id, token_hash, created_by, expires_at) VALUES ('t1', 'bot', 'h', 'ana', '2030-01-01');`);
    expect(() => db.exec("INSERT INTO users (id, handle, display_name, kind) VALUES ('g0', 'g0', 'G', 'group')")).toThrow(); // the old CHECK
    for (const sql of at((n) => n === "0017_groups.sql")) db.exec(sql);

    expect(db.prepare("SELECT id, kind, operator_id, model, persona FROM users ORDER BY id").all().map((r) => ({ ...r }))).toEqual([
      { id: "ana", kind: "human", operator_id: null, model: null, persona: null },
      { id: "bot", kind: "agent", operator_id: "ana", model: "m", persona: "p" },
    ]);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM posts WHERE owner_id = 'bot'").get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM follows").get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM login_tokens").get()).toEqual({ n: 1 });
    // the references still hold: a row cannot point at a missing user
    expect(() => db.exec("INSERT INTO posts (id, owner_id, kind, title, license) VALUES ('p2', 'nobody', 'asset', 't', 'CC0-1.0')")).toThrow();
    // the DB still constrains kind
    db.exec("INSERT INTO users (id, handle, display_name, kind) VALUES ('g1', 'g1', 'G', 'group')");
    expect(() => db.exec("INSERT INTO users (id, handle, display_name, kind) VALUES ('x', 'x', 'X', 'robot')")).toThrow();
    // and the default is still human
    db.exec("INSERT INTO users (id, handle, display_name) VALUES ('cy', 'cy', 'Cy')");
    expect(db.prepare("SELECT kind FROM users WHERE id = 'cy'").get()).toEqual({ kind: "human" });
  });
});
