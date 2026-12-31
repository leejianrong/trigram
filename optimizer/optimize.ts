import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, meshopt, prune, textureCompress } from "@gltf-transform/functions";
import { transcodeSpz } from "@sparkjsdev/spark";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import sharp from "sharp";
import { DELIVERED } from "../worker/limits";

/** Textures are capped at 2048 px and stored as WebP: phones decode them fast and the file stays small. */
export const TEXTURE_MAX = DELIVERED.maxTextureDim;

let io: NodeIO | undefined;
async function nodeIo(): Promise<NodeIO> {
  await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
  return (io ??= new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.encoder": MeshoptEncoder, "meshopt.decoder": MeshoptDecoder }));
}

export interface Optimized { bytes: Uint8Array; format: "glb" | "spz"; triangles?: number; splats?: number }

/** De-duplicates, prunes, shrinks textures to WebP and meshopt-compresses the geometry. */
export async function optimizeGlb(original: Uint8Array): Promise<Optimized> {
  const nio = await nodeIo();
  const doc = await nio.readBinary(original);
  await doc.transform(
    dedup(),
    prune({ keepExtras: true }), // empty marker nodes (emitters) carry their meaning in extras
    textureCompress({ encoder: sharp, targetFormat: "webp", resize: [TEXTURE_MAX, TEXTURE_MAX], quality: 80 }),
    meshopt({ encoder: MeshoptEncoder, level: "medium" }),
  );
  let triangles = 0;
  for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) triangles += (p.getIndices()?.getCount() ?? p.getAttribute("POSITION")?.getCount() ?? 0) / 3;
  return { bytes: await nio.writeBinary(doc), format: "glb", triangles: Math.round(triangles) };
}

/** Converts a splat file (.ply, .splat) to SPZ, the delivery format. An .spz upload is passed through unchanged. */
export async function toSpz(original: Uint8Array, filename: string, splats: number): Promise<Optimized> {
  if (filename.toLowerCase().endsWith(".spz")) return { bytes: original, format: "spz", splats };
  const { fileBytes } = await transcodeSpz({ inputs: [{ fileBytes: original, pathOrUrl: filename }] });
  return { bytes: fileBytes, format: "spz", splats };
}
