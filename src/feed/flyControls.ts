import type { FlyInput } from "./fly";

const BASE = 120;
const KNOB = 52;

/** Touch controls for fly mode: a joystick (move) and two hold buttons (up, down). Looking is a drag on the canvas. */
export class FlyControls {
  readonly el = document.createElement("div");
  private stick = { x: 0, y: 0 };
  private vertical = 0;
  private keys = new Set<string>();
  private knob = document.createElement("div");
  private onKey = (e: KeyboardEvent, down: boolean) => {
    const k = e.key.toLowerCase();
    if (!KEYS.has(k)) return;
    e.preventDefault();
    if (down) this.keys.add(k);
    else this.keys.delete(k);
  };
  private keydown = (e: KeyboardEvent) => this.onKey(e, true);
  private keyup = (e: KeyboardEvent) => this.onKey(e, false);
  private blur = () => this.keys.clear();

  constructor() {
    this.el.className = "fly-controls";
    const base = document.createElement("div");
    base.className = "joystick";
    base.style.cssText = `width:${BASE}px;height:${BASE}px`;
    this.knob.className = "knob";
    this.knob.style.cssText = `width:${KNOB}px;height:${KNOB}px`;
    base.append(this.knob);
    this.bindStick(base);
    const vert = document.createElement("div");
    vert.className = "fly-vert";
    vert.append(this.holdButton("Up", "▲", 1), this.holdButton("Down", "▼", -1));
    this.el.append(base, vert);
  }

  /** Keyboard listeners exist only while the controls are active. */
  setActive(on: boolean): void {
    const w = window;
    const [add, remove] = [w.addEventListener.bind(w), w.removeEventListener.bind(w)];
    const op = on ? add : remove;
    op("keydown", this.keydown);
    op("keyup", this.keyup);
    op("blur", this.blur);
    if (!on) {
      this.keys.clear();
      this.stick = { x: 0, y: 0 };
      this.vertical = 0;
      this.knob.style.transform = "";
    }
  }

  read(): FlyInput {
    const k = this.keys;
    const axis = (pos: string[], neg: string[]) => (pos.some((x) => k.has(x)) ? 1 : 0) - (neg.some((x) => k.has(x)) ? 1 : 0);
    return {
      forward: clampUnit(this.stick.y + axis(["w", "arrowup"], ["s", "arrowdown"])),
      right: clampUnit(this.stick.x + axis(["d", "arrowright"], ["a", "arrowleft"])),
      up: clampUnit(this.vertical + axis(["e", " "], ["q", "shift"])),
    };
  }

  private bindStick(base: HTMLElement): void {
    let id = -1;
    const move = (e: PointerEvent) => {
      const r = base.getBoundingClientRect();
      const max = (BASE - KNOB) / 2;
      let dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
      const len = Math.hypot(dx, dy);
      if (len > max) { dx = (dx / len) * max; dy = (dy / len) * max; }
      this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
      this.stick = { x: dx / max, y: -dy / max };
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      id = -1;
      this.stick = { x: 0, y: 0 };
      this.knob.style.transform = "";
    };
    base.addEventListener("pointerdown", (e) => {
      if (id !== -1) return;
      id = e.pointerId;
      base.setPointerCapture(e.pointerId);
      move(e);
    });
    base.addEventListener("pointermove", (e) => { if (e.pointerId === id) move(e); });
    base.addEventListener("pointerup", end);
    base.addEventListener("pointercancel", end);
  }

  private holdButton(label: string, glyph: string, dir: number): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "fly-btn";
    b.textContent = glyph;
    b.setAttribute("aria-label", `Fly ${label.toLowerCase()}`);
    b.addEventListener("pointerdown", (e) => { b.setPointerCapture(e.pointerId); this.vertical = dir; });
    const stop = () => { if (this.vertical === dir) this.vertical = 0; };
    b.addEventListener("pointerup", stop);
    b.addEventListener("pointercancel", stop);
    return b;
  }
}

const KEYS = new Set(["w", "a", "s", "d", "q", "e", " ", "shift", "arrowup", "arrowdown", "arrowleft", "arrowright"]);
const clampUnit = (n: number) => Math.max(-1, Math.min(1, n));
