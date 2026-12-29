import { ALLOWED_EXTENSIONS, LIMITS, reject, type Verdict } from "./limits";
import { imageSize } from "./image";

interface Gltf {
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  buffers?: { uri?: string; byteLength: number }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number }[];
  accessors?: { count: number }[];
  images?: { uri?: string; bufferView?: number }[];
  textures?: unknown[];
  meshes?: { primitives?: { mode?: number; indices?: number; attributes?: Record<string, number> }[] }[];
}

const u32 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at, true);

/** Every `uri` string in the document, at any depth. */
function uris(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => uris(n, out));
  else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (k === "uri" && typeof v === "string") out.push(v);
      else uris(v, out);
    }
  }
  return out;
}

/**
 * Checks a binary glTF. `data` is the whole file, or (early mode, in the Worker) its first bytes: then only the header and the JSON
 * chunk are checked, and a JSON chunk over `earlyJsonBytes` is deferred to the full check. `totalBytes` is the real file size.
 */
export function validateGlb(data: Uint8Array, totalBytes: number, opts: { early?: boolean } = {}): Verdict {
  if (data.length < 20 || u32(data, 0) !== 0x46546c67 || u32(data, 4) !== 2) return reject("not_a_glb", "This is not a binary glTF (.glb) file, version 2");
  if (u32(data, 8) !== totalBytes) return reject("truncated_file", "The file is shorter than its header says; it may have been cut off");
  const jsonLen = u32(data, 12);
  if (u32(data, 16) !== 0x4e4f534a) return reject("not_a_glb", "The first chunk is not the scene description");
  if (jsonLen > LIMITS.maxJsonBytes) return reject("json_too_large", "The scene description is too large");
  if (opts.early && jsonLen > LIMITS.earlyJsonBytes) return { ok: true, info: { format: "glb", deferred: true } };
  if (data.length < 20 + jsonLen) return reject("truncated_file", "The file ends inside the scene description");

  let gltf: Gltf;
  try {
    gltf = JSON.parse(new TextDecoder().decode(data.subarray(20, 20 + jsonLen))) as Gltf;
  } catch {
    return reject("invalid_gltf", "The scene description is not valid JSON");
  }
  if (!gltf || typeof gltf !== "object") return reject("invalid_gltf", "The scene description is empty");

  for (const ext of [...(gltf.extensionsUsed ?? []), ...(gltf.extensionsRequired ?? [])]) {
    if (!ALLOWED_EXTENSIONS.has(ext)) return reject("unsupported_extension", `The glTF extension ${ext} is not supported`);
  }
  for (const uri of uris(gltf)) {
    if (!/^data:(image\/(png|jpeg|webp)|application\/octet-stream);base64,/i.test(uri)) return reject("external_uri", "The file points at an outside address; embed everything in the .glb");
  }

  const accessors = gltf.accessors ?? [];
  let triangles = 0;
  for (const mesh of gltf.meshes ?? []) {
    for (const p of mesh.primitives ?? []) {
      const ref = p.indices ?? p.attributes?.POSITION;
      const count = ref === undefined ? undefined : accessors[ref]?.count;
      if (!Number.isInteger(count) || count! < 0) return reject("invalid_gltf", "A mesh refers to data that does not exist");
      const mode = p.mode ?? 4;
      triangles += mode === 4 ? Math.floor(count! / 3) : mode === 5 || mode === 6 ? Math.max(0, count! - 2) : 0;
      if (triangles > LIMITS.maxTriangles) return reject("too_many_triangles", `Too many triangles (more than ${LIMITS.maxTriangles.toLocaleString("en")})`);
    }
  }

  const images = gltf.images ?? [];
  if (images.length > LIMITS.maxTextures) return reject("too_many_textures", `Too many images (more than ${LIMITS.maxTextures})`);
  if (opts.early) return { ok: true, info: { format: "glb", triangles, textures: images.length } };

  // Full check: the binary chunk must hold every buffer view, and embedded images must be small enough to decode safely.
  const binAt = 20 + jsonLen + (jsonLen % 4 ? 4 - (jsonLen % 4) : 0);
  const hasBin = data.length >= binAt + 8 && u32(data, binAt + 4) === 0x004e4942;
  const binLen = hasBin ? u32(data, binAt) : 0;
  const bin = hasBin ? data.subarray(binAt + 8, binAt + 8 + binLen) : new Uint8Array(0);
  if (hasBin && binAt + 8 + binLen > data.length) return reject("truncated_file", "The file ends inside the binary data");
  for (const v of gltf.bufferViews ?? []) {
    const start = v.byteOffset ?? 0;
    if (v.buffer === 0 && (start < 0 || v.byteLength < 0 || start + v.byteLength > bin.length)) return reject("truncated_file", "The binary data is shorter than the scene needs");
  }
  for (const img of images) {
    const view = img.bufferView === undefined ? undefined : gltf.bufferViews?.[img.bufferView];
    if (!view) continue;
    const size = imageSize(bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength));
    if (size && Math.max(size.w, size.h) > LIMITS.maxTextureDim) return reject("texture_too_large", `A texture is ${size.w}x${size.h}; the limit is ${LIMITS.maxTextureDim}`);
  }
  return { ok: true, info: { format: "glb", triangles, textures: images.length } };
}
