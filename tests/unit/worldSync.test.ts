import { describe, expect, it } from "vitest";
import { WorldSync } from "../../src/studio/contribute";
import { emptyScene } from "../../src/studio/model";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { validateScene, type Scene } from "../../worker/validate/scene";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

/** The studio's contribute client against the real router on SQLite (TRI-111). */
function setup() {
  const db = testDb();
  const env: ApiEnv = { DB: db, UPLOADS: memoryBucket(), DEV_AUTH: "1", now: () => Date.parse("2027-03-01T08:00:00Z") };
  for (const u of ["ana", "bob"]) db.raw.prepare("INSERT INTO users (id, handle, display_name) VALUES (?, ?, ?)").run(u, u, u);
  db.raw.exec("INSERT INTO posts (id, owner_id, kind, title, license, status, stateful) VALUES ('w', 'ana', 'world', 'Yard', 'CC0-1.0', 'published', 1)");
  db.raw.prepare("INSERT INTO scenes (id, post_id, version, owner_id, doc) VALUES ('s', 'w', 1, 'ana', ?)").run(JSON.stringify({ v: 1, title: "Yard", bounds: { w: 40, d: 40, h: 20 }, instances: [] }));
  db.raw.exec("INSERT INTO media (id, post_id, original_key, bytes_original) VALUES ('m', 'w', 'k', 1)");
  db.raw.exec("INSERT INTO scene_compiles (scene_id, media_id, status) VALUES ('s', 'm', 'ok')");
  db.raw.exec("INSERT INTO world_contributors (post_id, user_id, invited_by, created_at) VALUES ('w', 'bob', 'ana', 'x')");
  const as = (user: string) => (input: string, init?: RequestInit) => handleApi(new Request(`https://t.example${input}`, { ...init, headers: { ...(init?.headers as Record<string, string>), "x-dev-user": user, "cf-connecting-ip": "1.1.1.1" } }), env);
  const made = (user: string, shown: Scene[] = [], said: string[] = []) => new WorldSync("w", { remote: (s) => shown.push(s), say: (m) => said.push(m) }, as(user), () => ({}));
  return { db, as, made };
}
const inst = (id: string, extra: object = {}) => ({ id, asset: "a-tree", version: 1, pos: [1, 0, 1] as [number, number, number], rotY: 0, scale: 1, colours: {}, ...extra });

describe("WorldSync", () => {
  it("loads the state, turns edits into events, and a second client sees them on its next poll", async () => {
    const { made, db } = setup();
    const bobShown: Scene[] = [], anaShown: Scene[] = [];
    const bob = made("bob", bobShown), ana = made("ana", anaShown);
    const start = await bob.load();
    await ana.load();
    await bob.change({ ...start, instances: [inst("b1")] });
    await bob.change({ ...bob.scene!, instances: [inst("b1", { scale: 2 }), inst("b2")] });
    expect((db.raw.prepare("SELECT op FROM world_events ORDER BY seq").all() as { op: string }[]).map((r) => JSON.parse(r.op).t)).toEqual(["add", "add", "set"]);
    await bob.poll(); // only its own events: nothing is shown again
    expect(bobShown).toEqual([]);
    await ana.poll();
    expect(anaShown).toHaveLength(1);
    expect(anaShown[0]!.instances.map((i) => [i.id, i.scale])).toEqual([["b1", 2], ["b2", 1]]);
    expect(() => validateScene(anaShown[0])).not.toThrow();
    await ana.poll(); // nothing new: 304, nothing shown
    expect(anaShown).toHaveLength(1);
  });
  it("a refused change says so and shows the real state again", async () => {
    const { made } = setup();
    const shown: Scene[] = [], said: string[] = [];
    const bob = made("bob", shown, said);
    const s = await bob.load();
    await bob.change({ ...s, instances: [inst("b1")] });
    const ana = made("ana");
    const as = await ana.load();
    await ana.change({ ...as, instances: [] }); // ana removes b1
    await bob.change({ ...bob.scene!, instances: [inst("b1", { scale: 3 })] }); // bob edits what is gone: 409
    expect(said).toHaveLength(1);
    expect(shown.at(-1)!.instances).toEqual([]);
  });
  it("a signed-out or uninvited person cannot open a non-stateful world", async () => {
    const { made, db } = setup();
    db.raw.exec("UPDATE posts SET stateful = 0");
    await expect(made("bob").load()).rejects.toThrow(/not stateful/);
    expect(emptyScene().instances).toEqual([]);
  });
});
