import { describe, expect, it } from "vitest";
import { ASSET_DOC, DELIVERED } from "../../worker/limits";
import { countTriangles, validateAssetDoc } from "../../worker/validate/assetDoc";
import { PRIMS } from "../../worker/validate/assetGeometry";
import { createHistory } from "../../src/studio/asset/history";
import { AssetModel, addPart, check, duplicatePart, emptyDoc, meter, mirrorX, normaliseHex, parseNumber, posRange, removePart, setColour, setGroup, setNumber, setPrim, sizeRange, type AssetDoc } from "../../src/studio/asset/model";
import { assetRoute } from "../../src/studio/asset/save";
import { pageFromPath } from "../../src/feed/tabs";
import { readDraft, writeDraft } from "../../src/studio/autosave";

const valid = (d: AssetDoc) => { const r = validateAssetDoc(d); expect(r.ok, JSON.stringify(r)).toBe(true); return r; };
const withPart = (prim = "box" as (typeof PRIMS)[number]) => { const e = addPart(emptyDoc(), prim); if (!e.ok) throw new Error("add"); return e; };

describe("asset model", () => {
  it("every primitive can be added and the result validates", () => {
    for (const p of PRIMS) valid(withPart(p).doc);
  });
  it("a new part rests on the ground", () => {
    expect(withPart("box").doc.parts[0]!.pos).toEqual([0, 0.5, 0]);
    expect(withPart("sphere").doc.parts[0]!.pos).toEqual([0, 0.5, 0]);
  });
  it("add, duplicate, mirror and remove keep ids unique and the document valid", () => {
    let d = withPart("cylinder").doc;
    const a = duplicatePart(d, "p1"); if (!a.ok) throw new Error();
    d = a.doc;
    const m = mirrorX(d, "p1"); if (!m.ok) throw new Error();
    d = m.doc;
    expect(d.parts.map((p) => p.id)).toEqual(["p1", "p3", "p2"]); // copies go after their original
    expect(new Set(d.parts.map((p) => p.id)).size).toBe(3);
    const mirrored = d.parts.find((p) => p.id === m.id)!;
    expect(mirrored.pos[0]).toBe(-0);
    valid(d);
    const r = removePart(d, "p1"); if (!r.ok) throw new Error();
    expect(r.doc.parts).toHaveLength(2);
    valid(r.doc);
  });
  it("mirror flips x and the rotations about y and z", () => {
    let d = withPart().doc;
    for (const [i, v] of [[0, 2], [1, 3]] as const) d = (setNumber(d, "p1", { kind: "pos", i }, v) as { doc: AssetDoc }).doc;
    d = (setNumber(d, "p1", { kind: "rot", i: 1 }, 30) as { doc: AssetDoc }).doc;
    d = (setNumber(d, "p1", { kind: "rot", i: 0 }, 10) as { doc: AssetDoc }).doc;
    const m = mirrorX(d, "p1"); if (!m.ok) throw new Error();
    const c = m.doc.parts[1]!;
    expect(c.pos).toEqual([-2, 3, 0]);
    expect(c.rot).toEqual([10, -30, -0]);
  });
  it("refuses a 65th part, with words", () => {
    let d = emptyDoc();
    for (let i = 0; i < ASSET_DOC.maxParts; i++) { const e = addPart(d, "box"); if (!e.ok) throw new Error(); d = e.doc; }
    const e = addPart(d, "box");
    expect(e.ok).toBe(false);
    expect(!e.ok && e.message).toMatch(/at most 64/);
    expect(duplicatePart(d, "p1").ok).toBe(false);
    valid(d);
  });
  it("clamps numbers to the validator's limits and says so", () => {
    const d = withPart().doc;
    const big = setNumber(d, "p1", { kind: "size", i: 0 }, 99); if (!big.ok) throw new Error();
    expect(big.doc.parts[0]!.size[0]).toBe(ASSET_DOC.size[1]);
    expect(big.message).toMatch(/Set to 10/);
    const far = setNumber(d, "p1", { kind: "pos", i: 2 }, -500); if (!far.ok) throw new Error();
    expect(far.doc.parts[0]!.pos[2]).toBe(-ASSET_DOC.pos);
    const small = setNumber(d, "p1", { kind: "size", i: 1 }, 0); if (!small.ok) throw new Error();
    expect(small.doc.parts[0]!.size[1]).toBe(ASSET_DOC.size[0]);
    valid(big.doc); valid(far.doc); valid(small.doc);
    expect(setNumber(d, "p1", { kind: "segments" }, 8).ok).toBe(false); // a box has none
    expect(setNumber(d, "p1", { kind: "size", i: 3 }, 1).ok).toBe(false);
    expect(setNumber(d, "p1", { kind: "pos", i: 0 }, NaN).ok).toBe(false);
  });
  it("segments round to whole numbers inside 3..32", () => {
    const d = withPart("cylinder").doc;
    const a = setNumber(d, "p1", { kind: "segments" }, 7.6); if (!a.ok) throw new Error();
    expect(a.doc.parts[0]!.segments).toBe(8);
    const b = setNumber(d, "p1", { kind: "segments" }, 100); if (!b.ok) throw new Error();
    expect(b.doc.parts[0]!.segments).toBe(32);
    valid(a.doc); valid(b.doc);
  });
  it("changing shape keeps what fits and drops segments for a box", () => {
    let d = withPart("cylinder").doc;
    d = (setNumber(d, "p1", { kind: "segments" }, 6) as { doc: AssetDoc }).doc;
    const box = setPrim(d, "p1", "box"); if (!box.ok) throw new Error();
    expect(box.doc.parts[0]!.size).toEqual([0.5, 1, 1]);
    expect(box.doc.parts[0]!.segments).toBeUndefined();
    valid(box.doc);
    const sph = setPrim(d, "p1", "sphere"); if (!sph.ok) throw new Error();
    expect(sph.doc.parts[0]!.size).toEqual([0.5]);
    expect(sph.doc.parts[0]!.segments).toBe(6);
    valid(sph.doc);
  });
  it("colour accepts #rrggbb only, lowercases, and the part keeps its old colour on a bad one", () => {
    const d = withPart().doc;
    expect(normaliseHex("#AA8844")).toBe("#aa8844");
    expect(normaliseHex("aa8844")).toBe("#aa8844");
    for (const bad of ["#abc", "#gg0000", "", "#1234567", "red"]) expect(normaliseHex(bad)).toBeNull();
    const ok = setColour(d, "p1", "#4F7CF0"); if (!ok.ok) throw new Error();
    expect(ok.doc.parts[0]!.colour).toBe("#4f7cf0");
    expect(setColour(d, "p1", "#12").ok).toBe(false);
  });
  it("groups: created on assignment, dropped when empty, valid either way", () => {
    const d = withPart().doc;
    const g = setGroup(d, "p1", "wheel"); if (!g.ok) throw new Error();
    expect(g.doc.groups).toEqual([{ id: "wheel", pivot: [0, 0, 0] }]);
    valid(g.doc);
    const none = setGroup(g.doc, "p1", null); if (!none.ok) throw new Error();
    expect(none.doc.groups).toEqual([]);
    expect(none.doc.parts[0]!.group).toBeUndefined();
    expect(setGroup(d, "p1", "Bad Name!").ok).toBe(false);
    expect((removePart(g.doc, "p1") as { doc: AssetDoc }).doc.groups).toEqual([]);
  });
  it("parseNumber: text to value, garbage to a message, out of range clamped with a message", () => {
    const r = sizeRange();
    expect(parseNumber("1.5", r, "Part size X")).toEqual({ value: 1.5 });
    expect(parseNumber("abc", r, "Part size X").value).toBeNull();
    expect(parseNumber("", r, "Part size X").value).toBeNull();
    expect(parseNumber("11", r, "Part size X")).toMatchObject({ value: 10 });
    expect(parseNumber("-100", posRange(), "P")).toMatchObject({ value: -20 });
  });
});

