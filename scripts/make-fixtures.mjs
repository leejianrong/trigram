// Generates tiny deterministic 3D fixtures for e2e tests so they never touch the network.
import fs from "node:fs/promises";
import path from "node:path";
import { Document, NodeIO } from "@gltf-transform/core";
import sharp from "sharp";
import { transcodeSpz } from "@sparkjsdev/spark";

const OUT = path.resolve(import.meta.dirname, "../tests/fixtures");
await fs.mkdir(OUT, { recursive: true });

async function sphereGlb(file, segs) {
  const doc = new Document();
  const buf = doc.createBuffer();
  const pos = [], nor = [], uv = [], idx = [];
  for (let y = 0; y <= segs; y++) for (let x = 0; x <= segs; x++) {
    const v = y / segs, u = x / segs, phi = v * Math.PI, th = u * 2 * Math.PI;
    const p = [Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th)];
    pos.push(...p); nor.push(...p); uv.push(u, v);
  }
  for (let y = 0; y < segs; y++) for (let x = 0; x < segs; x++) {
    const a = y * (segs + 1) + x, b = a + segs + 1;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const acc = (type, arr) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);
  const tex = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#c84" } }).png().toBuffer();
  const texture = doc.createTexture("t").setImage(new Uint8Array(tex)).setMimeType("image/png");
  const mat = doc.createMaterial("m").setBaseColorTexture(texture);
  const prim = doc.createPrimitive()
    .setAttribute("POSITION", acc("VEC3", new Float32Array(pos)))
    .setAttribute("NORMAL", acc("VEC3", new Float32Array(nor)))
    .setAttribute("TEXCOORD_0", acc("VEC2", new Float32Array(uv)))
    .setIndices(acc("SCALAR", new Uint16Array(idx)))
    .setMaterial(mat);
  const node = doc.createNode("s").setMesh(doc.createMesh("s").addPrimitive(prim));
  doc.createScene("s").addChild(node);
  await new NodeIO().write(path.join(OUT, file), doc);
}
await sphereGlb("sphere.glb", 24);

// 3000 deterministic splats on a sphere, in the antimatter15 .splat layout (32 bytes each), then SPZ.
const N = 3000, raw = Buffer.alloc(N * 32);
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
for (let i = 0; i < N; i++) {
  const th = rnd() * 2 * Math.PI, z = rnd() * 2 - 1, r = Math.sqrt(1 - z * z), o = i * 32;
  raw.writeFloatLE(r * Math.cos(th), o); raw.writeFloatLE(z, o + 4); raw.writeFloatLE(r * Math.sin(th), o + 8);
  for (let k = 0; k < 3; k++) raw.writeFloatLE(0.03, o + 12 + k * 4);
  raw[o + 24] = 80 + Math.floor(rnd() * 175); raw[o + 25] = 120; raw[o + 26] = 200; raw[o + 27] = 255;
  raw[o + 28] = 255; raw[o + 29] = 128; raw[o + 30] = 128; raw[o + 31] = 128;
}
const { fileBytes } = await transcodeSpz({ inputs: [{ fileBytes: new Uint8Array(raw), pathOrUrl: "f.splat" }] });
await fs.writeFile(path.join(OUT, "points.spz"), fileBytes);

await sharp({ create: { width: 180, height: 320, channels: 3, background: "#223" } }).webp().toFile(path.join(OUT, "poster.webp"));

// Manifest in the same shape as seed/manifest.json, 20 items cycling over the three files.
const kinds = [["sphere.glb", "glb", "asset"], ["points.spz", "spz", "world"], ["sphere.glb", "glb-scene", "world"]];
const manifest = Array.from({ length: 20 }, (_, i) => {
  const [file, format, kind] = kinds[i % 3];
  return { id: `fx-${i}`, kind, title: `Fixture ${i}`, format, file, poster: "poster.webp", bytes: 0, license: "CC0-1.0", author: "test", upAxis: "+y" };
});
await fs.writeFile(path.join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
