import { validateGlb } from "./glb";
import { LIMITS, reject, type Verdict } from "./limits";
import { validatePly, validateSpz, validateSplat } from "./splat";

export { LIMITS, type RejectCode, type Verdict } from "./limits";

const TYPES = ["glb", "ply", "spz", "splat"] as const;

/**
 * Validate an upload by its name, real size and the bytes we have (all of them in the optimizer, the first part in the Worker with
 * `early`). Never throws on hostile input: every refusal is a `{ ok: false, code, message }`.
 */
export async function validateUpload(filename: string, totalBytes: number, data: Uint8Array, opts: { early?: boolean } = {}): Promise<Verdict> {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  if (!(TYPES as readonly string[]).includes(ext)) return reject("unsupported_type", `Upload one of: ${TYPES.map((t) => "." + t).join(", ")}`);
  if (totalBytes > LIMITS.maxOriginalBytes) return reject("file_too_large", `Files can be at most ${LIMITS.maxOriginalBytes / 1024 / 1024} MB`);
  try {
    if (ext === "glb") return validateGlb(data, totalBytes, opts);
    if (ext === "ply") return validatePly(data, totalBytes);
    if (ext === "spz") return await validateSpz(data);
    return validateSplat(totalBytes);
  } catch {
    return reject("invalid_gltf", "The file could not be read"); // a parser bug must never become a crash or a pass
  }
}
