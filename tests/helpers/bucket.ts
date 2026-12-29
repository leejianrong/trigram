import type { Bucket } from "../../worker/api/media";

/** In-memory R2 stand-in. Reads the whole stream, like R2 does, and records every key written. */
export function memoryBucket(): Bucket & { keys(): string[]; size(key: string): number | undefined } {
  const files = new Map<string, Uint8Array>();
  return {
    async put(key, body) {
      const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body instanceof ArrayBuffer ? new Uint8Array(body) : new Uint8Array(await new Response(body).arrayBuffer());
      files.set(key, bytes);
    },
    async head(key) {
      const f = files.get(key);
      return f ? { size: f.length } : null;
    },
    keys: () => [...files.keys()],
    size: (key) => files.get(key)?.length,
  };
}
