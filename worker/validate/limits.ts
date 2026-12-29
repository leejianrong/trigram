/** Caps for untrusted files (ADR-0007). Enforced on the original; the optimizer (TRI-11) brings accepted files under the delivery budgets. */
export const LIMITS = {
  /** Hard ceiling per original, equal to the free plan's request body limit. */
  maxOriginalBytes: 100 * 1024 * 1024,
  maxTriangles: 1_000_000,
  maxTextureDim: 4096,
  maxTextures: 64,
  /** A hostile splat file is capped here; accepted worlds are decimated to the 1M delivery cap (TRI-26). */
  maxSplats: 8_000_000,
  /** The glTF JSON chunk: bigger than this is rejected outright. */
  maxJsonBytes: 16 * 1024 * 1024,
  /** In the Worker only the first part of the JSON is checked, to stay inside CPU limits; bigger JSON is left to the optimizer. */
  earlyJsonBytes: 2 * 1024 * 1024,
} as const;

/** glTF extensions we accept. Draco is left out on purpose: meshopt covers compression and Draco decoding is extra attack surface. */
export const ALLOWED_EXTENSIONS: ReadonlySet<string> = new Set([
  "EXT_meshopt_compression", "KHR_mesh_quantization", "KHR_texture_basisu", "KHR_texture_transform", "KHR_materials_unlit",
  "KHR_materials_emissive_strength", "KHR_materials_clearcoat", "KHR_materials_sheen", "KHR_materials_transmission",
  "KHR_materials_volume", "KHR_materials_ior", "KHR_materials_specular", "KHR_materials_pbrSpecularGlossiness", "EXT_texture_webp",
]);

export type RejectCode =
  | "unsupported_type" | "file_too_large" | "not_a_glb" | "truncated_file" | "json_too_large" | "invalid_gltf" | "unsupported_extension"
  | "external_uri" | "too_many_triangles" | "texture_too_large" | "too_many_textures" | "not_a_splat" | "unsupported_format" | "too_many_splats";

export type Verdict =
  | { ok: true; info: { format: "glb" | "ply" | "spz" | "splat"; triangles?: number; splats?: number; textures?: number; deferred?: boolean } }
  | { ok: false; code: RejectCode; message: string };

export const reject = (code: RejectCode, message: string): Verdict => ({ ok: false, code, message });
