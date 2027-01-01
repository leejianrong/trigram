import { parseBehaviors } from "../../src/feed/behaviors";
import { ASSET_DOC, DELIVERED } from "../limits";
import { DEFAULT_SEGMENTS, PRIMS, SIZE_LENGTH, primitiveTriangles, type Prim } from "./assetGeometry";
import { jsonDepth } from "./scene";

/**
 * Asset source document (TRI-102, ADR-0012 addendum "Asset source documents"): an asset authored as a few primitives. The optimizer pod compiles it into the
 * asset's glb (`optimizer/compileAsset.ts`); this file is the one validator, shared by the Worker/server, the pod and the studio. Pure: no DOM, no network.
 * Units are metres, Y up, angles in degrees, colours `#rrggbb`. A part's `rot` is three.js' Euler order XYZ (matrix Rx * Ry * Rz), about the part's own centre.
 */
export interface AssetPart {
  id: string;
  prim: Prim;
  size: number[];
  /** Round solids only: corners around the axis (sphere: around the equator). Absent means the primitive's default. */
  segments?: number;
  pos: [number, number, number];
  rot: [number, number, number];
  colour: string;
  group?: string;
}
export interface AssetGroup {
  id: string;
  /** Where the group turns, in the asset's frame. The group's node sits here and its geometry is relative to it. */
  pivot: [number, number, number];
  /** ADR-0010 grammar. Only a group with a behaviour becomes its own mesh; without one it is a label and its parts join the merged mesh. */
  behavior?: string;
}
export interface AssetDoc {
  v: 1;
  name: string;
  parts: AssetPart[];
  groups: AssetGroup[];
  /** Server-written (an edit by someone other than the owner, ADR-0012 #6). The validator never keeps a client's value: the server adds it to the stored copy. */
  derivedFrom?: { asset: string; version: number };
}
export interface AssetDocIssue { path: string; message: string; code?: "too_large" }
export type AssetDocResult = { ok: true; doc: AssetDoc; triangles: number } | { ok: false; errors: AssetDocIssue[] };

const ID = /^[a-z0-9-]{1,32}$/;
const COLOUR = /^#[0-9a-fA-F]{6}$/;
const own = (o: object, k: string): unknown => (Object.hasOwn(o, k) ? (o as Record<string, unknown>)[k] : undefined);
const isObj = (v: unknown): v is object => typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Triangles of the whole document, from the primitives alone (nothing is built). Assumes a validated document. */
export function countTriangles(doc: Pick<AssetDoc, "parts">): number {
  let t = 0;
  for (const p of doc.parts) t += primitiveTriangles(p.prim, p.segments ?? DEFAULT_SEGMENTS[p.prim]);
  return t;
}

/** The parts of each group that has a behaviour, and all the rest, in document order. The compile and the studio use the same split. */
export function splitParts(doc: AssetDoc): { moving: { group: AssetGroup; parts: AssetPart[] }[]; rest: AssetPart[] } {
  const moving = doc.groups.filter((g) => g.behavior).map((group) => ({ group, parts: doc.parts.filter((p) => p.group === group.id) }));
  const taken = new Set(moving.map((m) => m.group.id));
  return { moving, rest: doc.parts.filter((p) => p.group === undefined || !taken.has(p.group)) };
}

/**
 * Validates and normalises an asset document. Reads only known fields (own properties), drops the rest, lowercases colours, and reports every problem it can find
 * (up to ASSET_DOC.maxErrors) with the field path. Array lengths are checked before any element is read, so a declared-huge list costs nothing.
 * `maxTriangles` defaults to the delivered asset budget (DELIVERED.asset); a test can lower it.
 */
