import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp",
  ".jpg": "image/jpeg", ".ico": "image/x-icon", ".woff2": "font/woff2", ".ttf": "font/ttf", ".glb": "model/gltf-binary", ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8", ".map": "application/json",
};

/** The built app from `dir`, shaped like Cloudflare's ASSETS binding: a file if it exists, the app page for any other path without an extension, 404 otherwise. */
export function staticAssets(dir: string): { fetch(input: Request | URL | string): Promise<Response> } {
  const root = path.resolve(dir);
  const page = path.join(root, "index.html");
  const file = (p: string): string | null => {
    try {
      return fs.statSync(p).isFile() ? p : null;
    } catch {
      return null;
    }
  };
  return {
    async fetch(input) {
      const req = input instanceof Request ? input : new Request(input);
      const pathname = new URL(req.url).pathname;
      let rel: string;
      try {
        rel = decodeURIComponent(pathname);
      } catch {
        return new Response("Bad request", { status: 400 });
      }
      if (rel.includes("\0")) return new Response("Bad request", { status: 400 });
      const target = path.resolve(root, "." + rel);
      if (target !== root && !target.startsWith(root + path.sep)) return new Response("Not found", { status: 404 }); // ../ cannot leave the app folder
      let found = rel.endsWith("/") ? null : file(target);
      if (!found && !path.extname(rel)) found = file(page); // client-side routes open the app
      if (!found) return new Response("Not found", { status: 404 });
      const rootPage = found === page;
      const hashed = pathname.startsWith("/assets/");
      const stat = fs.statSync(found);
      const headers = new Headers({
        "content-type": TYPES[path.extname(found).toLowerCase()] ?? "application/octet-stream",
        "content-length": String(stat.size),
        // Hashed bundles never change; the app page, service worker and manifest must be re-checked so a deploy reaches people.
        "cache-control": hashed ? "public, max-age=31536000, immutable" : rootPage || /^\/(sw\.js|workbox-.*|manifest\.webmanifest|registerSW\.js)$/.test(pathname) ? "no-cache" : "public, max-age=3600",
        etag: `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`, // revalidation answers 304 instead of resending the file
      });
      const sent = req.headers.get("if-none-match");
      if (sent && sent.split(",").some((t) => t.trim() === headers.get("etag"))) {
        headers.delete("content-length");
        headers.delete("content-type");
        return new Response(null, { status: 304, headers });
      }
      if (req.method === "HEAD") return new Response(null, { headers });
      return new Response(Readable.toWeb(fs.createReadStream(found)) as ReadableStream, { headers });
    },
  };
}