describe("budget meter", () => {
  it("matches countTriangles and warns before the limit", () => {
    const d = withPart("sphere").doc;
    expect(meter(d).triangles).toBe(countTriangles(d));
    expect(meter(d).maxTriangles).toBe(DELIVERED.asset.maxTriangles);
    expect(meter(d).state).toBe("ok");
    const big = (n: number) => ({ parts: Array.from({ length: n }, (_, i) => ({ id: `p${i}`, prim: "box" as const, size: [1, 1, 1], pos: [0, 0, 0] as [number, number, number], rot: [0, 0, 0] as [number, number, number], colour: "#ffffff" })) });
    expect(meter(big(52)).state).toBe("warn"); // 52 of 64 parts
    expect(meter(big(64)).state).toBe("warn");
    expect(meter(big(65)).state).toBe("over");
    expect(meter(big(2), 24)).toMatchObject({ triangles: 24, state: "warn" });
    expect(meter(big(3), 24).state).toBe("over");
  });
  it("the densest document the UI can build (64 spheres of 32 segments) is inside the budget, so the parts limit is the one that bites", () => {
    let d = emptyDoc();
    for (let i = 0; i < ASSET_DOC.maxParts; i++) { const e = addPart(d, "sphere"); if (!e.ok) throw new Error(); d = (setNumber(e.doc, e.id!, { kind: "segments" }, 32) as { doc: AssetDoc }).doc; }
    expect(meter(d).triangles).toBe(64 * 960);
    expect(meter(d).triangles).toBeLessThan(DELIVERED.asset.maxTriangles);
    expect(meter(d).state).toBe("warn");
    expect(check(d).ok).toBe(true);
  });
  it("a lowered budget is an error that names the parts", () => {
    const r = validateAssetDoc(withPart("sphere").doc, { maxTriangles: 100 });
    expect(r.ok).toBe(false);
  });
});

