import { describe, expect, it } from "vitest";
import { MAX_ORIGINAL_BYTES } from "../../worker/api/media";
import { handleApi, type ApiEnv } from "../../worker/api/router";
import { memoryBucket } from "../helpers/bucket";
import { testDb } from "../helpers/d1";

function setup() {
  const db = testDb();
  const bucket = memoryBucket();
  return { env: { DB: db, UPLOADS: bucket, DEV_AUTH: "1" } as ApiEnv, db, bucket };
}
const api = (env: ApiEnv, method: string, path: string, user?: string, body?: unknown) =>
  handleApi(new Request(`https://t.example${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: user ? { "x-dev-user": user } : {} }), env);
const putBytes = (env: ApiEnv, url: string, bytes: Uint8Array<ArrayBuffer>, user = "ana", declared: number | null = bytes.length) =>
  handleApi(new Request(`https://t.example${url}`, { method: "PUT", body: new Blob([bytes]), headers: { "x-dev-user": user, ...(declared === null ? {} : { "content-length": String(declared) }) } }), env);

async function draft(env: ApiEnv, user = "ana") {
  return (await (await api(env, "POST", "/api/v1/posts", user, { kind: "asset", title: "Chair", license: "CC0-1.0" })).json()) as { id: string };
}
async function start(env: ApiEnv, postId: string, over: Record<string, unknown> = {}, user = "ana") {
  return api(env, "POST", `/api/v1/posts/${postId}/media`, user, { filename: "chair.glb", bytes: 1024, ...over });
}
const code = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

describe("uploads", () => {
  it("starts an upload, accepts the bytes, and keeps them in the private prefix only", async () => {
    const { env, bucket } = setup();
    const post = await draft(env);
    const res = await start(env, post.id);
    expect(res.status).toBe(201);
    const { media_id, upload_url } = (await res.json()) as { media_id: string; upload_url: string };
    expect(upload_url).toBe(`/api/v1/media/${media_id}/content`);

    const stored = await putBytes(env, upload_url, new Uint8Array(1024));
    expect(stored.status).toBe(200);
    expect(await stored.json()).toMatchObject({ media_id, bytes: 1024, uploaded_at: expect.any(String) });
    expect(bucket.keys()).toEqual([`uploads/${post.id}/${media_id}/original.glb`]);
    expect(bucket.keys().every((k) => k.startsWith("uploads/"))).toBe(true);
  });

  it("publishes nothing: the post stays a draft with no current media", async () => {
    const { env } = setup();
    const post = await draft(env);
    const { upload_url } = (await (await start(env, post.id)).json()) as { upload_url: string };
    await putBytes(env, upload_url, new Uint8Array(1024));
    expect(await (await api(env, "GET", `/api/v1/posts/${post.id}`, "ana")).json()).toMatchObject({ status: "draft", media_id: null });
    expect((await (await api(env, "GET", "/api/v1/posts")).json()).posts).toEqual([]);
  });

  it("rejects bytes that do not match the declared size, and stores nothing", async () => {
    const { env, bucket } = setup();
    const post = await draft(env);
    const { upload_url } = (await (await start(env, post.id)).json()) as { upload_url: string };
    const res = await putBytes(env, upload_url, new Uint8Array(512), "ana", 512);
    expect([res.status, await code(res)]).toEqual([400, "size_mismatch"]);
    expect(bucket.keys()).toEqual([]);
  });

  it("requires a Content-Length", async () => {
    const { env } = setup();
    const post = await draft(env);
    const { upload_url } = (await (await start(env, post.id)).json()) as { upload_url: string };
    const res = await putBytes(env, upload_url, new Uint8Array(1024), "ana", null);
    expect([res.status, await code(res)]).toEqual([411, "length_required"]);
  });

  it("does not accept the same upload twice", async () => {
    const { env } = setup();
    const post = await draft(env);
    const { upload_url } = (await (await start(env, post.id)).json()) as { upload_url: string };
    await putBytes(env, upload_url, new Uint8Array(1024));
    const again = await putBytes(env, upload_url, new Uint8Array(1024));
    expect([again.status, await code(again)]).toEqual([409, "already_uploaded"]);
  });

  it("only the owner can start or send an upload", async () => {
    const { env, bucket } = setup();
    const post = await draft(env);
    expect(await code(await start(env, post.id, {}, "bob"))).toBe("forbidden");
    expect((await api(env, "POST", `/api/v1/posts/${post.id}/media`, undefined, { filename: "a.glb", bytes: 1 })).status).toBe(401);
    const { upload_url } = (await (await start(env, post.id)).json()) as { upload_url: string };
    const res = await putBytes(env, upload_url, new Uint8Array(1024), "bob");
    expect([res.status, await code(res)]).toEqual([403, "forbidden"]);
    expect(bucket.keys()).toEqual([]);
  });

  const bad: [string, Record<string, unknown>, number, string][] = [
    ["an unsupported type", { filename: "virus.exe" }, 415, "unsupported_type"],
    ["no extension", { filename: "chair" }, 415, "unsupported_type"],
    ["a path in the filename", { filename: "../chair.glb" }, 400, "invalid_body"],
    ["a file over the hard cap", { bytes: MAX_ORIGINAL_BYTES + 1 }, 413, "file_too_large"],
    ["zero bytes", { bytes: 0 }, 400, "invalid_body"],
    ["fractional bytes", { bytes: 10.5 }, 400, "invalid_body"],
  ];
  for (const [name, over, status, errCode] of bad) {
    it(`rejects ${name} when starting: ${status} ${errCode}`, async () => {
      const { env } = setup();
      const post = await draft(env);
      const res = await start(env, post.id, over);
      expect([res.status, await code(res)]).toEqual([status, errCode]);
    });
  }

  it("unknown post or upload is a 404", async () => {
    const { env } = setup();
    expect((await start(env, "nope")).status).toBe(404);
    expect((await putBytes(env, "/api/v1/media/nope/content", new Uint8Array(1))).status).toBe(404);
  });
});
