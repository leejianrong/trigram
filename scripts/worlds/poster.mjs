// Renders a poster for a world glb. Usage: node scripts/worlds/poster.mjs <in.glb> <out.webp> [--world]
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { chromium } from "@playwright/test";
import sharp from "sharp";

const ROOT = path.resolve(import.meta.dirname, "../..");
const [input, output] = process.argv.slice(2);
const world = process.argv.includes("--world");
const glb = path.resolve(input);
const server = http.createServer(async (req, res) => {
  const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = p === "/model.glb" ? glb : p.startsWith("/node_modules/three/") || p === "/optimizer/poster.html" ? path.join(ROOT, p) : null;
  if (!file) return void res.writeHead(404).end();
  let body; try { body = await fs.readFile(file); } catch { return void res.writeHead(404).end(); }
  res.writeHead(200, { "content-type": file.endsWith(".glb") ? "model/gltf-binary" : file.endsWith(".html") ? "text/html" : "text/javascript" }).end(body);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 720, height: 1280 } });
  page.on("pageerror", (e) => console.error("pageerror", e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/optimizer/poster.html?src=/model.glb${world ? "&world=1" : ""}`);
  await page.waitForFunction(() => document.title === "done", null, { timeout: 60000 });
  await sharp(await page.screenshot()).webp({ quality: 82 }).toFile(output);
  console.log("poster", output, (await fs.stat(output)).size, "bytes");
} finally { await browser.close(); server.close(); }
