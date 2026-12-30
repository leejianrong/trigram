// Builds the V1 seed set: downloads CC0/CC-BY sources, optimizes them, writes seed/out/* and seed/manifest.json.
// Usage: node scripts/seed/build.mjs [only-id ...]   Env: SEED_WORK (raw downloads, untrusted), default .seed-work
import fs from "node:fs/promises";
import path from "node:path";
import { Document, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, prune, textureCompress, meshopt, getBounds, mergeDocuments } from "@gltf-transform/functions";
import { MeshoptEncoder, MeshoptDecoder } from "meshoptimizer";
import sharp from "sharp";
import { transcodeSpz } from "@sparkjsdev/spark";

const SPACING = 3.2;
const ROOT = path.resolve(import.meta.dirname, "../..");
const WORK = path.resolve(process.env.SEED_WORK ?? path.join(ROOT, ".seed-work"));
const OUT = path.join(ROOT, "seed/out");
const src = JSON.parse(await fs.readFile(path.join(ROOT, "seed/sources.json"), "utf8"));
const only = new Set(process.argv.slice(2));
const want = (id) => only.size === 0 || only.has(id);

await MeshoptEncoder.ready;
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  "meshopt.encoder": MeshoptEncoder,
  "meshopt.decoder": MeshoptDecoder,
});
const manifestPath = path.join(ROOT, "seed/manifest.json");
const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8").catch(() => "[]"));
const put = (e) => {
  const i = manifest.findIndex((m) => m.id === e.id);
  if (i >= 0) manifest[i] = e;
  else manifest.push(e);
};
const get = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`${r.status} ${url}`); return Buffer.from(await r.arrayBuffer()); };

async function fetchPolyHaven(ph, res) {
  const dir = path.join(WORK, "ph", ph, res);
  const info = await (await fetch(`https://api.polyhaven.com/info/${ph}`)).json();
  const files = await (await fetch(`https://api.polyhaven.com/files/${ph}`)).json();
  const g = files.gltf[res].gltf;
  const todo = { [path.basename(g.url)]: g.url, ...Object.fromEntries(Object.entries(g.include).map(([k, v]) => [k, v.url])) };
  for (const [rel, url] of Object.entries(todo)) {
    const dest = path.join(dir, rel);
    if (!path.resolve(dest).startsWith(dir + path.sep)) throw new Error(`path escape: ${rel}`);
    try { await fs.access(dest); } catch { await fs.mkdir(path.dirname(dest), { recursive: true }); await fs.writeFile(dest, await get(url)); }
  }
  return { gltf: path.join(dir, path.basename(g.url)), info };
}
const authorOf = (info) => Object.keys(info.authors ?? {}).join(", ");

async function optimize(doc, texMax) {
  await doc.transform(
    dedup(), prune(),
    textureCompress({ encoder: sharp, targetFormat: "webp", resize: [texMax, texMax], quality: 80 }),
    meshopt({ encoder: MeshoptEncoder, level: "medium" }),
  );
}
async function writeGlb(doc, id) {
  await fs.mkdir(OUT, { recursive: true });
  const file = path.join(OUT, `${id}.glb`);
  await io.write(file, doc);
  return { file: `${id}.glb`, bytes: (await fs.stat(file)).size };
}
function tris(doc) {
  let n = 0;
  for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) n += (p.getIndices()?.getCount() ?? p.getAttribute("POSITION").getCount()) / 3;
  return Math.round(n);
}

const budget = JSON.parse(await fs.readFile(path.join(ROOT, "perf-budgets.json"), "utf8")).content;
for (const a of src.assets.filter((a) => want(a.id))) {
  let built;
  try {
    const { gltf, info } = await fetchPolyHaven(a.ph, a.res);
    const doc = await io.read(gltf);
    await optimize(doc, a.tex ?? 2048);
    const w = await writeGlb(doc, a.id);
    if (w.bytes > budget.maxGlbBytes || tris(doc) > budget.maxTriangles) throw new Error(`over budget (${w.bytes} B, ${tris(doc)} triangles)`);
    built = { doc, info, w };
  } catch (e) {
    console.warn("skip", a.id, String(e.message ?? e).slice(0, 100)); // a model without this resolution, or over the content budget, is left out
    continue;
  }
  const { doc, info, w } = built;
  put({ id: a.id, kind: "asset", title: info.name, format: "glb", ...w, triangles: tris(doc), license: "CC0-1.0", author: authorOf(info), source: `https://polyhaven.com/a/${a.ph}` });
  console.log("asset", a.id, (w.bytes / 1e6).toFixed(1), "MB");
}

