import { DELIVERED } from "../limits";
import { reject, type Verdict } from "./limits";

/** What the optimizer produced, against the delivery caps. Textures are held to their cap by the optimizer itself (TEXTURE_MAX). */
export function checkDelivered(kind: "world" | "asset", o: { format: "glb" | "spz"; bytes: number; triangles?: number; splats?: number }): Verdict {
  const cap = o.format === "spz" ? DELIVERED.splat : DELIVERED[kind];
  if (o.bytes > cap.maxBytes) return reject("file_too_large", `The optimized file is ${Math.round(o.bytes / 1e6)} MB; the limit is ${cap.maxBytes / 1e6} MB`);
  if ("maxSplats" in cap && (o.splats ?? 0) > cap.maxSplats) return reject("too_many_splats", `Too many splats (more than ${cap.maxSplats.toLocaleString("en")})`);
  if ("maxTriangles" in cap && (o.triangles ?? 0) > cap.maxTriangles) return reject("too_many_triangles", `Too many triangles (more than ${cap.maxTriangles.toLocaleString("en")})`);
  return { ok: true, info: { format: o.format, triangles: o.triangles, splats: o.splats } };
}
