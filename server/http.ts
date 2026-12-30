import http from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export type Handler = (req: Request) => Promise<Response>;
export interface HttpOptions {
  handler: Handler;
  /** Readiness check: resolves when the database is reachable. */
  ready: () => Promise<void>;
  /** Public origin to build request URLs from. Without it the Host and X-Forwarded-Proto headers decide. */
  publicOrigin: string | null;
}

/** Node's http server around a fetch-style handler. /healthz says the process is up; /readyz says it can reach its database. */
export function createHttpServer(o: HttpOptions): http.Server {
  return http.createServer(async (inc, out) => {
    try {
      if (inc.url === "/healthz") return void out.writeHead(200, { "content-type": "text/plain" }).end("ok");
      if (inc.url === "/readyz") {
        try {
          await o.ready();
          return void out.writeHead(200, { "content-type": "text/plain" }).end("ready");
        } catch {
          return void out.writeHead(503, { "content-type": "text/plain" }).end("not ready");
        }
      }
      const origin = o.publicOrigin ?? `${inc.headers["x-forwarded-proto"] === "https" ? "https" : "http"}://${inc.headers.host ?? "localhost"}`;
      const headers = new Headers();
      for (const [k, v] of Object.entries(inc.headers)) for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) headers.append(k, x);
      const body = inc.method === "GET" || inc.method === "HEAD" ? undefined : (Readable.toWeb(inc) as ReadableStream);
      const res = await o.handler(new Request(new URL(inc.url ?? "/", origin), { method: inc.method, headers, body, duplex: "half" } as RequestInit));
      const outHeaders: Record<string, string> = {};
      res.headers.forEach((v, k) => (outHeaders[k] = v));
      out.writeHead(res.status, outHeaders);
      if (!res.body || inc.method === "HEAD") return void out.end();
      await pipeline(Readable.fromWeb(res.body as never), out);
    } catch (e) {
      console.error("request failed", e);
      if (!out.headersSent) out.writeHead(500, { "content-type": "text/plain" });
      out.end("Something went wrong");
    }
  });
}
