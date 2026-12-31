// Fails (exit 1) when the built bundle or the seed content is over budget. Run after `vite build`:
//   node --experimental-strip-types scripts/check-budgets.ts
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { analyzeBundle, checkBundle, checkContent, parseStaticImports, type Budgets, type Chunk, type Item } from "./budgets-lib.ts";

const root = path.resolve(import.meta.dirname, "..");
const budgets = JSON.parse(fs.readFileSync(path.join(root, "perf-budgets.json"), "utf8")) as Budgets;
const assets = path.join(root, "dist/assets");
const files = fs.readdirSync(assets).filter((f) => /\.(js|css)$/.test(f));
// Only dist/assets is scanned, so the service worker files (dist/sw.js, workbox-*.js) never count.
const chunks: Record<string, Chunk> = {};
for (const f of files) {
  const buf = fs.readFileSync(path.join(assets, f));
  chunks[f] = { gzip: gzipSync(buf).length, staticImports: f.endsWith(".js") ? parseStaticImports(buf.toString("utf8")) : [] };
}
if (!files.some((f) => f.startsWith("viewer-"))) throw new Error("no viewer chunk in dist/assets: run `npm run build` first");
const html = fs.readFileSync(path.join(root, "dist/index.html"), "utf8");
const indexRefs = [...html.matchAll(/(?:src|href)="\/assets\/([^"]+)"/g)].map((m) => m[1]);
const r = analyzeBundle(chunks, indexRefs);
const items = JSON.parse(fs.readFileSync(path.join(root, "seed/manifest.json"), "utf8")) as Item[];

const problems = [
  ...checkBundle({ entryGzip: r.entryGzip, engineGzip: r.engineGzip, lazyChunks: r.lazy }, budgets.bundle),
  ...checkContent(items, budgets.content),
];
console.log(`entry ${r.entryGzip} B gz (budget ${budgets.bundle.entryGzipBytes}):`);
for (const f of r.entry) console.log(`  ${f} ${chunks[f]?.gzip} B`);
console.log(`viewer ${r.engineGzip} B gz (budget ${budgets.bundle.engineGzipBytes}): ${r.viewer.join(", ")}`);
const generic = Object.entries(r.lazy).filter(([f]) => !f.startsWith("studio-"));
const studioFiles = Object.entries(r.lazy).filter(([f]) => f.startsWith("studio-"));
console.log(`studio ${studioFiles.reduce((n, [, v]) => n + v, 0)} B gz (budget ${budgets.bundle.studioChunkGzipBytes}): ${studioFiles.map(([f, v]) => `${f} ${v} B`).join(", ")}`);
const lazyTotal = generic.reduce((n, [, v]) => n + v, 0);
console.log(`lazy ${lazyTotal} B gz (budget ${budgets.bundle.lazyTotalGzipBytes}, per chunk ${budgets.bundle.lazyChunkGzipBytes}):`);
for (const [f, n] of generic) console.log(`  ${f} ${n} B`);
console.log(`${items.length} seed items checked`);
if (problems.length) {
  console.error("Over budget:\n" + problems.map((p) => "  " + p).join("\n"));
  process.exit(1);
}