for (const s of src.scenes.filter((s) => want(s.id))) {
  const doc = new Document();
  const buf = doc.createBuffer();
  const scene = doc.createScene(s.title);
  doc.getRoot().setDefaultScene(scene);
  // floor
  const half = (Math.ceil(Math.sqrt(s.parts.length)) * SPACING) / 2 + 1.5;
  const mat = doc.createMaterial("floor").setBaseColorFactor([0.03, 0.03, 0.04, 1]).setRoughnessFactor(0.95).setMetallicFactor(0);
  const pos = doc.createAccessor().setType("VEC3").setArray(new Float32Array([-half,0,-half, half,0,-half, half,0,half, -half,0,half])).setBuffer(buf);
  const nor = doc.createAccessor().setType("VEC3").setArray(new Float32Array([0,1,0, 0,1,0, 0,1,0, 0,1,0])).setBuffer(buf);
  const idx = doc.createAccessor().setType("SCALAR").setArray(new Uint16Array([0,2,1, 0,3,2])).setBuffer(buf);
  const prim = doc.createPrimitive().setAttribute("POSITION", pos).setAttribute("NORMAL", nor).setIndices(idx).setMaterial(mat);
  scene.addChild(doc.createNode("floor").setMesh(doc.createMesh("floor").addPrimitive(prim)));

  const credits = [];
  const cols = Math.ceil(Math.sqrt(s.parts.length));
  for (const [i, ph] of s.parts.entries()) {
    const { gltf, info } = await fetchPolyHaven(ph, "1k");
    const part = await io.read(gltf);
    const bb = getBounds(part.getRoot().getDefaultScene() ?? part.getRoot().listScenes()[0]);
    const size = Math.max(...bb.max.map((v, k) => v - bb.min[k]));
    const target = Math.min(Math.max(size, 0.5), 2.2); // keep human-scale, but never let a prop dwarf the room
    const k = size > 0 ? target / size : 1;
    const before = new Set(doc.getRoot().listScenes());
    mergeDocuments(doc, part);
    const merged = doc.getRoot().listScenes().find((x) => !before.has(x));
    const group = doc.createNode(ph).setScale([k, k, k]);
    const x = ((i % cols) - (cols - 1) / 2) * SPACING, z = (Math.floor(i / cols) - (cols - 1) / 2) * SPACING;
    group.setTranslation([x - ((bb.max[0] + bb.min[0]) / 2) * k, -bb.min[1] * k, z - ((bb.max[2] + bb.min[2]) / 2) * k]);
    for (const c of merged.listChildren()) { merged.removeChild(c); group.addChild(c); }
    merged.dispose();
    scene.addChild(group);
    credits.push({ name: info.name, author: authorOf(info), source: `https://polyhaven.com/a/${ph}`, license: "CC0-1.0" });
  }
  for (const acc of doc.getRoot().listAccessors()) acc.setBuffer(buf);
  for (const b of doc.getRoot().listBuffers()) if (b !== buf) b.dispose();
  await optimize(doc, 1024);
  const w = await writeGlb(doc, s.id);
  put({ id: s.id, kind: "world", title: s.title, format: "glb-scene", ...w, triangles: tris(doc), license: "CC0-1.0", author: "Poly Haven artists (see credits)", source: "https://polyhaven.com", credits });
  console.log("scene", s.id, (w.bytes / 1e6).toFixed(1), "MB", tris(doc), "tris");
}

const RAW = "https://raw.githubusercontent.com/marcelpadilla/splats/main/data";
for (const p of src.splats.filter((p) => want(p.id))) {
  const meta = JSON.parse((await get(`${RAW}/${p.padilla}/meta.json`)).toString());
  if (!meta.license_open) throw new Error(`${p.padilla} is not openly licensed`);
  const file = p.lod ? `${p.padilla}_${p.lod}.splat` : meta.file;
  const raw = await get(`${RAW}/${p.padilla}/${file}`);
  const { fileBytes } = await transcodeSpz({ inputs: [{ fileBytes: new Uint8Array(raw), pathOrUrl: file }] });
  await fs.mkdir(OUT, { recursive: true });
  await fs.writeFile(path.join(OUT, `${p.id}.spz`), fileBytes);
  await fs.writeFile(path.join(OUT, `${p.id}.thumb.png`), await get(`${RAW}/${p.padilla}/thumb.png`));
  const lod = p.lod ? meta.lods.find((l) => l.lod === p.lod) : meta;
  put({ id: p.id, kind: p.kind, title: meta.title, format: "spz", file: `${p.id}.spz`, bytes: fileBytes.length, splats: lod.splats, upAxis: meta.geometry?.up_axis ?? "+y", poster: `${p.id}.thumb.png`, license: meta.license, author: meta.author ?? "unknown", source: `https://github.com/marcelpadilla/splats/tree/main/data/${p.padilla}` });
  console.log("splat", p.id, (fileBytes.length / 1e6).toFixed(1), "MB", lod.splats, "splats");
}

await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
