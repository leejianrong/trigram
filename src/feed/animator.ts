import * as THREE from "three";
import { evaluate, parseBehaviors, phaseOf, type Behavior } from "./behaviors";
import { effectAt, parseTap, TAP_SECONDS, type Tap } from "./tap";

interface Moving {
  node: THREE.Object3D; list: Behavior[]; phase: number; pivot: THREE.Vector3;
  p: THREE.Vector3; q: THREE.Quaternion; s: THREE.Vector3;
  tap: Tap | null; tapAt: number;
}
const UNIT = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
const qd = new THREE.Quaternion();
const off = new THREE.Vector3();
const box = new THREE.Box3();
const hit = new THREE.Vector3();

/** Moves the nodes of the current scene that declare a behaviour or a tap action. Holds nothing when a scene has none. */
export class Animator {
  private moving: Moving[] = [];

  /** Find behaviours and taps in a freshly loaded scene. */
  attach(root: THREE.Object3D): void {
    this.moving = [];
    root.traverse((node) => {
      const list = parseBehaviors(node.userData?.behavior);
      const tap = parseTap(node.userData?.tap);
      if (!list.length && !tap) return;
      const pv = node.userData.pivot;
      // The pivot is where the part turns. The optimizer may move a node's origin, so the file states it; default is the node's own origin.
      const pivot = Array.isArray(pv) && pv.length === 3 && pv.every(Number.isFinite) ? new THREE.Vector3(...(pv as [number, number, number])) : node.position.clone();
      this.moving.push({ node, list, phase: phaseOf(node.name), p: node.position.clone(), q: node.quaternion.clone(), s: node.scale.clone(), pivot, tap, tapAt: -Infinity });
    });
  }

  clear(): void {
    this.moving = [];
  }

  get count(): number {
    return this.moving.length;
  }

  /** How many nodes answer to a tap. */
  get tappable(): number {
    return this.moving.filter((m) => m.tap).length;
  }

  /** The tappable node a ray hits first, tested against its padded bounding box so small things are easy to hit on a phone. */
  pick(ray: THREE.Ray): Tap | null {
    const m = this.hit(ray);
    return m ? this.trigger(m) : null;
  }

  /** The tap of the node a ray hits first, without triggering it (a press that may turn into a hold). */
  peek(ray: THREE.Ray): Tap | null {
    return this.hit(ray)?.tap ?? null;
  }

  private hit(ray: THREE.Ray): Moving | null {
    let best: { m: Moving; d: number } | null = null;
    for (const m of this.moving) {
      if (!m.tap) continue;
      box.setFromObject(m.node);
      if (box.isEmpty()) continue;
      box.expandByScalar(Math.max(0.12, box.getSize(hit).length() * 0.12));
      const at = ray.intersectBox(box, hit);
      if (at && (!best || ray.origin.distanceTo(at) < best.d)) best = { m, d: ray.origin.distanceTo(at) };
    }
    return best?.m ?? null;
  }

  private trigger(m: Moving): Tap {
    m.tapAt = performance.now() / 1000;
    return m.tap!;
  }

  /** Pose every moving node for time `t` (seconds). Starting pose is the file's own, so t = 0 matches the poster. */
  update(t: number): void {
    for (const m of this.moving) {
      m.node.position.copy(m.p);
      m.node.quaternion.copy(m.q);
      m.node.scale.copy(m.s);
      for (const b of m.list) {
        const e = evaluate(b, t, m.phase);
        if (e.translate) m.node.position.addScaledVector(UNIT[b.axis], e.translate);
        if (e.rotate) this.turn(m, b.axis, e.rotate);
      }
      const u = (t - m.tapAt) / TAP_SECONDS;
      if (m.tap?.effect && u >= 0 && u <= 1) {
        const e = effectAt(m.tap.effect, u);
        m.node.scale.multiplyScalar(e.scale);
        m.node.position.y += e.lift;
        if (e.turn) this.turn(m, "y", e.turn);
      }
    }
  }

  private turn(m: Moving, axis: "x" | "y" | "z", angle: number): void {
    qd.setFromAxisAngle(UNIT[axis], angle);
    m.node.quaternion.multiply(qd);
    // turning about a pivot that is not the node origin also swings the origin round it
    off.copy(m.p).sub(m.pivot).applyQuaternion(qd).sub(m.p).add(m.pivot);
    m.node.position.add(off);
  }
}
