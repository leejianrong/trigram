import { parseAmbient, parseNear, MOODS } from "../../src/audio/declare";
import { parseBehaviors } from "../../src/feed/behaviors";
import { parseTap } from "../../src/feed/tap";
import { SCENE } from "../limits";

/** Scene document, validated and normalised (ADR-0012 #1, docs/scenes.md). Overrides: `undefined` = inherit the asset's value, `""` = remove it. */
export interface SceneInstance {
  id: string;
  asset: string;
  version: number;
  pos: [number, number, number];
  rotY: number;
  scale: number;
  name?: string;
  /** Material name -> colour, keys sorted. Validating the normalised form again gives the same value. */
  colours: Record<string, string>;
  behavior?: string;
  tap?: string;
  ambient?: string;
  near?: string;
}
export interface Scene {
  v: 1;
  title: string;
  sky?: { top: string; bottom: string; fog?: number };
  music?: { mood: string; volume: number; seed: number };
  bounds?: { w: number; d: number; h: number };
  instances: SceneInstance[];
}

export type CompileCode = "scene_invalid" | "scene_over_budget" | "asset_missing" | "asset_invalid" | "asset_too_large" | "unknown_colour_slot" | "compile_failed";
export type Budget = "objects" | "assets" | "triangles" | "bytes" | "draw_calls" | "kept_nodes" | "asset_bytes" | "scene_bytes";

/** The typed failure of validation and compile. `toJSON` is what the API stores and shows the owner. */
export class SceneError extends Error {
  constructor(
    readonly code: CompileCode,
    message: string,
    readonly detail: { path?: string; instance?: string; asset?: string; budget?: Budget; value?: number; limit?: number; suggestion?: string } = {},
  ) {
    super(message);
  }
  toJSON() {
    return { code: this.code, message: this.message, ...this.detail };
  }
}

/** Over a budget: which one, by how much, and what to do about it. Used instead of producing an oversize file. */
export const overBudget = (budget: Budget, value: number, limit: number, suggestion: string, extra: { instance?: string; asset?: string } = {}): SceneError =>
  new SceneError("scene_over_budget", `The scene is over its ${budget.replace("_", " ")} budget: ${Math.round(value).toLocaleString("en")} against a limit of ${limit.toLocaleString("en")}. ${suggestion}`, { budget, value: Math.round(value), limit, suggestion, ...extra });

const bad = (path: string, message: string) => new SceneError("scene_invalid", `${path}: ${message}`, { path });
const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);
const own = (o: object, k: string): unknown => (Object.hasOwn(o, k) ? (o as Record<string, unknown>)[k] : undefined);
const isObj = (v: unknown): v is object => typeof v === "object" && v !== null && !Array.isArray(v);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function num(v: unknown, path: string, lo: number, hi: number, fallback?: number): number {
  if (v === undefined && fallback !== undefined) return fallback;
  if (typeof v !== "number" || !Number.isFinite(v)) throw bad(path, "must be a finite number");
  return clamp(v, lo, hi);
}
function colour(v: unknown, path: string): string {
  if (typeof v !== "string" || !/^#[0-9a-fA-F]{6}$/.test(v)) throw bad(path, "must be a colour like #aa8844");
  return v.toLowerCase();
}
function text(v: unknown, path: string, min: number, max: number): string {
  if (typeof v !== "string" || v.length < min || v.length > max) throw bad(path, `must be ${min === max ? max : `${min} to ${max}`} characters`);
  return v;
}

/** Nesting depth of JSON text by a scan, so a bracket bomb is refused before JSON.parse sees it. Strings and escapes are skipped. */
export function jsonDepth(s: string, limit: number): number {
  let depth = 0, max = 0, inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (inStr) {
      if (c === 92) i++;
      else if (c === 34) inStr = false;
    } else if (c === 34) inStr = true;
    else if (c === 91 || c === 123) {
      if (++depth > max) max = depth;
      if (max > limit) return max;
    } else if (c === 93 || c === 125) depth--;
  }
  return max;
}

