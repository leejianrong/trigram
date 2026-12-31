import * as THREE from "three";

export interface Box {
  min: [number, number, number];
  max: [number, number, number];
}

/** Box holding the middle `lo..hi` quantiles of packed xyz points, per axis. A few stray points no longer blow up the framing. */
export function percentileBox(points: Float32Array, lo = 0.01, hi = 0.99): Box {
  const n = Math.floor(points.length / 3);
  if (n === 0) return { min: [0, 0, 0], max: [0, 0, 0] };
  const min: [number, number, number] = [0, 0, 0], max: [number, number, number] = [0, 0, 0];
  const axis = new Float32Array(n);
  for (let a = 0; a < 3; a++) {
    for (let i = 0; i < n; i++) axis[i] = points[i * 3 + a]!;
    axis.sort();
    min[a] = axis[Math.min(n - 1, Math.floor(lo * n))]!;
    max[a] = axis[Math.min(n - 1, Math.floor(hi * n))]!;
  }
  return { min, max };
}

const UNIT = new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5));

/** World box of a node: its geometry, or for an empty marker node (a hitbox, see kit.py) the unit cube moved by the node's transform. */
export function nodeBox(node: THREE.Object3D, out: THREE.Box3): THREE.Box3 {
  return out.setFromObject(node).isEmpty() ? out.copy(UNIT).applyMatrix4(node.matrixWorld) : out;
}
