import { AwsClient } from "aws4fetch";
import type { PodJob, PodResult } from "../optimizer/process";
import type { AssetDocJob, AssetDocResult } from "../optimizer/assetProcess";
import type { SceneJob, SceneResult } from "../optimizer/sceneProcess";
import type { S3Config } from "./s3";

/** Presigned URLs for the optimizer pod: it gets one object per URL for a limited time, never the bucket keys. */
export function presigner(cfg: S3Config, publicBucket: string, ttlSeconds = 3600) {
  const aws = new AwsClient({ accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, service: "s3", region: cfg.region });
  const sign = async (method: "GET" | "PUT", bucket: string, key: string): Promise<string> => {
    const url = `${cfg.endpoint.replace(/\/$/, "")}/${encodeURIComponent(bucket)}/${key.split("/").map(encodeURIComponent).join("/")}?X-Amz-Expires=${ttlSeconds}`;
    return (await aws.sign(url, { method, aws: { signQuery: true } })).url;
  };
  return { original: (key: string) => sign("GET", cfg.bucket, key), publish: (key: string) => sign("PUT", publicBucket, key), asset: (key: string) => sign("GET", publicBucket, key) };
}

export interface ClientOptions {
  /** Cluster-internal address of the pod's Service. */
  url: string;
  doFetch?: typeof fetch;
  /** The pod answers 429 when all its slots are busy; wait and ask again, this many times. */
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Sends one job to the pod and waits for its result, queueing (retry with the pod's Retry-After) while it is busy. */
export const remoteOptimize = (o: ClientOptions): ((job: PodJob) => Promise<PodResult>) => remoteJob<PodJob, PodResult>(o);
/** The same channel for a scene compile (TRI-68). */
export const remoteCompile = (o: ClientOptions): ((job: SceneJob) => Promise<SceneResult>) => remoteJob<SceneJob, SceneResult>(o);
/** The same channel for an asset document compile (TRI-102). */
export const remoteCompileAsset = (o: ClientOptions): ((job: AssetDocJob) => Promise<AssetDocResult>) => remoteJob<AssetDocJob, AssetDocResult>(o);

function remoteJob<J, R>(o: ClientOptions): (job: J) => Promise<R> {
  const doFetch = o.doFetch ?? fetch;
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  return async (job) => {
    for (let n = 0; n < (o.attempts ?? 120); n++) {
      const res = await doFetch(`${o.url.replace(/\/$/, "")}/jobs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(job) });
      if (res.status === 429) {
        await res.body?.cancel();
        await sleep(Number(res.headers.get("retry-after") ?? 5) * 1000);
        continue;
      }
      if (!res.ok) throw new Error(`optimizer answered ${res.status}`);
      return (await res.json()) as R;
    }
    throw new Error("optimizer stayed busy");
  };
}