/** Parses scene JSON text: size and depth are checked on the string, before it is parsed. */
export function parseSceneJson(input: string | Uint8Array): Scene {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input).length : input.length;
  if (bytes > SCENE.maxDocBytes) throw overBudget("scene_bytes", bytes, SCENE.maxDocBytes, "Remove instances or shorten names.");
  const s = typeof input === "string" ? input : new TextDecoder().decode(input);
  if (jsonDepth(s, SCENE.maxJsonDepth) > SCENE.maxJsonDepth) throw bad("$", `JSON is nested deeper than ${SCENE.maxJsonDepth} levels`);
  let raw: unknown;
  try {
    raw = JSON.parse(s);
  } catch {
    throw bad("$", "not valid JSON");
  }
  return validateScene(raw);
}

/**
 * Validates and normalises a scene. Reads only the known fields (own properties, never the prototype), drops everything else, clamps numbers to their ranges
 * and rejects what cannot be fixed with the field path. `derivedFrom` and `lineage` (remix, TRI-63) are dropped like any unknown field: only the server writes them, onto the stored doc.
 * Never recurses into untrusted structure and checks array lengths before iterating them.
 */
export function validateScene(raw: unknown): Scene {
  if (!isObj(raw)) throw bad("$", "must be an object");
  if (own(raw, "v") !== 1) throw bad("v", "must be 1");
  const out: Scene = { v: 1, title: text(own(raw, "title") ?? "", "title", 0, 120), instances: [] };
  const sky = own(raw, "sky");
  if (sky !== undefined) {
    if (!isObj(sky)) throw bad("sky", "must be an object");
    const fog = own(sky, "fog");
    out.sky = { top: colour(own(sky, "top"), "sky.top"), bottom: colour(own(sky, "bottom"), "sky.bottom"), ...(fog === undefined ? {} : { fog: num(fog, "sky.fog", 0, 1) }) };
  }
  const music = own(raw, "music");
  if (music !== undefined) {
    if (!isObj(music)) throw bad("music", "must be an object");
    const mood = own(music, "mood");
    if (typeof mood !== "string" || !(MOODS as readonly string[]).includes(mood)) throw bad("music.mood", `must be one of ${MOODS.join(", ")}`);
    out.music = { mood, volume: num(own(music, "volume"), "music.volume", 0, 1, 0.6), seed: Math.trunc(num(own(music, "seed"), "music.seed", 0, 65535, 0)) };
  }
  const bounds = own(raw, "bounds");
  if (bounds !== undefined) {
    if (!isObj(bounds)) throw bad("bounds", "must be an object");
    const [lo, hi] = SCENE.bounds;
    out.bounds = { w: num(own(bounds, "w"), "bounds.w", lo, hi), d: num(own(bounds, "d"), "bounds.d", lo, hi), h: num(own(bounds, "h"), "bounds.h", lo, hi) };
  }

  const list = own(raw, "instances");
  if (!Array.isArray(list)) throw bad("instances", "must be a list");
  // The length is read once and checked before any element is touched: a declared-huge array costs nothing.
  if (list.length > SCENE.maxInstances) throw overBudget("objects", list.length, SCENE.maxInstances, "Remove instances, or replace groups of props with one larger asset.");
  const ids = new Set<string>();
  const assets = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const it: unknown = list[i];
    const at = `instances[${i}]`;
    if (!isObj(it)) throw bad(at, "must be an object");
    const id = own(it, "id");
    if (typeof id !== "string" || !/^[a-z0-9]{1,12}$/.test(id)) throw bad(`${at}.id`, "must be 1 to 12 characters of a-z and 0-9");
    if (ids.has(id)) throw bad(`${at}.id`, `"${id}" is used twice`);
    ids.add(id);
    const asset = own(it, "asset");
    if (typeof asset !== "string" || !/^[a-z0-9-]{3,80}$/.test(asset)) throw bad(`${at}.asset`, "must be an asset id (a-z, 0-9, hyphen)");
    const version = own(it, "version");
    if (typeof version !== "number" || !Number.isInteger(version) || version < 1 || version > 1_000_000) throw bad(`${at}.version`, 'must be a whole number from 1: the scene pins an exact version, "latest" is not allowed');
    assets.add(`${asset}@${version}`);
    if (assets.size > SCENE.maxAssets) throw overBudget("assets", assets.size, SCENE.maxAssets, "Use fewer distinct assets.", { instance: id });
    const p = own(it, "pos");
    if (!Array.isArray(p) || p.length !== 3) throw bad(`${at}.pos`, "must be [x, y, z]");
    const P = SCENE.pos;
    const pos: [number, number, number] = [num(p[0], `${at}.pos[0]`, -P, P), num(p[1], `${at}.pos[1]`, -P, P), num(p[2], `${at}.pos[2]`, -P, P)];
    if (out.bounds && (Math.abs(pos[0]) > out.bounds.w / 2 || Math.abs(pos[2]) > out.bounds.d / 2 || pos[1] < 0 || pos[1] > out.bounds.h)) throw bad(`${at}.pos`, "is outside bounds (x within w/2, z within d/2, y from 0 to h)");
    const inst: SceneInstance = {
      id, asset, version, pos,
      rotY: num(own(it, "rotY"), `${at}.rotY`, -360, 360, 0),
      scale: num(own(it, "scale"), `${at}.scale`, SCENE.scale[0], SCENE.scale[1], 1),
      colours: {},
    };
    const name = own(it, "name");
    if (name !== undefined) {
      if (typeof name !== "string" || !/^[a-z0-9-]{1,32}$/.test(name)) throw bad(`${at}.name`, "must be 1 to 32 characters of a-z, 0-9 and hyphen");
      inst.name = name;
    }
    const cols = own(it, "colours");
    if (cols !== undefined) {
      if (!isObj(cols)) throw bad(`${at}.colours`, "must be an object of material name to colour");
      const keys = Object.keys(cols);
      if (keys.length > SCENE.colourSlots) throw bad(`${at}.colours`, `at most ${SCENE.colourSlots} slots`);
      for (const k of keys.sort()) {
        if (FORBIDDEN.has(k) || !/^[\w .-]{1,40}$/.test(k)) throw bad(`${at}.colours`, `"${k.slice(0, 20)}" is not a valid material name`);
        inst.colours[k] = colour((cols as Record<string, unknown>)[k], `${at}.colours.${k}`);
      }
    }
    // Declared strings go through the viewer's own parsers; one that parses to nothing is rejected, not dropped (ADR-0012 #2). "" removes the asset's value.
    const sound = own(it, "sound");
    if (sound !== undefined && !isObj(sound)) throw bad(`${at}.sound`, "must be an object");
    const field = (key: "behavior" | "tap" | "ambient" | "near", v: unknown, parses: (s: string) => boolean) => {
      if (v === undefined) return;
      const path = key === "behavior" ? `${at}.behavior` : `${at}.sound.${key}`;
      if (typeof v !== "string" || v.length > 400) throw bad(path, "must be a short string");
      if (v !== "" && !parses(v)) throw bad(path, "is not in the declared grammar (see docs/worlds.md)");
      inst[key] = v.trim();
    };
    field("behavior", own(it, "behavior"), (s) => parseBehaviors(s).length > 0);
    if (sound) {
      field("ambient", own(sound, "ambient"), (s) => parseAmbient(s) !== null);
      field("near", own(sound, "near"), (s) => parseNear(s) !== null);
      field("tap", own(sound, "tap"), (s) => parseTap(s) !== null);
    }
    out.instances.push(inst);
  }
  return out;
}
