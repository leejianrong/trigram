// Fails (exit 1) when the built bundle or the seed content is over budget. Run after `vite build`:
//   node --experimental-strip-types scripts/check-budgets.ts
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { checkBundle, checkContent, type Budgets, type Item } from "./budgets-lib.ts";

const root = path.resolve(import.meta.dirname, "..");
const budgets = JSON.parse(fs.readFileSync(path.join(root, "perf-budgets.json"), "utf8")) as Budgets;
const assets = path.join(root, "dist/assets");
const gz = (f: string) => gzipSync(fs.readFileSync(path.join(assets, f))).length;
const files = fs.readdirSync(assets);
const engine = files.find((f) => f.startsWith("viewer-") && f.endsWith(".js"));
if (!engine) throw new Error("no viewer chunk in dist/assets: run `npm run build` first");
const entry = files.filter((f) => !f.startsWith("viewer-") && /\.(js|css)$/.test(f)).reduce((n, f) => n + gz(f), 0);
const items = JSON.parse(fs.readFileSync(path.join(root, "seed/manifest.json"), "utf8")) as Item[];

const problems = [...checkBundle({ entryGzip: entry, engineGzip: gz(engine) }, budgets.bundle), ...checkContent(items, budgets.content)];
console.log(`entry ${entry} B gz (budget ${budgets.bundle.entryGzipBytes}), engine ${gz(engine)} B gz (budget ${budgets.bundle.engineGzipBytes}), ${items.length} seed items checked`);
if (problems.length) {
  console.error("Over budget:\n" + problems.map((p) => "  " + p).join("\n"));
  process.exit(1);
}
