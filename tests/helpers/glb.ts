/** Builds a binary glTF from a JSON object and an optional binary chunk, with a correct header. */
export function makeGlb(json: unknown, bin: Uint8Array = new Uint8Array(0)): Uint8Array {
  const pad = (n: number) => (4 - (n % 4)) % 4;
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonLen = text.length + pad(text.length);
  const binLen = bin.length + pad(bin.length);
  const total = 12 + 8 + jsonLen + (bin.length ? 8 + binLen : 0);
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x46546c67, true);
  v.setUint32(4, 2, true);
  v.setUint32(8, total, true);
  v.setUint32(12, jsonLen, true);
  v.setUint32(16, 0x4e4f534a, true);
  out.set(text, 20);
  out.fill(0x20, 20 + text.length, 20 + jsonLen);
  if (bin.length) {
    v.setUint32(20 + jsonLen, binLen, true);
    v.setUint32(24 + jsonLen, 0x004e4942, true);
    out.set(bin, 28 + jsonLen);
  }
  return out;
}

/** A glTF with one mesh of `triangles` triangles, described but not stored (the validator counts accessors, it does not decode). */
export const meshJson = (triangles: number, extra: Record<string, unknown> = {}) => ({
  asset: { version: "2.0" },
  accessors: [{ count: triangles * 3 }, { count: 3 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 1 }, indices: 0 }] }],
  ...extra,
});

/** First bytes of a PNG that claims to be w x h pixels. */
export function pngHeader(w: number, h: number): Uint8Array {
  const b = new Uint8Array(33);
  const v = new DataView(b.buffer);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  v.setUint32(8, 13);
  b.set([0x49, 0x48, 0x44, 0x52], 12);
  v.setUint32(16, w);
  v.setUint32(20, h);
  return b;
}

/** A minimal 3DGS-shaped binary PLY with `n` vertices of x, opacity, scale_0 floats. */
export function makePly(n: number, opts: { ascii?: boolean; props?: string; cut?: number } = {}): Uint8Array {
  const props = opts.props ?? "property float x\nproperty float opacity\nproperty float scale_0\n";
  const header = `ply\nformat ${opts.ascii ? "ascii" : "binary_little_endian"} 1.0\nelement vertex ${n}\n${props}end_header\n`;
  const head = new TextEncoder().encode(header);
  const out = new Uint8Array(head.length + Math.max(0, n * 12 - (opts.cut ?? 0)));
  out.set(head);
  return out;
}
