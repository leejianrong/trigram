import { LIMITS, reject, type Verdict } from "./limits";

const SIZES: Record<string, number> = { char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2, int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };

/** A 3D Gaussian splat .ply: binary little-endian, and the vertex data must be exactly as long as the header says. */
export function validatePly(head: Uint8Array, totalBytes: number): Verdict {
  const text = new TextDecoder("latin1").decode(head.subarray(0, Math.min(head.length, 65536)));
  const end = text.indexOf("end_header\n");
  if (!text.startsWith("ply\n") || end < 0) return reject("not_a_splat", "This is not a .ply file");
  const header = text.slice(0, end);
  if (!/^format binary_little_endian 1\.0$/m.test(header)) return reject("unsupported_format", "Save the .ply as binary little-endian");
  const count = Number(/^element vertex (\d+)$/m.exec(header)?.[1]);
  if (!Number.isInteger(count) || count < 1) return reject("not_a_splat", "The .ply has no points");
  const vertexBlock = /^element vertex \d+\n((?:property .*\n?)+)/m.exec(header + "\n")?.[1] ?? "";
  let stride = 0;
  for (const m of vertexBlock.matchAll(/^property (\w+) \w+$/gm)) {
    const size = SIZES[m[1]!];
    if (!size) return reject("unsupported_format", `The .ply uses an unsupported value type (${m[1]})`);
    stride += size;
  }
  if (!/^property \w+ (opacity|scale_0)$/m.test(header)) return reject("not_a_splat", "This .ply is a plain point cloud, not a Gaussian splat");
  if (count > LIMITS.maxSplats) return reject("too_many_splats", `Too many splats (${count.toLocaleString("en")}; the limit is ${LIMITS.maxSplats.toLocaleString("en")})`);
  if (end + "end_header\n".length + count * stride > totalBytes) return reject("truncated_file", "The file is shorter than its header says; it may have been cut off");
  return { ok: true, info: { format: "ply", splats: count } };
}

/** antimatter15 .splat: 32 bytes per splat, nothing else. */
export function validateSplat(totalBytes: number): Verdict {
  if (totalBytes % 32 !== 0 || totalBytes === 0) return reject("truncated_file", "A .splat file is a whole number of 32-byte splats; this one is cut off or is another format");
  const splats = totalBytes / 32;
  return splats > LIMITS.maxSplats ? reject("too_many_splats", `Too many splats (${splats.toLocaleString("en")})`) : { ok: true, info: { format: "splat", splats } };
}

/** .spz is gzip around a small header: magic "NGSP", version, point count. */
export async function validateSpz(data: Uint8Array): Promise<Verdict> {
  if (data.length < 18 || data[0] !== 0x1f || data[1] !== 0x8b) return reject("not_a_splat", "This is not an .spz file");
  const out = new Uint8Array(16);
  let got = 0;
  try {
    const reader = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
    while (got < 16) {
      const { value, done } = await reader.read();
      if (done) break;
      out.set(value.subarray(0, 16 - got), got);
      got += Math.min(value.length, 16 - got);
    }
    await reader.cancel();
  } catch {
    return reject("not_a_splat", "The .spz data is damaged");
  }
  const v = new DataView(out.buffer);
  if (got < 16 || v.getUint32(0, true) !== 0x5053474e) return reject("not_a_splat", "This is not an .spz file");
  const splats = v.getUint32(8, true);
  if (splats < 1) return reject("not_a_splat", "The .spz has no points");
  return splats > LIMITS.maxSplats ? reject("too_many_splats", `Too many splats (${splats.toLocaleString("en")})`) : { ok: true, info: { format: "spz", splats } };
}
