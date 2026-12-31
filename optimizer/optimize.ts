import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, getBounds, meshopt, prune, textureCompress } from "@gltf-transform/functions";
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

/** What the optimizer measured on the delivered glb (ADR-0012: never taken from the author). Metres, after the asset is moved to its anchor. */
export interface Measured { footprint: { w: number; d: number; h: number } | null; animated: boolean; has_sound: boolean }
export interface Optimized extends Partial<Measured> { bytes: Uint8Array; format: "glb" | "spz"; triangles?: number; splats?: number }

const SOUND_EXTRAS = ["ambient", "near", "music", "tap"];

/** De-duplicates, prunes, shrinks textures to WebP and meshopt-compresses the geometry. */
export async function optimizeGlb(original: Uint8Array, o: { anchor?: boolean } = {}): Promise<Optimized> {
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
  const scene = doc.getRoot().listScenes()[0];
  let footprint: Measured["footprint"] = null;
  if (scene) {
    const { min, max } = getBounds(scene);
    if (min.every(Number.isFinite) && max.every(Number.isFinite)) {
      footprint = { w: max[0] - min[0], h: max[1] - min[1], d: max[2] - min[2] };
      if (o.anchor) {
        // Origin at the centre of the base on the lowest point (ADR-0012 #1): one parent node moves the whole scene, so children and their pivots keep their meaning.
        const anchor = doc.createNode("anchor").setTranslation([-(min[0] + max[0]) / 2, -min[1], -(min[2] + max[2]) / 2]);
        for (const child of scene.listChildren()) { scene.removeChild(child); anchor.addChild(child); }
        scene.addChild(anchor);
      }
    }
  }
  const nodes = doc.getRoot().listNodes();
  const has = (keys: string[]) => nodes.some((n) => keys.some((k) => (n.getExtras() as Record<string, unknown>)?.[k] !== undefined));
  return { bytes: await nio.writeBinary(doc), format: "glb", triangles: Math.round(triangles), footprint, animated: doc.getRoot().listAnimations().length > 0 || has(["behavior"]), has_sound: has(SOUND_EXTRAS) };
}

/** Converts a splat file (.ply, .splat) to SPZ, the delivery format. An .spz upload is passed through unchanged. */
export async function toSpz(original: Uint8Array, filename: string, splats: number): Promise<Optimized> {
  if (filename.toLowerCase().endsWith(".spz")) return { bytes: original, format: "spz", splats };
  const { fileBytes } = await transcodeSpz({ inputs: [{ fileBytes: original, pathOrUrl: filename }] });
  return { bytes: fileBytes, format: "spz", splats };
}
