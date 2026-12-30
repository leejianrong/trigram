// Optimizes worlds/<id>.glb and its poster into seed/out and adds (or replaces) the manifest entry, placed first.
// Usage: node --experimental-strip-types scripts/worlds/add-to-seed.ts <id> "<Title>"
import fs from "node:fs";
import path from "node:path";
import { optimizeGlb } from "../../optimizer/optimize.ts";

const [id, title] = process.argv.slice(2);
const root = path.resolve(import.meta.dirname, "../..");
const out = await optimizeGlb(new Uint8Array(fs.readFileSync(path.join(root, "worlds", `${id}.glb`))));
fs.writeFileSync(path.join(root, "seed/out", `${id}.glb`), out.bytes);
fs.copyFileSync(path.join(root, "worlds", `${id}.poster.webp`), path.join(root, "seed/out", `${id}.poster.webp`));
const file = path.join(root, "seed/manifest.json");
const manifest = JSON.parse(fs.readFileSync(file, "utf8")).filter((m: { id: string }) => m.id !== id);
manifest.unshift({ id, kind: "world", title, format: "glb-scene", file: `${id}.glb`, bytes: out.bytes.length, triangles: out.triangles, poster: `${id}.poster.webp`, license: "CC0-1.0", author: "Trigram", source: `https://github.com/leejianrong/trigram/blob/main/worlds/${id}.glb` });
fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n");
console.log(id, out.bytes.length, "bytes", out.triangles, "triangles");
