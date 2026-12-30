import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { optimizeGlb } from "../../optimizer/optimize";
import { validateUpload } from "../../worker/validate";
import budgets from "../../perf-budgets.json";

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