describe("validation as the UI shows it", () => {
  it("an empty document and an empty name block saving, with messages", () => {
    const c = check(emptyDoc());
    expect(c.ok).toBe(false);
    expect(!c.ok && c.problems.map((p) => p.message).join("|")).toMatch(/at least one part/);
    const n = check({ ...withPart().doc, name: "   " });
    expect(!n.ok && n.problems[0]!.message).toMatch(/^Name: /);
  });
  it("a path into a part names the part and the field", () => {
    const d = withPart().doc;
    const bad = { ...d, parts: [{ ...d.parts[0]!, colour: "nope" }] };
    const c = check(bad);
    expect(!c.ok && c.problems[0]).toMatchObject({ partId: "p1", field: "colour" });
  });
  it("every state the model produces validates (random walk over all edits)", () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const m = new AssetModel(emptyDoc("Walk"));
    const fields = [{ kind: "size" as const, i: 0 }, { kind: "size" as const, i: 1 }, { kind: "size" as const, i: 2 }, { kind: "pos" as const, i: 0 }, { kind: "pos" as const, i: 1 }, { kind: "pos" as const, i: 2 }, { kind: "rot" as const, i: 0 }, { kind: "rot" as const, i: 1 }, { kind: "segments" as const }];
    for (let step = 0; step < 400; step++) {
      const k = Math.floor(rnd() * 9);
      if (k === 0) m.add(PRIMS[Math.floor(rnd() * 5)]!);
      else if (k === 1) m.duplicate();
      else if (k === 2) m.mirror();
      else if (k === 3 && rnd() < 0.3) m.remove();
      else if (k === 4) m.prim(PRIMS[Math.floor(rnd() * 5)]!);
      else if (k === 5) m.undo();
      else if (k === 6) m.redo();
      else if (k === 7) m.select(m.doc.parts[Math.floor(rnd() * m.doc.parts.length)]?.id ?? null);
      else m.set(fields[Math.floor(rnd() * fields.length)]!, (rnd() - 0.5) * 200);
      const r = validateAssetDoc(m.doc, { maxTriangles: Infinity });
      if (m.doc.parts.length) expect(r.ok, `${step}: ${JSON.stringify(r)}`).toBe(true);
    }
  });
});

