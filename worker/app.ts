import { DEFAULT_MEDIA_BASE } from "../src/config";
import { parseManifest } from "../src/feed/manifest";
import { API_CACHE_CONTROL } from "./cache";
import { postIdFromPath, renderPost } from "../src/share";
import { handleApi, type ApiEnv } from "./api/router";
import { ApiError, errorResponse } from "./api/errors";

export interface AppEnv extends ApiEnv {
  ASSETS: { fetch(input: Request | URL | string): Promise<Response> };
  /** Where manifest.json lives, for share previews. Defaults to the seed bucket. */
  MEDIA_BASE?: string;
}

/** The whole app as one fetch handler: static app from ASSETS, /api/v1, and /p/<id> answered with the app page plus that post's preview tags.
 *  The Cloudflare Worker and the Node server (server/) both call this, so the two cannot drift. */
export async function handleRequest(request: Request, env: AppEnv): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/")) {
    const res = url.pathname.startsWith("/api/v1/") || url.pathname === "/api/v1" ? await handleApi(request, env) : errorResponse(new ApiError("not_found", "No such endpoint"));
    if (!res.headers.has("cache-control")) res.headers.set("cache-control", API_CACHE_CONTROL); // a CDN rule must never find an API answer cacheable
    return res;
  }
  const id = postIdFromPath(url.pathname);
  if (!id || request.method !== "GET") return env.ASSETS.fetch(request);
  const page = await env.ASSETS.fetch(new URL("/", url));
  const base = (env.MEDIA_BASE ?? DEFAULT_MEDIA_BASE).replace(/\/$/, "");
  try {
    const res = await fetch(`${base}/manifest.json`, { cf: { cacheTtl: 60, cacheEverything: true } } as RequestInit);
    if (!res.ok) return page;
    const item = parseManifest(await res.json(), base).find((i) => i.id === id);
    if (!item) return page; // unknown post: the app opens at the feed
    return new Response(renderPost(await page.text(), item, url.origin), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=60" } });
  } catch {
    return page;
  }
}
