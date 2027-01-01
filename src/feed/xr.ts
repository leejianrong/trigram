// Lazy (dynamic import from the feed on the Enter VR tap path). TRI-105 / 42a: enter and leave an immersive-vr session on the shared renderer.
import { CanvasTexture, DoubleSide, Line, LineBasicMaterial, BufferGeometry, Float32BufferAttribute, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, Raycaster, Ray, RingGeometry, Vector3 } from "./viewer"; // one copy of three.js, in the viewer chunk
import type { Group, PerspectiveCamera, Scene } from "three";
import type { Box } from "./bounds";
import { flySpeed } from "./fly";
import { applyHeadYaw, comfortVignette, moveVector, SNAP_RAD, snapTurn, stick, turnAbout, yawOfMatrix, type Rig } from "./xrInput";
import { detectXr, xrFlag } from "./xrSupport";

/** What the session needs from the viewer. `restore` puts the feed's own frame loop, pixel ratio and size back. */
export interface XrHost {
  renderer: {
    xr: {
      enabled: boolean;
      setReferenceSpaceType(t: string): void;
      setSession(s: XRSession): Promise<void>;
      setFoveation(v: number): void;
      setFramebufferScaleFactor(v: number): void;
      getReferenceSpace(): XRReferenceSpace | null;
    };
    setAnimationLoop(cb: ((t: number, frame?: XRFrame) => void) | null): void;
    render(scene: Scene, camera: PerspectiveCamera): void;
  };
  scene: Scene;
  camera: PerspectiveCamera;
  /** Empty group for the camera to ride in: local-floor puts the headset origin on the floor, so the rig is the spawn point. */
  rig: Group;
  /** Bounding radius and box of the world: walking speed and where the rig may go. */
  radius: number;
  bounds: Box;
  tick(ms: number): void;
  /** The feed's tap, press and release along a ray (the same code the touch handler uses). */
  tap(ray: Ray): void;
  press(ray: Ray): void;
  release(): void;
  /** Resume audio from a user gesture when the user had sound on. */
  audio(): void;
  restore(): void;
}
interface XrSystem { requestSession(mode: "immersive-vr", init: XRSessionInit): Promise<XRSession> }

let active: { end(): Promise<void> } | null = null;

/** Starts a session on a mesh world: head-tracked at the world origin, standing on y=0. Resolves with an `end()`; ignored (null) while one is running. */
export async function startXr(host: XrHost, xr: XrSystem | undefined = (navigator as { xr?: XrSystem }).xr): Promise<{ end(): Promise<void> } | null> {
  if (active || !xr) return null;
  const { renderer, scene, camera, rig } = host;
  const claim = active = { end: async () => {} };
  try {
    const session = await xr.requestSession("immersive-vr", { optionalFeatures: ["local-floor", "bounded-floor"] });
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType("local-floor");
    renderer.xr.setFoveation(1);
    renderer.xr.setFramebufferScaleFactor(1);
    const ui = buildUi(camera, scene);
    scene.add(rig, ui.panel);
    rig.add(camera);
    const pose: Rig = { x: 0, z: 0, yaw: 0 };
    const snap = { armed: true };
    let vignette = 0, last = 0, placed = false, audioOn = false;
    const m = new Matrix4(), q = new Quaternion(), p = new Vector3(), ray = new Ray(), caster = new Raycaster();
    /** World-space ray (or matrix) of an input source's target ray space this frame; null without a pose. */
    const rayOf = (frame: XRFrame | undefined, src: XRInputSource): Ray | null => {
      const space = renderer.xr.getReferenceSpace();
      const t = space && frame?.getPose(src.targetRaySpace, space)?.transform;
      if (!t) return null;
      rig.updateMatrixWorld(true);
      m.compose(p.set(t.position.x, t.position.y, t.position.z), q.set(t.orientation.x, t.orientation.y, t.orientation.z, t.orientation.w), ONE).premultiply(rig.matrixWorld);
      ray.origin.setFromMatrixPosition(m);
      ray.direction.set(0, 0, -1).transformDirection(m);
      return ray;
    };
    const placePanel = () => {
      camera.updateMatrixWorld(true);
      const yaw = yawOfMatrix(camera.matrixWorld.elements);
      const e = camera.matrixWorld.elements;
      ui.panel.position.set(e[12]! - Math.sin(yaw) * 1.2, e[13]! - 0.3, e[14]! - Math.cos(yaw) * 1.2);
      ui.panel.rotation.set(0, yaw, 0);
      ui.panel.updateMatrixWorld(true);
    };
    const onSelect = (e: XRInputSourceEvent) => {
      const r = rayOf(e.frame, e.inputSource);
      if (!r) return;
      if (!audioOn) { audioOn = true; host.audio(); }
      caster.ray.copy(r);
      if (caster.intersectObject(ui.panel).length) { void claim.end(); return; }
      host.tap(r);
    };
    const onStart = (e: XRInputSourceEvent) => { const r = rayOf(e.frame, e.inputSource); if (r) host.press(r); };
    const onEnd = () => host.release();
    const onSqueeze = () => placePanel();
    const events: [string, (e: XRInputSourceEvent) => void][] = [["select", onSelect], ["selectstart", onStart], ["selectend", onEnd], ["squeeze", onSqueeze]];
    for (const [n, f] of events) session.addEventListener(n as "select", f as never);
    let over = false;
    const finish = () => {
      if (over) return;
      over = true;
      session.removeEventListener("end", finish);
      for (const [n, f] of events) session.removeEventListener(n as "select", f as never);
      host.release();
      ui.dispose();
      rig.remove(camera);
      scene.remove(rig, ui.panel);
      rig.position.set(0, 0, 0);
      rig.rotation.set(0, 0, 0);
      renderer.xr.enabled = false;
      host.restore(); // the feed's loop replaces ours: exactly one driver
      if (active === claim) active = null;
    };
    session.addEventListener("end", finish);
    claim.end = async () => { if (!over) await session.end(); finish(); };
    renderer.setAnimationLoop((t, frame) => {
      const dt = Math.min(0.1, Math.max(0, (t - last) / 1000));
      last = t;
      host.tick(t);
      let move = { forward: 0, right: 0 }, turn = 0;
      const seen = new Set<XRInputSource>();
      for (const src of session.inputSources) {
        const axes = src.gamepad?.axes;
        if (axes) {
          if (src.handedness === "left") move = moveVector(axes);
          else if (src.handedness === "right") turn = snapTurn(stick(axes)[0], snap);
        }
        if (src.targetRayMode !== "tracked-pointer") continue;
        seen.add(src);
        const r = rayOf(frame, src);
        const line = ui.line(src);
        line.visible = !!r;
        if (r) { line.position.copy(r.origin); line.quaternion.setFromUnitVectors(FWD, r.direction); line.updateMatrixWorld(true); }
      }
      ui.prune(seen);
      camera.updateMatrixWorld(true);
      const e = camera.matrixWorld.elements;
      if (!placed && frame) { placed = true; placePanel(); }
      if (turn) turnAbout(pose, e[12]!, e[14]!, -turn * SNAP_RAD);
      const moved = applyHeadYaw(pose, move, dt, yawOfMatrix(e), Math.min(4, flySpeed(host.radius)), host.bounds);
      rig.position.set(pose.x, 0, pose.z);
      rig.rotation.y = pose.yaw;
      vignette = comfortVignette(dt > 0 ? moved / dt / Math.min(4, flySpeed(host.radius)) : 0, turn ? 3 : 0, vignette, dt);
      ui.vignette.material.opacity = vignette;
      ui.vignette.visible = vignette > 0.01;
      renderer.render(scene, camera);
    });
    try { await renderer.xr.setSession(session); } catch (e) { finish(); await session.end().catch(() => {}); throw e; }
    return claim;
  } catch (e) {
    if (active === claim) active = null;
    throw e;
  }
}