describe("history and undo", () => {
  it("typing in one field within the window is one undo step; another field is another", () => {
    let t = 0;
    const m = new AssetModel(emptyDoc(), () => t, 800);
    m.add("box");
    m.set({ kind: "size", i: 0 }, 2); t += 100;
    m.set({ kind: "size", i: 0 }, 3); t += 100;
    m.set({ kind: "size", i: 0 }, 4); t += 100;
    m.set({ kind: "size", i: 1 }, 5);
    expect(m.doc.parts[0]!.size).toEqual([4, 5, 1]);
    m.undo(); expect(m.doc.parts[0]!.size).toEqual([4, 1, 1]);
    m.undo(); expect(m.doc.parts[0]!.size).toEqual([1, 1, 1]); // back to where typing began
    m.undo(); expect(m.doc.parts).toHaveLength(0);
    expect(m.canUndo).toBe(false);
    m.redo(); m.redo(); m.redo();
    expect(m.doc.parts[0]!.size).toEqual([4, 5, 1]);
    expect(m.canRedo).toBe(false);
  });
  it("a pause longer than the window starts a new step, and a new edit clears redo", () => {
    let t = 0;
    const m = new AssetModel(emptyDoc(), () => t, 800);
    m.add("box");
    m.set({ kind: "pos", i: 0 }, 1); t += 2000;
    m.set({ kind: "pos", i: 0 }, 2);
    m.undo();
    expect(m.doc.parts[0]!.pos[0]).toBe(1);
    expect(m.canRedo).toBe(true);
    m.set({ kind: "pos", i: 2 }, 3);
    expect(m.canRedo).toBe(false);
  });
  it("undoing an add deselects and the list stays consistent", () => {
    const m = new AssetModel();
    m.add("cone");
    expect(m.selected).toBe("p1");
    expect(m.undo()).toBe("Add cone");
    expect(m.selected).toBeNull();
    expect(m.undo()).toBeUndefined();
    m.redo();
    expect(m.doc.parts).toHaveLength(1);
  });
  it("load clears the history; a no-op edit is not a step", () => {
    const m = new AssetModel();
    m.add("box");
    m.set({ kind: "size", i: 0 }, 1); // same value
    expect(m.undoLabel).toBe("Add box");
    m.load(emptyDoc("Other"));
    expect(m.canUndo).toBe(false);
    expect(m.doc.name).toBe("Other");
  });
  it("createHistory is generic", () => {
    const h = createHistory(1);
    h.push(2, "two"); h.push(3, "three");
    expect(h.value).toBe(3);
    h.undo(); expect(h.value).toBe(2);
    expect(h.redoLabel).toBe("three");
    expect(h.push(2, "same")).toBe(false);
  });
  it("rename is coalesced and the name is limited", () => {
    const m = new AssetModel(emptyDoc(), () => 0);
    m.rename("A"); m.rename("Ab"); m.rename("x".repeat(100));
    expect(m.doc.name).toHaveLength(ASSET_DOC.maxName);
    m.undo();
    expect(m.doc.name).toBe("Untitled asset");
  });
});

describe("routes and drafts", () => {
  it("/studio/asset is the asset editor, with an optional post id; /studio/<id> stays the world studio", () => {
    expect(assetRoute("/studio/asset")).toEqual({ page: true, postId: null });
    expect(assetRoute("/studio/asset/")).toEqual({ page: true, postId: null });
    expect(assetRoute("/studio/asset/abc123")).toEqual({ page: true, postId: "abc123" });
    expect(assetRoute("/studio/asset/a%2Fb")).toEqual({ page: true, postId: "a/b" });
    expect(assetRoute("/studio/abc")).toEqual({ page: false });
    expect(assetRoute("/studio/asset/x/y")).toEqual({ page: false });
    expect(pageFromPath("/studio/asset")).toBe("studio-asset");
    expect(pageFromPath("/studio/asset/abc")).toBe("studio-asset");
    expect(pageFromPath("/studio/assets")).toBe("studio");
    expect(pageFromPath("/studio")).toBe("studio");
  });
  it("a draft survives a reload and validates when reopened", () => {
    const data = new Map<string, string>();
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    const m = new AssetModel();
    m.add("cylinder");
    writeDraft("asset:new", { doc: JSON.stringify(m.doc), savedAt: 1, synced: false }, store);
    const d = readDraft("asset:new", store)!;
    expect(d.synced).toBe(false);
    valid(JSON.parse(d.doc));
    expect(readDraft("asset:other", store)).toBeNull();
  });
});
