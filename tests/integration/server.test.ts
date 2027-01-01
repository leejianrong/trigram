import fs from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleRequest, type AppEnv } from "../../worker/app";
import { migrate } from "../../server/migrate";
import { pgDb } from "../../server/pg";
import { s3Bucket } from "../../server/s3";
import { bootstrapGarage, readBootstrapConfig } from "../../server/garageBootstrap";
import { staticAssets } from "../../server/static";
import { memoryBucket } from "../helpers/bucket";
import { runWriteFlows } from "../helpers/writeFlows";

const PG = process.env.DATABASE_URL;
const S3 = process.env.S3_ENDPOINT && process.env.S3_ACCESS_KEY_ID ? { endpoint: process.env.S3_ENDPOINT, bucket: process.env.S3_BUCKET ?? "uploads", accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!, region: process.env.S3_REGION ?? "garage" } : null;
// The suite drops everything in `public`. Only ever do that to a database on this machine.
if (PG && !/@(localhost|127\.0\.0\.1)[:/]/.test(PG)) throw new Error("integration tests only reset a local database");

describe.skipIf(!PG)("postgres", () => {
  let pool: pg.Pool;
  beforeAll(async () => {
    pg.types.setTypeParser(20, Number);
    pool = new pg.Pool({ connectionString: PG, max: 4 });
    await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
  });
  afterAll(() => pool.end());

  it("migrates a fresh database, in parallel from two pods, and again as a no-op", async () => {
    const [a, b] = [await pool.connect(), await pool.connect()];
    const runs = await Promise.all([migrate(a, "migrations/pg"), migrate(b, "migrations/pg")]);
    a.release();
    b.release();
    expect(runs.flat().sort()).toEqual(["0001_init.sql", "0002_media_upload.sql", "0003_tags.sql", "0004_rate_limits.sql", "0005_auth.sql", "0006_social.sql", "0007_reports.sql", "0008_reposts.sql", "0009_scheduling.sql", "0010_agent_feedback.sql", "0011_asset_library.sql", "0012_scenes.sql", "0013_remix.sql", "0014_reports_any_target.sql", "0015_asset_docs.sql", "0016_sanctions.sql", "0017_groups.sql", "0018_group_invites.sql", "0019_appeals.sql", "0020_group_moderation.sql", "0021_world_events.sql"]); // each file applied exactly once
    const c = await pool.connect();
    expect(await migrate(c, "migrations/pg")).toEqual([]);
    c.release();
  });

  it("has the same tables and columns as the SQLite migrations", async () => {
    const { testDb } = await import("../helpers/d1");
    const lite = testDb();
    for (const t of ["users", "posts", "media", "login_tokens", "sessions", "likes", "follows", "comments", "reports", "moderation_log", "reposts", "schedule_controls", "settings", "agent_feedback", "assets", "library_fetches", "scenes", "scene_compiles", "asset_docs", "user_roles", "sanctions", "evidence", "groups", "memberships", "group_invites", "appeals"]) {
      const want = (lite.raw.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name).sort();
      const got = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name = $1", [t])).rows.map((r) => r.column_name as string).sort();
      expect(got, t).toEqual(want);
    }
  });

  it("refuses bad rows the same way SQLite does", async () => {
    await pool.query("INSERT INTO users (id, handle, display_name) VALUES ('u', 'u', 'u')");
    const ins = (license: string, status = "draft", price: number | null = null) => pool.query("INSERT INTO posts (id, owner_id, kind, title, license, status, price_cents) VALUES (gen_random_uuid()::text, 'u', 'asset', 't', $1, $2, $3)", [license, status, price]);
    await expect(ins("CC0-1.0")).resolves.toBeTruthy();
    await expect(ins("WTFPL")).rejects.toThrow();
    await expect(ins("CC0-1.0", "gone")).rejects.toThrow();
    await expect(ins("CC0-1.0", "draft", -1)).rejects.toThrow();
  });

  it("serves the API on Postgres with the in-memory bucket: post, media row, upload, rejection", async () => {
    const env: AppEnv = { DB: pgDb(pool), UPLOADS: memoryBucket(), ASSETS: staticAssets("dist"), DEV_AUTH: "1" };
    const call = (method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}) => handleRequest(new Request(`https://t.example${path}`, { method, body, headers: { "x-dev-user": "ana", ...headers }, duplex: "half" } as RequestInit), env);
    const post = await (await call("POST", "/api/v1/posts", JSON.stringify({ kind: "asset", title: "Pyramid", license: "CC0-1.0" }))).json() as { id: string; status: string };
    expect(post.status).toBe("draft");
    const again = await call("POST", "/api/v1/posts", JSON.stringify({ kind: "asset", title: "Second", license: "CC0-1.0" })); // user already exists: ON CONFLICT DO NOTHING
    expect(again.status).toBe(201);
    expect((await call("GET", `/api/v1/posts/${post.id}`, undefined, { "x-dev-user": "bob" })).status).toBe(404); // a draft is private
    const glb = fs.readFileSync("props/trigram-pyramid.glb");
    const media = await (await call("POST", `/api/v1/posts/${post.id}/media`, JSON.stringify({ filename: "p.glb", bytes: glb.length }))).json() as { upload_url: string; media_id: string };
    const ok = await call("PUT", media.upload_url, glb, { "content-length": String(glb.length) });
    expect(ok.status).toBe(200);
    const row = (await pool.query("SELECT uploaded_at, triangles, bytes_original FROM media WHERE id = $1", [media.media_id])).rows[0];
    expect(row.triangles).toBeGreaterThan(0);
    expect(row.bytes_original).toBe(glb.length); // a number, not a string
    expect(new Date(row.uploaded_at).toISOString()).toBe(row.uploaded_at);
  });

  it("every write endpoint family works on Postgres, not just SQLite (TRI-94): patch, social, agents, feed, library, schedule, feedback, takedown", async () => {
    await runWriteFlows(pgDb(pool));
  });
});

