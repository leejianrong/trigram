import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { optimizeGlb } from "../../optimizer/optimize";
import { validateUpload } from "../../worker/validate";
import budgets from "../../perf-budgets.json";
import { parseAmbient, parseMusic, parseNear } from "../../src/audio/declare";
import { parseBehaviors } from "../../src/feed/behaviors";
import { parseBurst, parseEmit } from "../../src/feed/particles";
import { parseTap } from "../../src/feed/tap";

/** Every extras key a node may carry, with the viewer's own parser (a typo in a world script parses to nothing). */
const EXTRAS: Record<string, (v: unknown) => unknown> = {
  behavior: (v) => (parseBehaviors(v).length ? v : null),
  tap: parseTap, ambient: parseAmbient, near: parseNear, music: parseMusic, emit: parseEmit, burst: parseBurst,
  pivot: (v) => (Array.isArray(v) && v.length === 3 ? v : null),
};
/** ADR-0012: a world keeps at most this many separate nodes, everything else is joined by material. */
const MAX_NODES = 64;

function gltfNodes(data: Uint8Array): { name?: string; extras?: Record<string, unknown> }[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return JSON.parse(new TextDecoder().decode(data.subarray(20, 20 + view.getUint32(12, true)))).nodes ?? [];
}

/** Authored content must stay phone-friendly: well under the CI triangle cap. */
const SETS = [
  { dir: "worlds", maxTriangles: 150_000 },
  { dir: "props", maxTriangles: 15_000 },
];

for (const { dir: name, maxTriangles } of SETS) {
  const dir = path.resolve(import.meta.dirname, "../..", name);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".glb"));
  describe(`crafted content (${name}/*.glb)`, () => {
    it("has at least one file", () => expect(files.length).toBeGreaterThan(0));
    for (const f of files) {
      it(`${f} declares only extras the viewer parses, in at most ${MAX_NODES} nodes`, () => {
        const nodes = gltfNodes(new Uint8Array(fs.readFileSync(path.join(dir, f))));
        expect(nodes.length).toBeLessThanOrEqual(MAX_NODES);
        for (const n of nodes)
          for (const [key, value] of Object.entries(n.extras ?? {})) {
            const parse = EXTRAS[key];
            expect(parse, `${n.name}: unknown extras key "${key}"`).toBeDefined();
            expect(parse!(value), `${n.name}.${key} = ${JSON.stringify(value)}`).toBeTruthy();
          }
      });
      it(`${f} passes the validator and stays inside the budgets`, async () => {
        const data = new Uint8Array(fs.readFileSync(path.join(dir, f)));
        const verdict = await validateUpload(f, data.length, data);
        expect(verdict).toMatchObject({ ok: true });
        const out = await optimizeGlb(data);
        expect(out.triangles ?? 0).toBeLessThanOrEqual(maxTriangles);
        expect(out.triangles ?? 0).toBeLessThanOrEqual(
          budgets.content.maxTriangles,
        );
        expect(out.bytes.length).toBeLessThanOrEqual(
          budgets.content.maxGlbBytes,
        );
      });
    }
  });
}
