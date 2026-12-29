import { describe, expect, it } from "vitest";
import { decimatePly, importance, parsePlyHeader, topIndices } from "../../scripts/seed/decimate";

/** A tiny 3DGS-shaped PLY: x, opacity, scale_0..2 per vertex. */
function makePly(rows: number[][]): Uint8Array {
  const header = `ply\nformat binary_little_endian 1.0\nelement vertex ${rows.length}\nproperty float x\nproperty float opacity\nproperty float scale_0\nproperty float scale_1\nproperty float scale_2\nend_header\n`;
  const head = new TextEncoder().encode(header);
  const body = new Float32Array(rows.flat());
  const out = new Uint8Array(head.length + body.byteLength);
  out.set(head);
  out.set(new Uint8Array(body.buffer), head.length);
  return out;
}

describe("splat decimation", () => {
  it("ranks opaque, large splats above faint or tiny ones", () => {
    expect(importance(5, [0, 0, 0])).toBeGreaterThan(importance(-5, [0, 0, 0]));
    expect(importance(5, [0, 0, 0])).toBeGreaterThan(importance(5, [-4, -4, -4]));
    expect(importance(Number.NaN, [0, 0, 0])).toBe(0);
  });

  it("keeps the top n in original order", () => {
    expect([...topIndices(Float32Array.from([1, 9, 3, 7, 5]), 3)]).toEqual([1, 3, 4]);
    expect(topIndices(Float32Array.from([1, 2]), 10).length).toBe(2);
  });

  it("writes a valid smaller PLY holding the most important vertices", () => {
    const ply = makePly([
      [10, -8, 0, 0, 0], // faint
      [11, 6, 0, 0, 0], // keep
      [12, 6, -9, -9, -9], // tiny
      [13, 6, 1, 1, 1], // keep
    ]);
    const out = decimatePly(ply, 2);
    const lay = parsePlyHeader(out);
    expect(lay.vertices).toBe(2);
    expect(out.length).toBe(lay.headerBytes + 2 * lay.stride);
    const xs = new Float32Array(out.slice(lay.headerBytes).buffer).filter((_, i) => i % 5 === 0);
    expect([...xs]).toEqual([11, 13]);
  });

  it("rejects files that are not 3DGS", () => {
    const plain = new TextEncoder().encode("ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float x\nend_header\n\0\0\0\0");
    expect(() => decimatePly(plain, 1)).toThrow(/3DGS/);
  });
});