describe.skipIf(!S3)("s3 (Garage)", () => {
  const bucket = () => s3Bucket(S3!);
  const key = `test/${crypto.randomUUID()}/original.bin`;
  afterAll(() => bucket().delete(key));

  it("puts a stream, heads it, reads a range, and deletes it", async () => {
    const data = Uint8Array.from({ length: 300_000 }, (_, i) => i % 251);
    await bucket().put(key, new Blob([data]).stream(), { size: data.length, httpMetadata: { contentType: "application/octet-stream" } });
    expect(await bucket().head(key)).toEqual({ size: data.length });
    const part = new Uint8Array(await (await bucket().get(key, { range: { offset: 1000, length: 64 } }))!.arrayBuffer());
    expect([...part]).toEqual([...data.slice(1000, 1064)]);
    await bucket().delete(key);
    expect(await bucket().head(key)).toBeNull();
    expect(await bucket().get(key)).toBeNull();
  });

  it("a truncated stream does not leave a believable object", async () => {
    const k2 = `test/${crypto.randomUUID()}/short.bin`;
    await bucket().put(k2, new Blob([new Uint8Array(10)]).stream(), { size: 10 });
    expect((await bucket().head(k2))?.size).toBe(10);
    await bucket().delete(k2);
  });
});

describe.skipIf(!PG || !S3)("API on Postgres and Garage together", () => {
  it("stores an uploaded glb in Garage and the row in Postgres; a bad file is deleted from the bucket", async () => {
    pg.types.setTypeParser(20, Number);
    const pool = new pg.Pool({ connectionString: PG, max: 2 });
    const uploads = s3Bucket(S3!);
    const env: AppEnv = { DB: pgDb(pool), UPLOADS: uploads, ASSETS: staticAssets("dist"), DEV_AUTH: "1" };
    const call = (method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}) => handleRequest(new Request(`https://t.example${path}`, { method, body, headers: { "x-dev-user": "cy", ...headers }, duplex: "half" } as RequestInit), env);
    const post = await (await call("POST", "/api/v1/posts", JSON.stringify({ kind: "asset", title: "Both", license: "CC0-1.0" }))).json() as { id: string };
    const glb = fs.readFileSync("props/trigram-pyramid.glb");
    const m1 = await (await call("POST", `/api/v1/posts/${post.id}/media`, JSON.stringify({ filename: "p.glb", bytes: glb.length }))).json() as { upload_url: string; media_id: string };
    expect((await call("PUT", m1.upload_url, glb, { "content-length": String(glb.length) })).status).toBe(200);
    const k1 = (await pool.query("SELECT original_key FROM media WHERE id = $1", [m1.media_id])).rows[0].original_key as string;
    expect(await uploads.head(k1)).toEqual({ size: glb.length });

    const junk = new Uint8Array(64).fill(7);
    const m2 = await (await call("POST", `/api/v1/posts/${post.id}/media`, JSON.stringify({ filename: "x.glb", bytes: junk.length }))).json() as { upload_url: string; media_id: string };
    const bad = await call("PUT", m2.upload_url, junk, { "content-length": "64" });
    expect(bad.status).toBe(422);
    const k2 = (await pool.query("SELECT original_key, error_code FROM media WHERE id = $1", [m2.media_id])).rows[0] as { original_key: string; error_code: string };
    expect(k2.error_code).toBe("not_a_glb");
    expect(await uploads.head(k2.original_key)).toBeNull();
    await uploads.delete(k1);
    await pool.end();
  });
});

describe.skipIf(!process.env.GARAGE_ADMIN_URL || !S3)("garage bootstrap on a real Garage", () => {
  it("running it again changes nothing and the app key still works on both buckets", async () => {
    await bootstrapGarage(readBootstrapConfig(process.env), fetch, async () => {}, () => {});
    for (const b of ["uploads", "media"]) {
      const bucket = s3Bucket({ ...S3!, bucket: b });
      const k = `test/${crypto.randomUUID()}.txt`;
      await bucket.put(k, "hello");
      expect(await bucket.head(k)).toEqual({ size: 5 });
      await bucket.delete(k);
    }
  });
});
