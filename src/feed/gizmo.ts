import { clamp, projectAxes, type AxisId, type OrbitState } from "./orbit";

const SIZE = 104;
const R = 34; // how far an axis ball sits from the centre

/** Blender-style axis widget: drag the background to orbit freely, tap an axis ball to snap to that view. */
export class ViewGizmo {
  readonly el = document.createElement("div");
  private balls = new Map<AxisId, HTMLButtonElement>();
  private lines = new Map<AxisId, SVGLineElement>();
  private drag: { x: number; y: number; id: number; moved: boolean; ball: AxisId | null } | null = null;

  constructor(private orbit: OrbitState) {
    this.el.className = "gizmo";
    this.el.style.cssText = `width:${SIZE}px;height:${SIZE}px`;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", `${-SIZE / 2} ${-SIZE / 2} ${SIZE} ${SIZE}`);
    this.el.append(svg);
    for (const id of ["+x", "+y", "+z"] as AxisId[]) {
      const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
      line.setAttribute("stroke", COLOR[id]);
      line.setAttribute("stroke-width", "2.5");
      svg.append(line);
      this.lines.set(id, line);
    }
    for (const id of ["+x", "-x", "+y", "-y", "+z", "-z"] as AxisId[]) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `ball ${id[0] === "-" ? "neg" : "pos"}`;
      b.dataset.axis = id;
      b.setAttribute("aria-label", `View from ${AXIS_NAME[id]}`);
      b.style.setProperty("--c", COLOR[id]);
      if (id[0] === "+") b.textContent = id[1]!.toUpperCase();
      // Pointer taps are handled in bindDrag (the gizmo captures the pointer, which retargets click). Keyboard activation arrives here with detail 0.
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        if (e.detail === 0) this.orbit.snapToAxis(id);
      });
      this.el.append(b);
      this.balls.set(id, b);
    }
    this.bindDrag();
  }

  /** Reposition balls for the current camera. Call every frame; it only writes inline styles. */
  update(): void {
    const half = SIZE / 2;
    for (const p of projectAxes(this.orbit.azimuth, this.orbit.elevation)) {
      const b = this.balls.get(p.id)!;
      b.style.transform = `translate(${p.x * R - 11}px, ${p.y * R - 11}px)`;
      b.style.left = `${half}px`;
      b.style.top = `${half}px`;
      b.style.zIndex = String(Math.round((p.depth + 1) * 10));
      b.style.opacity = String(clamp(0.55 + p.depth * 0.45, 0.35, 1));
      const line = this.lines.get(p.id);
      if (line) {
        line.setAttribute("x2", String(p.x * R));
        line.setAttribute("y2", String(p.y * R));
      }
    }
  }

  private bindDrag(): void {
    this.el.addEventListener("pointerdown", (e) => {
      const ball = (e.target as HTMLElement).closest<HTMLElement>(".ball")?.dataset.axis as AxisId | undefined;
      this.drag = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false, ball: ball ?? null };
      this.el.setPointerCapture(e.pointerId);
    });
    this.el.addEventListener("pointermove", (e) => {
      const d = this.drag;
      if (!d || e.pointerId !== d.id) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if (!d.moved && Math.hypot(dx, dy) < 4) return;
      d.moved = true;
      this.orbit.orbit(-dx * 0.012, dy * 0.012);
      d.x = e.clientX;
      d.y = e.clientY;
    });
    const end = (e: PointerEvent) => {
      const d = this.drag;
      if (d?.id !== e.pointerId) return;
      this.drag = null;
      if (e.type === "pointerup" && !d.moved && d.ball) this.orbit.snapToAxis(d.ball);
    };
    this.el.addEventListener("pointerup", end);
    this.el.addEventListener("pointercancel", end);
  }
}

const COLOR: Record<AxisId, string> = { "+x": "var(--axis-x)", "-x": "var(--axis-x)", "+y": "var(--axis-y)", "-y": "var(--axis-y)", "+z": "var(--axis-z)", "-z": "var(--axis-z)" };
const AXIS_NAME: Record<AxisId, string> = { "+x": "the right", "-x": "the left", "+y": "above", "-y": "below", "+z": "the front", "-z": "the back" };
