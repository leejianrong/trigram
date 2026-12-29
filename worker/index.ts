import { DEFAULT_MEDIA_BASE } from "../src/config";
import { parseManifest } from "../src/feed/manifest";
import { postIdFromPath, renderPost } from "../src/share";
import { handleApi, type ApiEnv } from "./api/router";
import { ApiError, errorResponse } from "./api/errors";

interface Env extends ApiEnv {
  ASSETS: { fetch(input: Request | URL | string): Promise<Response> };
}

/** Static app from ASSETS; /api/v1 is the JSON API; /p/<id> is answered with the app page plus that post's preview tags. */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) return url.pathname.startsWith("/api/v1/") || url.pathname === "/api/v1" ? handleApi(request, env) : errorResponse(new ApiError("not_found", "No such endpoint"));
    const id = postIdFromPath(url.pathname);
    if (!id || request.method !== "GET") return env.ASSETS.fetch(request);
    const page = await env.ASSETS.fetch(new URL("/", url));
    try {
      const res = await fetch(`${DEFAULT_MEDIA_BASE}/manifest.json`, { cf: { cacheTtl: 60, cacheEverything: true } } as RequestInit);
      if (!res.ok) return page;
      const item = parseManifest(await res.json(), DEFAULT_MEDIA_BASE).find((i) => i.id === id);
      if (!item) return page; // unknown post: the app opens at the feed
      return new Response(renderPost(await page.text(), item, url.origin), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=60" } });
    } catch {
      return page;
    }
  },
};
