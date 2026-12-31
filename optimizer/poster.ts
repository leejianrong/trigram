import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { chromium } from "@playwright/test";
import sharp from "sharp";
import type { Optimized } from "./optimize";

const ROOT = path.resolve(import.meta.dirname, "..");

/**
 * Renders a 720x1280 webp poster. A glb is drawn with three.js in headless Chromium; the page and the file are served from a
 * throwaway local server. Splat files get a plain card for now: drawing them needs a real GPU, see docs/optimizer.md.
 */
export async function renderPoster(o: Optimized): Promise<Uint8Array> {
  if (o.format !== "glb") return sharp({ create: { width: 720, height: 1280, channels: 3, background: "#14141c" } }).webp({ quality: 80 }).toBuffer();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/model.glb") return void res.writeHead(200, { "content-type": "model/gltf-binary" }).end(o.bytes);
    const file = url.pathname === "/optimizer/poster.html" || url.pathname.startsWith("/node_modules/three/") ? path.join(ROOT, decodeURIComponent(url.pathname)) : null;
    if (!file || !path.resolve(file).startsWith(ROOT)) return void res.writeHead(404).end();
    try {
      const type = file.endsWith(".html") ? "text/html" : "text/javascript";
      res.writeHead(200, { "content-type": type }).end(await fs.readFile(file));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch({ args: process.env.CHROMIUM_NO_SANDBOX ? ["--no-sandbox"] : [] }); // the pod is the sandbox: seccomp blocks the one Chromium makes
  try {
    const page = await browser.newPage({ viewport: { width: 720, height: 1280 } });
    await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/optimizer/poster.html?src=/model.glb`);
    await page.waitForFunction(() => document.title === "done", null, { timeout: 60_000 });
    return await sharp(await page.screenshot()).webp({ quality: 82 }).toBuffer();
  } finally {
    await browser.close();
    server.close();
  }
}
