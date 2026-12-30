import * as THREE from "three";
import { evaluate, parseBehaviors, phaseOf, type Behavior } from "./behaviors";

interface Moving { node: THREE.Object3D; list: Behavior[]; phase: number; p: THREE.Vector3; q: THREE.Quaternion; pivot: THREE.Vector3 }
const UNIT = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
const qd = new THREE.Quaternion();
const off = new THREE.Vector3();

/** Moves the nodes of the current scene that declare a behaviour. Holds nothing when a scene has none. */
export class Animator {
  private moving: Moving[] = [];

  /** Find behaviours in a freshly loaded scene. */
  attach(root: THREE.Object3D): void {
    this.moving = [];
    root.traverse((node) => {
      const list = parseBehaviors(node.userData?.behavior);
      if (!list.length) return;
      const pv = node.userData.pivot;
      // The pivot is where the part turns. The optimizer may move a node's origin, so the file states it; default is the node's own origin.
      const pivot = Array.isArray(pv) && pv.length === 3 && pv.every(Number.isFinite) ? new THREE.Vector3(...(pv as [number, number, number])) : node.position.clone();
      this.moving.push({ node, list, phase: phaseOf(node.name), p: node.position.clone(), q: node.quaternion.clone(), pivot });
    });
  }

  clear(): void {
    this.moving = [];
  }

  get count(): number {
    return this.moving.length;
  }

  /** Pose every moving node for time `t` (seconds). Starting pose is the file's own, so t = 0 matches the poster. */
  update(t: number): void {
    for (const m of this.moving) {
      m.node.position.copy(m.p);
      m.node.quaternion.copy(m.q);
      for (const b of m.list) {
        const e = evaluate(b, t, m.phase);
        if (e.translate) m.node.position.addScaledVector(UNIT[b.axis], e.translate);
        if (e.rotate) {
          qd.setFromAxisAngle(UNIT[b.axis], e.rotate);
          m.node.quaternion.multiply(qd);
          // turning about a pivot that is not the node origin also swings the origin round it
          off.copy(m.p).sub(m.pivot).applyQuaternion(qd).sub(m.p).add(m.pivot);
          m.node.position.add(off);
        }
      }
    }
  }
}
