// Tiles the inspect_glb.py renders into one image per object: node scripts/worlds/sheet.mjs <dir>
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
const dir = process.argv[2];
const names = [...new Set(fs.readdirSync(dir).filter((f) => f.endsWith("-0.png")).map((f) => f.slice(0, -6)))];
for (const n of names) {
  const tiles = await Promise.all([0, 1, 2].map(async (i) => ({ input: await sharp(path.join(dir, `${n}-${i}.png`)).resize(420, 420).toBuffer(), left: i * 420, top: 0 })));
  await sharp({ create: { width: 1260, height: 420, channels: 3, background: "#fff" } }).composite(tiles).png().toFile(path.join(dir, `sheet-${n}.png`));
}
console.log(names.length, "sheets");
