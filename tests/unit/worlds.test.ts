import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { optimizeGlb } from "../../optimizer/optimize";
import { validateUpload } from "../../worker/validate";
import budgets from "../../perf-budgets.json";

const dir = path.resolve(import.meta.dirname, "../../worlds");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".glb"));
/** Authored worlds must stay phone-friendly: well under the CI triangle cap. */
const WORLD_TRIANGLES = 150_000;

describe("crafted worlds (worlds/*.glb)", () => {
  it("has at least one world", () => expect(files.length).toBeGreaterThan(0));
  for (const f of files) {
    it(`${f} passes the validator and stays inside the budgets`, async () => {
      const data = new Uint8Array(fs.readFileSync(path.join(dir, f)));
      const verdict = await validateUpload(f, data.length, data);
      expect(verdict).toMatchObject({ ok: true });
      const out = await optimizeGlb(data);
      expect(out.triangles ?? 0).toBeLessThanOrEqual(WORLD_TRIANGLES);
      expect(out.triangles ?? 0).toBeLessThanOrEqual(budgets.content.maxTriangles);
      expect(out.bytes.length).toBeLessThanOrEqual(budgets.content.maxGlbBytes);
    });
  }
});
