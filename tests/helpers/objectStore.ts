import { processJob, type PodJob, type ProcessDeps } from "../../optimizer/process";
import type { JobDeps } from "../../optimizer/job";
import type { Optimized } from "../../optimizer/optimize";
import { memoryBucket } from "./bucket";

export const STORE = "https://garage.test";

/** A fetch that speaks to two in-memory buckets (`/uploads/...`, `/media/...`) like presigned Garage URLs, and records every request. */
export function fakeStore() {
  const uploads = memoryBucket();
  const publicMedia = memoryBucket();
  const requests: { method: string; url: string }[] = [];
  const fakeFetch = (async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    requests.push({ method, url: String(input) });
    const url = new URL(String(input));
    const [, bucket, ...rest] = url.pathname.split("/");
    const store = bucket === "uploads" ? uploads : bucket === "media" ? publicMedia : null;
    if (!store || url.origin !== STORE) return new Response("no", { status: 403 });
    const key = rest.join("/");
    if (method === "PUT") return await store.put(key, init.body as Uint8Array), new Response(null, { status: 200 });
    const object = await store.get(key);
    return object ? new Response(await object.arrayBuffer()) : new Response(null, { status: 404 });
  }) as typeof fetch;
  return { uploads, publicMedia, requests, fetch: fakeFetch };
}

export const url = (bucket: "uploads" | "media", key: string) => `${STORE}/${bucket}/${key}`;
export const presign: JobDeps["presign"] = { original: async (k) => url("uploads", k), publish: async (k) => url("media", k) };

/** The pod's job runner, called in-process with a fake poster unless told otherwise. */
export function inProcessPod(fetch: typeof globalThis.fetch, poster: ProcessDeps["poster"] = async (_: Optimized) => new Uint8Array([1, 2, 3])) {
  return (job: PodJob) => processJob({ fetch, poster, allowedOrigin: STORE }, job);
}
