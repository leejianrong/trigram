// Renders posters (PNG to webp) for every glTF in seed/manifest.json. Splat posters come from the dataset thumbnails.
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { chromium } from "@playwright/test";
import sharp from "sharp";

const ROOT = path.resolve(import.meta.dirname, "../..");
const manifestPath = path.join(ROOT, "seed/manifest.json");
const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
const types = { ".html": "text/html", ".js": "text/javascript", ".glb": "model/gltf-binary", ".png": "image/png" };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const rel = decodeURIComponent(url.pathname);
  const file = rel.startsWith("/seed/out/") ? path.join(ROOT, rel) : rel.startsWith("/node_modules/three/") || rel === "/optimizer/poster.html" ? path.join(ROOT, rel) : null;
  if (!file || !path.resolve(file).startsWith(ROOT)) { res.writeHead(404).end(); return; }
  try { const b = await fs.readFile(file); res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" }).end(b); } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 720, height: 1280 } });
page.on("pageerror", (e) => console.error("pageerror", e.message));
for (const m of manifest) {
  const out = path.join(ROOT, "seed/out", `${m.id}.poster.webp`);
  if (!process.argv.includes("--all") && (await fs.stat(out).catch(() => null))) { m.poster = `${m.id}.poster.webp`; continue; } // already rendered; --all redoes every poster
  if (m.format === "spz") {
    await sharp(path.join(ROOT, "seed/out", `${m.id}.thumb.png`)).resize(720, 1280, { fit: "contain", background: "#14141c" }).webp({ quality: 82 }).toFile(out);
  } else {
    await page.goto(`${base}/optimizer/poster.html?src=/seed/out/${m.file}${m.kind === "world" ? "&world=1" : ""}`);
    await page.waitForFunction(() => document.title === "done", null, { timeout: 60000 });
    await sharp(await page.screenshot()).webp({ quality: 82 }).toFile(out);
  }
  m.poster = `${m.id}.poster.webp`;
  console.log("poster", m.id, (await fs.stat(out)).size, "bytes");
}
await browser.close();
server.close();
await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
