// Pointer gestures on the studio canvas. One owner of every touch on it (the feed's controls are not attached here).
//   Camera mode: one finger orbits, two fingers pinch to zoom, twist to turn the view and drag to pan. Mouse: drag orbits, right-drag or shift-drag pans, wheel zooms.
//   Object mode: a finger on an object drags it along the ground (snapped); on empty ground it orbits. With something selected, two fingers twist it (Y) and pinch to scale it.
//   A tap selects in both modes; a tap on empty ground clears the selection.
import type { Editor } from "./editor";
import { centroid, pinchRatio, StudioCamera, twistAngle, twistToRotY, type Pt } from "./math";

export type Mode = "camera" | "object";
export interface GestureHost {
  canvas: HTMLElement;
  editor: Editor;
  camera: StudioCamera;
  mode(): Mode;
  pick(x: number, y: number): string | null;
  groundAt(x: number, y: number): [number, number] | null;
  changed(): void;
}
const SLOP = 6;
const TAP_MS = 400;

type Drag =
  | { kind: "orbit" | "pan"; last: Pt }
  | { kind: "object"; id: string; off: [number, number]; started: boolean; from: Pt }
  | { kind: "two"; startPts: [Pt, Pt]; last: [Pt, Pt]; target: { id: string; rot: number; scale: number } | null }
  | { kind: "none" };

export function bindGestures(h: GestureHost): () => void {
  const c = h.canvas;
  const pts = new Map<number, Pt>();
  let drag: Drag = { kind: "none" };
  let down: { x: number; y: number; t: number; hit: string | null; moved: boolean } | null = null;

  const two = (): [Pt, Pt] => { const [a, b] = [...pts.values()]; return [{ ...a! }, { ...b! }]; };
  const endObjectGesture = () => { if ((drag.kind === "object" && drag.started) || (drag.kind === "two" && drag.target)) h.editor.endGesture(); };

  const onDown = (e: PointerEvent) => {
    c.setPointerCapture?.(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) {
      const hit = h.pick(e.clientX, e.clientY);
      down = { x: e.clientX, y: e.clientY, t: performance.now(), hit, moved: false };
      const panBtn = e.pointerType === "mouse" && (e.button === 2 || e.button === 1 || e.shiftKey);
      if (panBtn) drag = { kind: "pan", last: { x: e.clientX, y: e.clientY } };
      else if (h.mode() === "object" && hit) {
        h.editor.select(hit);
        const inst = h.editor.instance(hit)!;
        const g = h.groundAt(e.clientX, e.clientY);
        drag = { kind: "object", id: hit, off: g ? [inst.pos[0] - g[0], inst.pos[2] - g[1]] : [0, 0], started: false, from: { x: e.clientX, y: e.clientY } };
      } else drag = { kind: "orbit", last: { x: e.clientX, y: e.clientY } };
    } else if (pts.size === 2) {
      endObjectGesture();
      const p = two();
      const id = h.mode() === "object" ? h.editor.selected : null;
      const inst = h.editor.instance(id);
      drag = { kind: "two", startPts: p, last: p, target: inst ? { id: inst.id, rot: inst.rotY, scale: inst.scale } : null };
      if (inst) h.editor.beginGesture();
      if (down) down.moved = true; // a second finger is never a tap
    } else drag = { kind: "none" };
  };

  const onMove = (e: PointerEvent) => {
    const p = pts.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > SLOP) down.moved = true;
    const rect = c.getBoundingClientRect();
    if (drag.kind === "orbit") { h.camera.orbit(-dx * 0.008, dy * 0.006); h.changed(); }
    else if (drag.kind === "pan") { h.camera.pan(dx, dy, rect.height); h.changed(); }
    else if (drag.kind === "object") {
      if (!drag.started) {
        if (Math.hypot(e.clientX - drag.from.x, e.clientY - drag.from.y) <= SLOP) return;
        drag.started = true;
        h.editor.beginGesture();
      }
      const g = h.groundAt(e.clientX, e.clientY);
      if (g) h.editor.moveTo(drag.id, g[0] + drag.off[0], g[1] + drag.off[1]);
    } else if (drag.kind === "two" && pts.size === 2) {
      const cur = two();
      const d = drag;
      if (d.target) {
        // Absolute from the start of the gesture, so snapping never accumulates drift.
        h.editor.setTransform(d.target.id, { rotY: twistToRotY(d.target.rot, twistAngle(d.startPts, cur)), scale: d.target.scale * pinchRatio(d.startPts, cur) });
      } else {
        h.camera.azimuth -= twistAngle(d.last, cur);
        h.camera.zoom(1 / pinchRatio(d.last, cur));
        const a = centroid(...d.last), b = centroid(...cur);
        h.camera.pan(b.x - a.x, b.y - a.y, rect.height);
        h.changed();
      }
      d.last = cur;
    }
  };

  const onUp = (e: PointerEvent) => {
    if (!pts.has(e.pointerId)) return;
    const wasTap = down && !down.moved && performance.now() - down.t < TAP_MS && pts.size === 1;
    if (wasTap) h.editor.select(down!.hit);
    pts.delete(e.pointerId);
    endObjectGesture();
    drag = { kind: "none" }; // a finger left over after a two-finger gesture does nothing until all lift
    if (pts.size === 0) down = null;
  };

  const onWheel = (e: WheelEvent) => { e.preventDefault(); h.camera.zoom(Math.exp(e.deltaY * 0.001)); h.changed(); };
  const noMenu = (e: Event) => e.preventDefault();
  c.addEventListener("pointerdown", onDown);
  c.addEventListener("pointermove", onMove);
  c.addEventListener("pointerup", onUp);
  c.addEventListener("pointercancel", onUp);
  c.addEventListener("wheel", onWheel, { passive: false });
  c.addEventListener("contextmenu", noMenu);
  return () => {
    c.removeEventListener("pointerdown", onDown);
    c.removeEventListener("pointermove", onMove);
    c.removeEventListener("pointerup", onUp);
    c.removeEventListener("pointercancel", onUp);
    c.removeEventListener("wheel", onWheel);
    c.removeEventListener("contextmenu", noMenu);
  };
}
