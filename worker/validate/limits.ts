export { LIMITS } from "../limits";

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
