// Adds the N most-downloaded Poly Haven models (CC0) that are not in seed/sources.json yet, within the content budget.
//   node scripts/seed/pick.mjs 180
import fs from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const file = path.join(ROOT, "seed/sources.json");
const src = JSON.parse(await fs.readFile(file, "utf8"));
const budget = JSON.parse(await fs.readFile(path.join(ROOT, "perf-budgets.json"), "utf8")).content;
const n = Number(process.argv[2] ?? 180);
const have = new Set(src.assets.map((a) => a.ph));
const all = await (await fetch("https://api.polyhaven.com/assets?t=models")).json();
const pick = Object.entries(all)
  .filter(([id, a]) => !have.has(id) && a.polycount <= budget.maxTriangles / 2 && (a.max_resolution?.[0] ?? 0) >= 1024)
  .sort((a, b) => (b[1].download_count ?? 0) - (a[1].download_count ?? 0))
  .slice(0, n);
for (const [id] of pick) src.assets.push({ id: id.toLowerCase().replace(/[^a-z0-9]+/g, "-"), ph: id, res: "1k", tex: 1024 });
await fs.writeFile(file, JSON.stringify(src, null, 2) + "\n");
console.log(`added ${pick.length} models, ${src.assets.length} assets in total`);
