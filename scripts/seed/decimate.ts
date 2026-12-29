/** Splat decimation for the world budget (TRI-26): keep the N most visible Gaussians of a 3DGS .ply. */

/** Importance of one Gaussian: opacity times projected area. Opacity is stored as a logit, scales as logs. */
export function importance(opacityLogit: number, logScales: [number, number, number]): number {
  const opacity = 1 / (1 + Math.exp(-opacityLogit));
  const [a, b, c] = logScales;
  const score = opacity * Math.exp((2 * (a + b + c)) / 3); // (volume)^(2/3) ~ area
  return Number.isFinite(score) ? score : 0;
}

/** Indices of the n highest scores, in ascending index order so the file keeps its original ordering. */
export function topIndices(scores: Float32Array, n: number): Uint32Array {
  const count = Math.min(n, scores.length);
  const order = Uint32Array.from({ length: scores.length }, (_, i) => i).sort((i, j) => scores[j]! - scores[i]! || i - j);
  return order.slice(0, count).sort();
}

export interface PlyLayout {
  headerBytes: number;
  vertices: number;
  stride: number;
  offsets: Map<string, number>;
  header: string;
}

/** Reads the header of a binary little-endian PLY whose vertex properties are all float32. */
export function parsePlyHeader(bytes: Uint8Array): PlyLayout {
  const text = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 65536)));
  const end = text.indexOf("end_header\n");
  if (end < 0) throw new Error("no PLY header");
  const header = text.slice(0, end + "end_header\n".length);
  if (!header.includes("format binary_little_endian")) throw new Error("only binary_little_endian PLY is supported");
  const vertices = Number(/element vertex (\d+)/.exec(header)?.[1]);
  if (!vertices) throw new Error("no vertex element");
  const offsets = new Map<string, number>();
  let stride = 0;
  for (const m of header.matchAll(/^property (\w+) (\w+)$/gm)) {
    if (m[1] !== "float") throw new Error(`unsupported property type ${m[1]} (${m[2]})`);
    offsets.set(m[2]!, stride);
    stride += 4;
  }
  return { headerBytes: header.length, vertices, stride, offsets, header };
}

/** Returns a new PLY holding only the n most important vertices. */
export function decimatePly(bytes: Uint8Array, n: number): Uint8Array {
  const lay = parsePlyHeader(bytes);
  const need = ["opacity", "scale_0", "scale_1", "scale_2"].map((k) => lay.offsets.get(k));
  if (need.some((o) => o === undefined)) throw new Error("PLY has no opacity/scale properties; not a 3DGS file");
  const [o, s0, s1, s2] = need as number[];
  const view = new DataView(bytes.buffer, bytes.byteOffset + lay.headerBytes, lay.vertices * lay.stride);
  const scores = new Float32Array(lay.vertices);
  for (let i = 0; i < lay.vertices; i++) {
    const at = i * lay.stride;
    scores[i] = importance(view.getFloat32(at + o!, true), [view.getFloat32(at + s0!, true), view.getFloat32(at + s1!, true), view.getFloat32(at + s2!, true)]);
  }
  const keep = topIndices(scores, n);
  const header = new TextEncoder().encode(lay.header.replace(/element vertex \d+/, `element vertex ${keep.length}`));
  const out = new Uint8Array(header.length + keep.length * lay.stride);
  out.set(header, 0);
  const src = bytes.subarray(lay.headerBytes);
  keep.forEach((idx, k) => out.set(src.subarray(idx * lay.stride, (idx + 1) * lay.stride), header.length + k * lay.stride));
  return out;
}
