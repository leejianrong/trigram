import { AwsClient } from "aws4fetch";
import type { Bucket } from "../worker/api/media";

export interface S3Config {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

/** The private uploads bucket on any S3-compatible store (Garage at home, S3 or GCS later; ADR-0011). Path-style URLs. */
export function s3Bucket(cfg: S3Config, doFetch: typeof fetch = fetch): Bucket {
  const aws = new AwsClient({ accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, service: "s3", region: cfg.region });
  const url = (key: string) => `${cfg.endpoint.replace(/\/$/, "")}/${encodeURIComponent(cfg.bucket)}/${key.split("/").map(encodeURIComponent).join("/")}`;
  const send = async (u: string, init: RequestInit): Promise<Response> => doFetch(await aws.sign(u, init));
  const fail = async (what: string, res: Response): Promise<never> => {
    throw new Error(`S3 ${what} failed: ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
  };
  return {
    async put(key, body, opts) {
      const headers: Record<string, string> = { "content-type": opts?.httpMetadata?.contentType ?? "application/octet-stream" };
      let payload: BodyInit = body as BodyInit;
      if (body instanceof ReadableStream) {
        if (opts?.size === undefined) throw new Error("S3 upload of a stream needs its size");
        headers["content-length"] = String(opts.size);
        headers["x-amz-content-sha256"] = "UNSIGNED-PAYLOAD"; // a stream cannot be hashed before it is sent
      } else if (typeof body === "string") payload = body;
      const res = await send(url(key), { method: "PUT", headers, body: payload, duplex: "half" } as RequestInit);
      if (!res.ok) await fail("put", res);
      await res.body?.cancel();
      return undefined;
    },
    async head(key) {
      const res = await send(url(key), { method: "HEAD" });
      if (res.status === 404) return null;
      if (!res.ok) await fail("head", res);
      return { size: Number(res.headers.get("content-length")) };
    },
    async get(key, opts) {
      const headers: Record<string, string> = opts?.range ? { range: `bytes=${opts.range.offset}-${opts.range.offset + opts.range.length - 1}` } : {};
      const res = await send(url(key), { method: "GET", headers });
      if (res.status === 404) return null;
      if (!res.ok) await fail("get", res);
      return { arrayBuffer: () => res.arrayBuffer(), ...(res.body ? { body: res.body } : {}) };
    },
    async delete(key) {
      const res = await send(url(key), { method: "DELETE" });
      if (!res.ok && res.status !== 404) await fail("delete", res);
      await res.body?.cancel();
      return undefined;
    },
  };
}