/** Adds the Enter VR button to the entered world's UI when the browser can do immersive-vr. */
export async function mountXrButton(el: HTMLElement, host: () => XrHost | null, alive: () => boolean): Promise<void> {
  if (!xrFlag(location.search) || !(await detectXr()) || !alive()) return;
  const b = document.createElement("button");
  b.className = "xr-btn";
  b.type = "button";
  b.setAttribute("data-testid", "enter-vr");
  b.textContent = "Enter VR";
  b.setAttribute("aria-label", "Enter VR");
  b.addEventListener("click", async () => {
    const h = host();
    if (!h) return;
    try { await startXr(h); } catch (e) { window.dispatchEvent(new CustomEvent("trigram:toast", { detail: `Could not start VR: ${e instanceof Error ? e.message : "denied"}` })); }
  });
  el.append(b);
}

const ONE = new Vector3(1, 1, 1), FWD = new Vector3(0, 0, -1);

/** Everything the session adds to the scene besides the rig: comfort vignette (on the camera), exit panel, controller ray lines. `dispose` frees all of it. */
function buildUi(camera: PerspectiveCamera, scene: Scene) {
  const vg = new Mesh(new RingGeometry(0.16, 1.2, 32), new MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0, depthTest: false, depthWrite: false, side: DoubleSide }));
  vg.position.z = -0.3;
  vg.renderOrder = 999;
  vg.visible = false;
  vg.frustumCulled = false;
  camera.add(vg);

  const canvas = document.createElement("canvas");
  canvas.width = 256; canvas.height = 96;
  const c = canvas.getContext("2d");
  if (c) {
    c.fillStyle = "#1b1b22"; c.fillRect(0, 0, 256, 96);
    c.strokeStyle = "#fff"; c.lineWidth = 4; c.strokeRect(4, 4, 248, 88);
    c.fillStyle = "#fff"; c.font = "bold 44px sans-serif"; c.textAlign = "center"; c.textBaseline = "middle";
    c.fillText("Exit VR", 128, 50);
  }
  const tex = new CanvasTexture(canvas);
  const panel = new Mesh(new PlaneGeometry(0.4, 0.15), new MeshBasicMaterial({ map: tex, depthTest: false }));
  panel.renderOrder = 998;
  panel.name = "exit-vr";

  const lineGeo = new BufferGeometry();
  lineGeo.setAttribute("position", new Float32BufferAttribute([0, 0, 0, 0, 0, -3], 3));
  const lineMat = new LineBasicMaterial({ color: 0xffffff });
  const lines = new Map<XRInputSource, Line>();
  return {
    vignette: vg as Mesh<RingGeometry, MeshBasicMaterial>,
    panel,
    line(src: XRInputSource): Line {
      let l = lines.get(src);
      if (!l) { l = new Line(lineGeo, lineMat); l.frustumCulled = false; lines.set(src, l); scene.add(l); }
      return l;
    },
    prune(seen: Set<XRInputSource>): void {
      for (const [src, l] of lines) if (!seen.has(src)) { l.removeFromParent(); lines.delete(src); }
    },
    dispose(): void {
      for (const l of lines.values()) l.removeFromParent();
      lines.clear();
      camera.remove(vg);
      vg.geometry.dispose(); vg.material.dispose();
      panel.geometry.dispose(); (panel.material as MeshBasicMaterial).dispose(); tex.dispose();
      lineGeo.dispose(); lineMat.dispose();
    },
  };
}
