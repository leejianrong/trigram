import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { Emitters } from "../../src/feed/emitters";
import { LIMITS } from "../../src/feed/particles";

const marker = (root: THREE.Object3D, emit: string, at: [number, number, number], size: [number, number, number], extra: Record<string, string> = {}) => {
  const n = new THREE.Object3D();
  n.name = `m${root.children.length}`;
  n.position.set(...at);
  n.scale.set(...size);
  n.userData = { emit, ...extra };
  root.add(n);
  return n;
};

describe("Emitters", () => {
  it("makes one Points (one draw call) per marker, over the marker's box, and ignores plain nodes", () => {
    const root = new THREE.Group(), scene = new THREE.Scene(), e = new Emitters();
    marker(root, "flake 10 8 1 0.05 0.2", [0, 5, 0], [10, 4, 6]);
    root.add(new THREE.Object3D());
    e.attach(root, scene, 0);
    expect(e.count).toBe(1);
    const points = scene.children[0] as THREE.Points;
    expect(points.isPoints).toBe(true);
    expect(points.position.toArray()).toEqual([0, 3, 0]); // floor of the box: centre y 5 minus half of 4
    expect(points.frustumCulled).toBe(false);
    expect(e.particles).toBe(40); // rate 10 x cycle min(8, 4 / 1)
  });
  it("applies the per-world cap across emitters and the emitter count limit", () => {
    const root = new THREE.Group(), e = new Emitters();
    for (let i = 0; i < LIMITS.emitters + 5; i++) marker(root, "smoke 500 30 1 0.1", [i, 0, 0], [1, 1, 1]);
    e.attach(root, new THREE.Scene(), 0);
    expect(e.count).toBe(LIMITS.emitters);
    expect(e.particles).toBeLessThanOrEqual(LIMITS.perWorld);
  });
  it("uses the world transform of a nested marker", () => {
    const root = new THREE.Group(), scene = new THREE.Scene(), e = new Emitters();
    const parent = new THREE.Group();
    parent.position.set(10, 0, 0);
    root.add(parent);
    marker(parent, "dust 5 4 0.1 0.05", [0, 1, 0], [2, 2, 2]);
    e.attach(root, scene, 0);
    expect(scene.children[0]!.position.toArray()).toEqual([10, 0, 0]);
  });
  it("frees the GPU resources and removes the particles on clear", () => {
    const root = new THREE.Group(), scene = new THREE.Scene(), e = new Emitters();
    marker(root, "bubble 5 4 0.3 0.05", [0, 0, 0], [1, 1, 1]);
    e.attach(root, scene, 0);
    const points = scene.children[0] as THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
    const g = vi.spyOn(points.geometry, "dispose"), m = vi.spyOn(points.material, "dispose");
    e.clear();
    expect([g.mock.calls.length, m.mock.calls.length, scene.children.length, e.count, e.particles]).toEqual([1, 1, 0, 0, 0]);
  });
  it("re-attaching replaces the previous scene's emitters", () => {
    const scene = new THREE.Scene(), e = new Emitters();
    for (let i = 0; i < 2; i++) {
      const root = new THREE.Group();
      marker(root, "spark 5 1 1 0.05", [0, 0, 0], [1, 1, 1]);
      e.attach(root, scene, 0);
    }
    expect(scene.children.length).toBe(1);
  });
  it("a still scene draws time zero, a running one follows the clock", () => {
    const root = new THREE.Group(), scene = new THREE.Scene(), e = new Emitters();
    marker(root, "flake 10 8 1 0.05", [0, 0, 0], [1, 4, 1]);
    e.attach(root, scene, 100);
    const u = (scene.children[0] as THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>).material.uniforms;
    e.update(103, 500);
    expect([u.uTime!.value, u.uPx!.value]).toEqual([3, 500]);
    e.still(500);
    expect(u.uTime!.value).toBe(0);
  });
  it("a tap on a burst marker sets it off; a miss, or a marker with no burst, does not", () => {
    const root = new THREE.Group(), scene = new THREE.Scene(), e = new Emitters();
    marker(root, "smoke 5 4 1 0.2", [0, 0, 0], [1, 1, 1], { burst: "confetti 20" });
    marker(root, "flake 5 4 1 0.2", [20, 0, 0], [1, 1, 1]);
    e.attach(root, scene, 10);
    expect(scene.children.length).toBe(3); // stream, burst, stream
    expect(e.burst(new THREE.Ray(new THREE.Vector3(20, 0, 5), new THREE.Vector3(0, 0, -1)), 12)).toBe(false);
    expect(e.burst(new THREE.Ray(new THREE.Vector3(5, 0, 0), new THREE.Vector3(0, 0, -1)), 12)).toBe(false);
    expect(e.burst(new THREE.Ray(new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 0, -1)), 12)).toBe(true);
    const burst = scene.children.find((c) => (c as THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>).material.uniforms.uBurst!.value === 1) as THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
    expect(burst.material.uniforms.uStart!.value).toBe(2);
  });
});
