import { DEFAULT_MEDIA_BASE } from "../src/config";
import { parseManifest } from "../src/feed/manifest";
import { API_CACHE_CONTROL } from "./cache";
import { postIdFromPath, renderPost, type PreviewItem } from "../src/share";
import { handleApi, type ApiEnv } from "./api/router";
import { getDeliveredPost, setMediaPublicBase } from "./api/posts";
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
  const html = (item: PreviewItem, cache = "public, max-age=60") => new Response(renderPost(pageText, item, url.origin), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": cache } });
  const pageText = await page.clone().text();
  try {
    const res = await fetch(`${base}/manifest.json`, { cf: { cacheTtl: 60, cacheEverything: true } } as RequestInit);
    const seed = res.ok ? parseManifest(await res.json(), base).find((i) => i.id === id) : undefined;
    if (seed) return html(seed);
  } catch { /* the seed manifest is unreachable: an API post can still have a preview */ }
  try {
    // An API post (TRI-91): only what the feed could show. A draft, removed, hidden or taken-down post, or one by a disabled account, gets the plain page: no title, no poster.
    setMediaPublicBase(env.MEDIA_PUBLIC_BASE);
    const post = env.DB ? await getDeliveredPost(env.DB, id) : null;
    if (post?.media) return (html({ id: post.id, kind: post.kind, title: post.title, posterUrl: post.media.poster_url, license: post.license, author: post.owner_name || post.owner_handle }, "no-cache")); // a takedown must show at once
  } catch { /* no database: the app opens at the feed */ }
  return page;
}
