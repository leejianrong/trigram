// Optimizes worlds/<id>.glb (or props/<id>.glb for an asset) and its poster into seed/out and adds (or replaces) the manifest entry, placed first.
// Usage: node --experimental-strip-types scripts/worlds/add-to-seed.ts <id> "<Title>" [file-stem] [world|asset]
// R2 objects are cached for a year, so a changed world gets a new file stem (island-2) and the manifest points at it.
import fs from "node:fs";
import path from "node:path";
import { optimizeGlb } from "../../optimizer/optimize.ts";

const [id, title, stemArg, kindArg] = process.argv.slice(2);
const kind = kindArg === "asset" ? "asset" : "world";
const dir = kind === "asset" ? "props" : "worlds";
const stem = stemArg ?? id;
const root = path.resolve(import.meta.dirname, "../..");
const out = await optimizeGlb(new Uint8Array(fs.readFileSync(path.join(root, dir, `${id}.glb`))));
fs.writeFileSync(path.join(root, "seed/out", `${stem}.glb`), out.bytes);
fs.copyFileSync(path.join(root, dir, `${id}.poster.webp`), path.join(root, "seed/out", `${stem}.poster.webp`));
const file = path.join(root, "seed/manifest.json");
const manifest = JSON.parse(fs.readFileSync(file, "utf8")).filter((m: { id: string }) => m.id !== id);
manifest.unshift({ id, kind, title, format: kind === "asset" ? "glb" : "glb-scene", file: `${stem}.glb`, bytes: out.bytes.length, triangles: out.triangles, poster: `${stem}.poster.webp`, license: "CC0-1.0", author: "Trigram", source: `https://github.com/leejianrong/trigram/blob/main/${dir}/${id}.glb` });
fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n");
console.log(id, out.bytes.length, "bytes", out.triangles, "triangles");
