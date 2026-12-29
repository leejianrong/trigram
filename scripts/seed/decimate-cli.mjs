// node scripts/seed/decimate-cli.mjs in.ply out.spz 500000   (decimate a 3DGS .ply to N splats, then transcode to SPZ)
import fs from "node:fs/promises";
import { transcodeSpz } from "@sparkjsdev/spark";
import { decimatePly } from "./decimate.ts";

const [input, output, n] = process.argv.slice(2);
if (!input || !output || !Number(n)) throw new Error("usage: decimate-cli.mjs in.ply out.spz N");
const ply = decimatePly(new Uint8Array(await fs.readFile(input)), Number(n));
const { fileBytes } = await transcodeSpz({ inputs: [{ fileBytes: ply, pathOrUrl: "in.ply" }] });
await fs.writeFile(output, fileBytes);
console.log(`${n} splats -> ${(fileBytes.length / 1e6).toFixed(1)} MB`);
