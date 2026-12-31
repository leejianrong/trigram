import { Document, NodeIO, type Node } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import type { AssetInput, AssetMeta } from "../../optimizer/compile";

/** Tiny in-memory glbs for the compile tests. A "quad" is two triangles; the unit quad spans x 0..1, y 0..1 at z 0, so one corner is a known vertex. */
export interface PartSpec { name?: string; colour?: [number, number, number, number]; material?: string; at?: [number, number, number]; extras?: Record<string, unknown>; children?: PartSpec[]; spin?: boolean }

export function buildDoc(parts: PartSpec[]): Document {
  const doc = new Document();
  const buf = doc.createBuffer();
  const scene = doc.createScene("s");
  const mats = new Map<string, ReturnType<Document["createMaterial"]>>();
  const add = (p: PartSpec, parent: { addChild(n: Node): unknown }): Node => {
    const node = doc.createNode(p.name ?? "n").setTranslation(p.at ?? [0, 0, 0]);
    if (p.extras) node.setExtras(p.extras);
    const colour = p.colour ?? [0.5, 0.5, 0.5, 1];
    const mname = p.material ?? colour.join(",");
    let mat = mats.get(mname);
    if (!mat) mats.set(mname, (mat = doc.createMaterial(p.material ?? `mat-${mats.size}`).setBaseColorFactor(colour)));
    const pos = doc.createAccessor().setBuffer(buf).setType("VEC3").setArray(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]));
    const nor = doc.createAccessor().setBuffer(buf).setType("VEC3").setArray(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]));
    const idx = doc.createAccessor().setBuffer(buf).setType("SCALAR").setArray(new Uint16Array([0, 1, 2, 0, 2, 3]));
    node.setMesh(doc.createMesh("m").addPrimitive(doc.createPrimitive().setAttribute("POSITION", pos).setAttribute("NORMAL", nor).setIndices(idx).setMaterial(mat)));
    parent.addChild(node);
    if (p.spin) {
      const t = doc.createAccessor().setBuffer(buf).setType("SCALAR").setArray(new Float32Array([0, 1]));
      const r = doc.createAccessor().setBuffer(buf).setType("VEC4").setArray(new Float32Array([0, 0, 0, 1, 0, 1, 0, 0]));
      const s = doc.createAnimationSampler().setInput(t).setOutput(r);
      doc.createAnimation("spin").addSampler(s).addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath("rotation").setSampler(s));
    }
    for (const c of p.children ?? []) add(c, node);
    return node;
  };
  for (const p of parts) add(p, scene);
  return doc;
}
export const glb = (parts: PartSpec[]): Promise<Uint8Array> => new NodeIO().writeBinary(buildDoc(parts));

export const meta = (id: string, version = 1, o: Partial<AssetMeta> = {}): AssetMeta => ({ id, version, title: id, author: "Ana", licence: "CC-BY-4.0", credit_line: `${id} by Ana, CC BY 4.0`, ...o });
export const asset = async (id: string, parts: PartSpec[], o: Partial<AssetMeta> = {}, version = 1): Promise<[string, AssetInput]> => [`${id}@${version}`, { meta: meta(id, version, o), glb: await glb(parts) }];
export const assetMap = async (...entries: Promise<[string, AssetInput]>[]) => new Map(await Promise.all(entries));
export const scene = (instances: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({ v: 1, title: "t", instances: instances.map((i, n) => ({ id: `i${n}`, version: 1, pos: [0, 0, 0], ...i })), ...extra });
export const read = async (bytes: Uint8Array) => {
  await MeshoptDecoder.ready;
  return new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder }).readBinary(bytes);
};
