// Lazy (dynamic import from the feed on the Enter VR tap path). TRI-105 / 42a: enter and leave an immersive-vr session on the shared renderer.
import type { Group, PerspectiveCamera, Scene } from "three";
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
    };
    setAnimationLoop(cb: (() => void) | null): void;
    render(scene: Scene, camera: PerspectiveCamera): void;
  };
  scene: Scene;
  camera: PerspectiveCamera;
  /** Empty group for the camera to ride in: local-floor puts the headset origin on the floor, so the rig is the spawn point. */
  rig: Group;
  tick(ms: number): void;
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
    scene.add(rig);
    rig.add(camera);
    let over = false;
    const finish = () => {
      if (over) return;
      over = true;
      session.removeEventListener("end", finish);
      rig.remove(camera);
      scene.remove(rig);
      renderer.xr.enabled = false;
      host.restore(); // the feed's loop replaces ours: exactly one driver
      if (active === claim) active = null;
    };
    session.addEventListener("end", finish);
    claim.end = async () => { if (!over) await session.end(); finish(); };
    renderer.setAnimationLoop(() => { host.tick(performance.now()); renderer.render(scene, camera); });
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
