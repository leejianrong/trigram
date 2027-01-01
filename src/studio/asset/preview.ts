// "Preview motion" (TRI-104): the behaviours run on the editor's own meshes the way the feed runs the compiled asset. For each group with a behaviour a node is made at the pivot
// (the compiler's own shape: node at `pivot`, geometry relative to it, `userData.behavior` and `userData.pivot`), the group's part meshes move under it, and the feed's Animator
// poses it. Stopping puts every mesh back under the root at its document position, so the rest pose is exact by construction. Pure apart from three.js objects; unit-tested with a fake Animator.
import { Group, type Object3D } from "three";
import { splitParts, type AssetDoc } from "../../../worker/validate/assetDoc";

/** The part of the feed's Animator this needs (src/feed/animator.ts). */
export interface Motion { attach(root: Object3D): void; update(t: number): void; clear(): void; readonly count: number }

export class MotionPreview {
  private nodes: Group[] = [];
  private moved: { mesh: Object3D; pos: [number, number, number] }[] = [];
  constructor(private root: Object3D, private meshOf: (partId: string) => Object3D | undefined, private motion: Motion) {}
  get running(): boolean { return this.nodes.length > 0; }
  /** Build the nodes and hand them to the animator. Returns how many things move; zero leaves the scene untouched. */
  start(doc: AssetDoc): number {
    this.stop();
    for (const { group, parts } of splitParts(doc).moving) {
      const node = new Group();
      node.name = group.id;
      node.position.set(...group.pivot);
      node.userData = { behavior: group.behavior, pivot: [...group.pivot] };
      for (const p of parts) {
        const mesh = this.meshOf(p.id);
        if (!mesh) continue;
        node.add(mesh);
        mesh.position.set(p.pos[0] - group.pivot[0], p.pos[1] - group.pivot[1], p.pos[2] - group.pivot[2]);
        this.moved.push({ mesh, pos: [...p.pos] });
      }
      this.root.add(node);
      this.nodes.push(node);
    }
    this.motion.attach(this.root);
    return this.motion.count;
  }
  /** Pose for `t` seconds; the caller decides not to call it under reduced motion. */
  frame(t: number): void { this.motion.update(t); }
  stop(): void {
    this.motion.clear();
    for (const { mesh, pos } of this.moved) { this.root.add(mesh); mesh.position.set(...pos); }
    for (const n of this.nodes) this.root.remove(n);
    this.moved = [];
    this.nodes = [];
  }
}
