import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPodServer } from "../../optimizer/pod";
import type { PodJob, PodResult } from "../../optimizer/process";
import { presigner, remoteOptimize } from "../../server/optimizerClient";

const job: PodJob = { filename: "a.glb", kind: "asset", originalUrl: "https://s/o", modelUrl: "https://s/m", posterUrl: "https://s/p" };
const ok: PodResult = { ok: true, format: "glb", bytes: 5 };
const servers: { close(): void }[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function pod(o: Partial<Parameters<typeof createPodServer>[0]> = {}) {
  const server = createPodServer({ run: async () => ok, maxJobs: 1, timeoutMs: 1000, onTimeout: () => {}, ...o });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, post: (body: unknown) => fetch(`${base}/jobs`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }) };
}

describe("optimizer pod server", () => {
  it("runs a job and returns its result", async () => {
    const { post } = await pod();
    const res = await post(job);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ok);
  });

  it("answers 429 with Retry-After when all slots are busy, and frees the slot afterwards", async () => {
    let release!: () => void;
    const { post } = await pod({ run: () => new Promise((r) => (release = () => r(ok))) });
    const first = post(job);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    const busy = await post(job);
    expect(busy.status).toBe(429);
    expect(busy.headers.get("retry-after")).toBe("5");
    release();
    expect((await first).status).toBe(200);
    const again = post(job);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    release();
    expect((await again).status).toBe(200);
  });

  it("routes a scene job to runScene, and only a scene job may be larger than 16 KB", async () => {
    const runScene = vi.fn(async () => ({ ok: false as const, code: "scene_invalid" }));
    const { post } = await pod({ runScene });
    const scene = { op: "compile_scene", sceneUrl: "https://s/s", modelUrl: "https://s/m", posterUrl: "https://s/p", assets: Array.from({ length: 50 }, (_, i) => ({ key: `a-${i}@1`, url: `https://s/${"x".repeat(300)}`, bytes: 10, meta: { id: `a-${i}`, version: 1, title: "t".repeat(80), author: "a" } })) };
    expect(JSON.stringify(scene).length).toBeGreaterThan(16_384);
    expect(await (await post(scene)).json()).toEqual({ ok: false, code: "scene_invalid" });
    expect(runScene).toHaveBeenCalledOnce();
    expect((await post({ ...job, pad: "x".repeat(20_000) })).status).toBe(413);
    expect((await post("x".repeat(200_000))).status).toBe(413);
  });

  it("answers timeout and asks to restart when a job overruns", async () => {
    const onTimeout = vi.fn();
    const { post } = await pod({ run: () => new Promise(() => {}), timeoutMs: 20, onTimeout });
    expect(await (await post(job)).json()).toEqual({ ok: false, code: "timeout" });
    await vi.waitFor(() => expect(onTimeout).toHaveBeenCalledOnce());
  });

  it("rejects malformed and oversized bodies without running anything", async () => {
    const run = vi.fn();
    const { post } = await pod({ run });
    expect((await post("not json")).status).toBe(400);
    expect((await post({ filename: "a.glb" })).status).toBe(400);
    expect((await post("x".repeat(20_000))).status).toBe(413);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("optimizer client", () => {
  it("waits and retries while the pod is busy, then returns the result", async () => {
    const answers = [new Response("{}", { status: 429, headers: { "retry-after": "2" } }), new Response(JSON.stringify(ok))];
    const sleep = vi.fn(async () => {});
    const doFetch = vi.fn(async () => answers.shift()!) as unknown as typeof fetch;
    expect(await remoteOptimize({ url: "http://pod:8081/", doFetch, sleep })(job)).toEqual(ok);
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(doFetch).toHaveBeenCalledWith("http://pod:8081/jobs", expect.objectContaining({ method: "POST" }));
  });

  it("gives up when the pod stays busy, and throws on other errors", async () => {
    const busy = (async () => new Response("{}", { status: 429 })) as unknown as typeof fetch;
    await expect(remoteOptimize({ url: "http://p", doFetch: busy, attempts: 3, sleep: async () => {} })(job)).rejects.toThrow("busy");
    const down = (async () => new Response("", { status: 502 })) as unknown as typeof fetch;
    await expect(remoteOptimize({ url: "http://p", doFetch: down })(job)).rejects.toThrow("502");
  });
});

describe("presigner", () => {
  it("signs for R2: https endpoint, region auto, only host signed so the pod may add content-type and cache-control", async () => {
    const p = presigner({ endpoint: "https://acct.r2.cloudflarestorage.com", bucket: "trigram-uploads", accessKeyId: "AK", secretAccessKey: "SK", region: "auto" }, "trigram-media");
    const u = new URL(await p.publish("media/p1/m1/model.glb"));
    expect(u.origin + u.pathname).toBe("https://acct.r2.cloudflarestorage.com/trigram-media/media/p1/m1/model.glb");
    expect(u.searchParams.get("X-Amz-Credential")).toMatch(/^AK\/\d{8}\/auto\/s3\/aws4_request$/);
    expect(u.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
  });
  it("signs one GET on the uploads bucket and PUTs on the public bucket, with an expiry and no secret in the URL", async () => {
    const cfg = { endpoint: "http://garage:3900", bucket: "uploads", accessKeyId: "GKabc", secretAccessKey: "s3cr3t", region: "garage" };
    const p = presigner(cfg, "media", 600);
    const get = new URL(await p.original("uploads/p1/m1/original.glb"));
    const put = new URL(await p.publish("media/p1/m1/model.glb"));
    expect(get.origin + get.pathname).toBe("http://garage:3900/uploads/uploads/p1/m1/original.glb");
    expect(put.origin + put.pathname).toBe("http://garage:3900/media/media/p1/m1/model.glb");
    for (const u of [get, put]) {
      expect(u.searchParams.get("X-Amz-Expires")).toBe("600");
      expect(u.searchParams.get("X-Amz-Signature")).toBeTruthy();
      expect(u.href).not.toContain("s3cr3t");
    }
  });
});

describe("poster renderer isolation", () => {
  it("lets Chromium reach only its own throwaway server", async () => {
    const { isLocalRequest } = await import("../../optimizer/poster");
    for (const ok of ["http://127.0.0.1:4100/model.glb", "data:image/png;base64,AA", "blob:http://127.0.0.1:4100/x"]) expect(isLocalRequest(ok, 4100)).toBe(true);
    for (const bad of ["http://127.0.0.1:4101/x", "http://localhost:4100/x", "https://127.0.0.1:4100/x", "http://169.254.169.254/latest", "https://acct.r2.cloudflarestorage.com/b/k", "file:///etc/passwd", "not a url"]) expect(isLocalRequest(bad, 4100)).toBe(false);
  });
});
