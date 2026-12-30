import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { Animator } from "../../src/feed/animator";

const scene = () => {
  const root = new THREE.Group();
  const blades = new THREE.Object3D();
  blades.name = "blades";
  blades.position.set(1, 2, 3);
  blades.userData.behavior = "spin y 90";
  const cloud = new THREE.Object3D();
  cloud.name = "cloud";
  cloud.userData.behavior = "bob x 2 4";
  const still = new THREE.Object3D();
  root.add(blades, cloud, still);
  return { root, blades, cloud, still };
};

describe("Animator", () => {
  it("moves only the nodes that declare a behaviour, around their own pivot", () => {
    const { root, blades, still } = scene();
    const a = new Animator();
    a.attach(root);
    expect(a.count).toBe(2);
    a.update(1);
    expect(new THREE.Euler().setFromQuaternion(blades.quaternion).y).toBeCloseTo(Math.PI / 2);
    expect(blades.position.toArray()).toEqual([1, 2, 3]);
    expect(still.quaternion.w).toBe(1);
  });
  it("turns about the stated pivot even when the node origin is elsewhere", () => {
    const root = new THREE.Group();
    const part = new THREE.Object3D();
    part.name = "blades";
    part.position.set(10, 0, 0); // origin moved by the optimizer
    part.userData = { behavior: "spin y 90", pivot: [8, 0, 0] };
    root.add(part);
    const a = new Animator();
    a.attach(root);
    a.update(1); // a quarter turn about y around x = 8: the origin, 2 to the right of the pivot, swings to 2 in front of it
    expect(part.position.x).toBeCloseTo(8, 5);
    expect(part.position.z).toBeCloseTo(-2, 5);
  });
  it("bobs from the node's own start position and returns to the file's pose at t = 0", () => {
    const { root, cloud } = scene();
    cloud.position.set(5, 0, 0);
    const a = new Animator();
    a.attach(root);
    a.update(100);
    expect(cloud.position.x).not.toBe(5);
    a.update(0);
    expect(Math.abs(cloud.position.x - 5)).toBeLessThanOrEqual(2); // phase offsets the start; amplitude bounds it
    a.clear();
    expect(a.count).toBe(0);
  });
  it("picks the nearest tappable node under a ray and ignores the rest", () => {
    const root = new THREE.Group();
    const mk = (name: string, x: number, tap?: string) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
      m.name = name;
      m.position.set(x, 0, 0);
      if (tap) m.userData.tap = tap;
      root.add(m);
    };
    mk("near", 0, "sound bell; hop");
    mk("far", 0, "sound pop");
    root.children[1]!.position.set(0, 0, -5);
    mk("plain", 3);
    root.updateMatrixWorld(true);
    const a = new Animator();
    a.attach(root);
    expect(a.tappable).toBe(2);
    expect(a.pick(new THREE.Ray(new THREE.Vector3(0, 0, 10), new THREE.Vector3(0, 0, -1)))).toEqual({ sound: "bell", effect: "hop" });
    expect(a.pick(new THREE.Ray(new THREE.Vector3(3, 0, 10), new THREE.Vector3(0, 0, -1)))).toBeNull();
  });
  it("a tap effect lifts the node, then it settles back", () => {
    const root = new THREE.Group();
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    m.userData.tap = "hop";
    root.add(m);
    root.updateMatrixWorld(true);
    const a = new Animator();
    a.attach(root);
    a.pick(new THREE.Ray(new THREE.Vector3(0, 0, 10), new THREE.Vector3(0, 0, -1)));
    const t0 = performance.now() / 1000;
    a.update(t0 + 0.35);
    expect(m.position.y).toBeGreaterThan(0.4);
    a.update(t0 + 2);
    expect(m.position.y).toBe(0);
  });
});
