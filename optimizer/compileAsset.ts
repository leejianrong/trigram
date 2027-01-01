import { ColorUtils, Document, NodeIO, type Material } from "@gltf-transform/core";
import { DEFAULT_SEGMENTS, primitiveGeometry } from "../worker/validate/assetGeometry";
import { splitParts, validateAssetDoc, type AssetDoc, type AssetDocIssue, type AssetPart } from "../worker/validate/assetDoc";

/** A document that failed validation, with every path the validator found. */
export class AssetDocError extends Error {
  constructor(readonly errors: AssetDocIssue[]) {
    super(`invalid asset document: ${errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`);
  }
}
export interface AssetCompiled { glb: Uint8Array; triangles: number; /** One per mesh: each mesh has one primitive and the one shared material. */ drawCalls: number; meshes: number }

/** Rotation matrix for three.js' Euler order XYZ (Rx * Ry * Rz), degrees, row-major 3x3. */
function rotation(r: readonly number[]): number[] {
  const [a, b, c] = r.map((d) => (d * Math.PI) / 180) as [number, number, number];
  const [sa, ca, sb, cb, sc, cc] = [Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b), Math.sin(c), Math.cos(c)];
  return [cb * cc, -cb * sc, sb, ca * sc + sa * sb * cc, ca * cc - sa * sb * sc, -sa * cb, sa * sc - ca * sb * cc, sa * cc + ca * sb * sc, ca * cb];
}

/** The geometry of some parts in the asset's frame, moved by `-origin`, with one linear RGB colour per vertex. Flat normals. */
function bake(parts: AssetPart[], origin: readonly number[]) {
  const geo = parts.map((p) => ({ p, g: primitiveGeometry(p.prim, p.size, p.segments ?? DEFAULT_SEGMENTS[p.prim]) }));
  const verts = geo.reduce((n, { g }) => n + g.indices.length, 0);
  const position = new Float32Array(verts * 3), normal = new Float32Array(verts * 3), colour = new Float32Array(verts * 3);
  const index = verts < 65536 ? new Uint16Array(verts) : new Uint32Array(verts);
  let at = 0;
  for (const { p, g } of geo) {
    const m = rotation(p.rot);
    const lin = ColorUtils.hexToFactor(parseInt(p.colour.slice(1), 16), []) as number[];
    for (let i = 0; i < g.indices.length; i++, at++) {
      const [x, y, z] = [g.positions[i * 3]!, g.positions[i * 3 + 1]!, g.positions[i * 3 + 2]!];
      const [nx, ny, nz] = [g.normals[i * 3]!, g.normals[i * 3 + 1]!, g.normals[i * 3 + 2]!];
      position.set([m[0]! * x + m[1]! * y + m[2]! * z + p.pos[0] - origin[0]!, m[3]! * x + m[4]! * y + m[5]! * z + p.pos[1] - origin[1]!, m[6]! * x + m[7]! * y + m[8]! * z + p.pos[2] - origin[2]!], at * 3);
      normal.set([m[0]! * nx + m[1]! * ny + m[2]! * nz, m[3]! * nx + m[4]! * ny + m[5]! * nz, m[6]! * nx + m[7]! * ny + m[8]! * nz], at * 3);
      colour.set([lin[0]!, lin[1]!, lin[2]!], at * 3);
      index[at] = at;
    }
  }
  return { position, normal, colour, index, triangles: verts / 3 };
}

/**
 * Compiles an asset document into one glb (TRI-102). Pure: no network, no clock, the same document gives the same bytes. The document is validated again here
 * (the pod trusts nothing it is handed). Output rules:
 * - one shared material (white, rough, matte), the colours are vertex colours, so every mesh is one draw call;
 * - a group with a behaviour is its own node at its `pivot` (geometry relative to it) with `extras.behavior` and `extras.pivot` (ADR-0010), one mesh each;
 * - every other part is joined into ONE mesh on the node "static";
 * - flat normals (no vertex is shared between faces);
 * - the root node "asset" carries `name` and, when given, `credits` (the credit lines of the asset's ancestors, made by the server from the database).
 * Optimizing (meshopt, anchoring, footprint) is the pod's next step, as for any glb.
 */
export async function compileAssetDoc(input: unknown, o: { credits?: string[] } = {}): Promise<AssetCompiled> {
  const v = validateAssetDoc(input);
  if (!v.ok) throw new AssetDocError(v.errors);
  const doc: AssetDoc = v.doc;
  const out = new Document();
  out.getRoot().getAsset().generator = "trigram-asset-compile";
  const buffer = out.createBuffer();
  const material: Material = out.createMaterial("vertex-colour").setBaseColorFactor([1, 1, 1, 1]).setMetallicFactor(0).setRoughnessFactor(1);
  const root = out.createNode("asset").setExtras({ name: doc.name, ...(o.credits?.length ? { credits: o.credits } : {}) });
  out.createScene("asset").addChild(root);
  let triangles = 0, meshes = 0;
  const mesh = (name: string, parts: AssetPart[], origin: readonly number[]) => {
    const b = bake(parts, origin);
    const acc = (a: Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>, type: "SCALAR" | "VEC3") => out.createAccessor().setBuffer(buffer).setType(type).setArray(a);
    const prim = out.createPrimitive().setMaterial(material).setIndices(acc(b.index as Uint16Array<ArrayBuffer>, "SCALAR"))
      .setAttribute("POSITION", acc(b.position, "VEC3")).setAttribute("NORMAL", acc(b.normal, "VEC3")).setAttribute("COLOR_0", acc(b.colour, "VEC3"));
    triangles += b.triangles;
    meshes++;
    return out.createMesh(`${name}-mesh`).addPrimitive(prim);
  };
  const { moving, rest } = splitParts(doc);
  if (rest.length) root.addChild(out.createNode("static").setMesh(mesh("static", rest, [0, 0, 0])));
  for (const { group, parts } of moving)
    root.addChild(out.createNode(group.id).setTranslation(group.pivot).setMesh(mesh(group.id, parts, group.pivot)).setExtras({ behavior: group.behavior, pivot: [...group.pivot] }));
  const glb = await new NodeIO().writeBinary(out);
  return { glb, triangles, drawCalls: meshes, meshes };
}