export function validateAssetDoc(raw: unknown, o: { maxTriangles?: number } = {}): AssetDocResult {
  const errors: AssetDocIssue[] = [];
  const bad = (path: string, message: string) => void (errors.length < ASSET_DOC.maxErrors && errors.push({ path, message }));
  const fail = (): AssetDocResult => ({ ok: false, errors });
  if (!isObj(raw)) return bad("$", "must be an object"), fail();
  if (own(raw, "v") !== 1) bad("v", "must be 1");
  const name = own(raw, "name");
  if (typeof name !== "string" || name.trim().length < 1 || name.length > ASSET_DOC.maxName) bad("name", `must be 1 to ${ASSET_DOC.maxName} characters`);
  const vec = (v: unknown, path: string, lim: number, what: string): [number, number, number] | null => {
    if (!Array.isArray(v) || v.length !== 3) return bad(path, "must be [x, y, z]"), null;
    let ok = true;
    for (let i = 0; i < 3; i++) if (!finite(v[i]) || Math.abs(v[i] as number) > lim) ok = (bad(`${path}[${i}]`, `must be a finite number within +-${lim} ${what}`), false);
    return ok ? [v[0] as number, v[1] as number, v[2] as number] : null;
  };

  const groups: AssetGroup[] = [];
  const groupIds = new Set<string>();
  const gl = own(raw, "groups");
  if (gl !== undefined && !Array.isArray(gl)) bad("groups", "must be a list");
  else if (Array.isArray(gl)) {
    if (gl.length > ASSET_DOC.maxGroups) bad("groups", `at most ${ASSET_DOC.maxGroups} groups (this has ${gl.length})`);
    else
      for (let i = 0; i < gl.length; i++) {
        const g: unknown = gl[i], at = `groups[${i}]`;
        if (!isObj(g)) { bad(at, "must be an object"); continue; }
        const id = own(g, "id");
        if (typeof id !== "string" || !ID.test(id)) bad(`${at}.id`, "must be 1 to 32 characters of a-z, 0-9 and hyphen");
        else if (groupIds.has(id)) bad(`${at}.id`, `"${id}" is used twice`);
        else groupIds.add(id);
        const pivot = vec(own(g, "pivot"), `${at}.pivot`, ASSET_DOC.pos, "m");
        const beh = own(g, "behavior");
        let behavior: string | undefined;
        if (beh !== undefined && beh !== "") {
          if (typeof beh !== "string" || beh.length > ASSET_DOC.maxBehaviorChars) bad(`${at}.behavior`, `must be a string of at most ${ASSET_DOC.maxBehaviorChars} characters`);
          else if (parseBehaviors(beh).length === 0) bad(`${at}.behavior`, 'is not in the declared grammar, e.g. "spin y 22; bob y 0.3 6" (see docs/worlds.md)');
          else behavior = beh.trim();
        }
        if (typeof id === "string" && pivot) groups.push({ id, pivot, ...(behavior ? { behavior } : {}) });
      }
  }

  const parts: AssetPart[] = [];
  const partIds = new Set<string>();
  const pl = own(raw, "parts");
  let triangles = 0;
  if (!Array.isArray(pl)) bad("parts", "must be a list");
  else if (pl.length < 1) bad("parts", "needs at least one part");
  else if (pl.length > ASSET_DOC.maxParts) bad("parts", `at most ${ASSET_DOC.maxParts} parts (this has ${pl.length})`);
  else
    for (let i = 0; i < pl.length; i++) {
      const p: unknown = pl[i], at = `parts[${i}]`;
      if (!isObj(p)) { bad(at, "must be an object"); continue; }
      const id = own(p, "id");
      if (typeof id !== "string" || !ID.test(id)) bad(`${at}.id`, "must be 1 to 32 characters of a-z, 0-9 and hyphen");
      else if (partIds.has(id)) bad(`${at}.id`, `"${id}" is used twice`);
      else partIds.add(id);
      const prim = own(p, "prim");
      const known = typeof prim === "string" && (PRIMS as readonly string[]).includes(prim);
      if (!known) bad(`${at}.prim`, `must be one of ${PRIMS.join(", ")}`);
      // size: the exact number of dimensions for this primitive, each within the limits
      const sz = own(p, "size");
      let size: number[] | null = null;
      if (known) {
        const want = SIZE_LENGTH[prim as Prim];
        if (!Array.isArray(sz) || sz.length !== want) bad(`${at}.size`, `${prim} needs ${want} number${want === 1 ? "" : "s"}`);
        else {
          const [lo, hi] = ASSET_DOC.size;
          size = [];
          for (let k = 0; k < want; k++) {
            const d: unknown = sz[k];
            if (!finite(d) || d < lo || d > hi) { bad(`${at}.size[${k}]`, `must be a finite number from ${lo} to ${hi} m`); size = null; } else size?.push(d);
          }
        }
      }
      const sg = own(p, "segments");
      let segments: number | undefined;
      if (sg !== undefined) {
        const [lo, hi] = ASSET_DOC.segments;
        if (known && prim === "box") bad(`${at}.segments`, "a box has no segments");
        else if (typeof sg !== "number" || !Number.isInteger(sg) || sg < lo || sg > hi) bad(`${at}.segments`, `must be a whole number from ${lo} to ${hi}`);
        else segments = sg;
      }
      const pos = vec(own(p, "pos"), `${at}.pos`, ASSET_DOC.pos, "m");
      const rot = vec(own(p, "rot"), `${at}.rot`, ASSET_DOC.rot, "degrees");
      const col = own(p, "colour");
      if (typeof col !== "string" || !COLOUR.test(col)) bad(`${at}.colour`, "must be a colour like #aa8844");
      const grp = own(p, "group");
      if (grp !== undefined && (typeof grp !== "string" || !groupIds.has(grp))) bad(`${at}.group`, "must be the id of a group in `groups`");
      if (typeof id === "string" && known && size && pos && rot && typeof col === "string" && COLOUR.test(col) && (grp === undefined || typeof grp === "string")) {
        const part: AssetPart = { id, prim: prim as Prim, size, pos, rot, colour: col.toLowerCase(), ...(segments !== undefined ? { segments } : {}), ...(typeof grp === "string" ? { group: grp } : {}) };
        parts.push(part);
        triangles += primitiveTriangles(part.prim, segments ?? DEFAULT_SEGMENTS[part.prim]);
      }
    }
  const cap = o.maxTriangles ?? DELIVERED.asset.maxTriangles;
  if (triangles > cap) bad("parts", `${triangles.toLocaleString("en")} triangles is over the asset budget of ${cap.toLocaleString("en")}; use fewer segments or fewer parts`);
  // every group must own a part, or it is a leftover that means nothing
  if (errors.length === 0) for (let i = 0; i < groups.length; i++) if (!parts.some((p) => p.group === groups[i]!.id)) bad(`groups[${i}]`, `"${groups[i]!.id}" has no parts; set \`group\` on a part or remove it`);
  if (errors.length) return fail();
  return { ok: true, doc: { v: 1, name: (name as string).trim(), parts, groups }, triangles };
}

/** Parses document text: the size and the nesting are checked on the string before it is parsed. */
export function parseAssetDocJson(input: string | Uint8Array, o: { maxTriangles?: number } = {}): AssetDocResult {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input).length : input.length;
  if (bytes > ASSET_DOC.maxBytes) return { ok: false, errors: [{ path: "$", code: "too_large", message: `The document is ${bytes} bytes; the limit is ${ASSET_DOC.maxBytes}` }] };
  const s = typeof input === "string" ? input : new TextDecoder().decode(input);
  if (jsonDepth(s, ASSET_DOC.maxJsonDepth) > ASSET_DOC.maxJsonDepth) return { ok: false, errors: [{ path: "$", message: `JSON is nested deeper than ${ASSET_DOC.maxJsonDepth} levels` }] };
  let raw: unknown;
  try {
    raw = JSON.parse(s);
  } catch {
    return { ok: false, errors: [{ path: "$", message: "not valid JSON" }] };
  }
  return validateAssetDoc(raw, o);
}
