import { afterEach, describe, expect, it, vi } from "vitest";
import { Group, PerspectiveCamera, Scene, type Ray } from "three";
import { detectXr, xrFlag } from "../../src/feed/xrSupport";
import { startXr, type XrHost } from "../../src/feed/xr";

describe("xrFlag", () => {
  it("is on only for xr=1", () => {
    expect(xrFlag("?xr=1")).toBe(true);
    expect(xrFlag("?a=2&xr=1")).toBe(true);
    expect(xrFlag("")).toBe(false);
    expect(xrFlag("?xr=0")).toBe(false);
  });
});

describe("detectXr", () => {
  it("false without navigator.xr", async () => expect(await detectXr({})).toBe(false));
  it("false when it throws or rejects", async () => {
    expect(await detectXr({ xr: { isSessionSupported: () => { throw new Error("x"); } } })).toBe(false);
    expect(await detectXr({ xr: { isSessionSupported: () => Promise.reject(new Error("x")) } })).toBe(false);
  });
  it("passes the answer through and asks for immersive-vr", async () => {
    const ask = vi.fn(async () => true);
    expect(await detectXr({ xr: { isSessionSupported: ask } })).toBe(true);
    expect(ask).toHaveBeenCalledWith("immersive-vr");
    expect(await detectXr({ xr: { isSessionSupported: async () => false } })).toBe(false);
  });
  it("false when the answer never comes", async () => {
    expect(await detectXr({ xr: { isSessionSupported: () => new Promise<boolean>(() => {}) } }, 20)).toBe(false);
  });
});

vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0, getContext: () => null }) });

interface FakeSource { handedness: string; targetRayMode: string; gamepad?: { axes: number[] }; targetRaySpace: object }
function fakes() {
  const loops: unknown[] = [];
  const listeners = new Map<string, Set<(e: never) => void>>();
  const count = () => [...listeners.values()].reduce((n, l) => n + l.size, 0);
  const inputSources: FakeSource[] = [];
  const session = {
    inputSources,
    addEventListener: (n: string, cb: (e: never) => void) => { (listeners.get(n) ?? listeners.set(n, new Set()).get(n)!).add(cb); },
    removeEventListener: (n: string, cb: (e: never) => void) => { listeners.get(n)?.delete(cb); },
    end: vi.fn(async () => { [...(listeners.get("end") ?? [])].forEach((l) => l(undefined as never)); }),
  };
  const fire = (n: string, e?: object) => [...(listeners.get(n) ?? [])].forEach((l) => l(e as never));
  const scene = new Scene(), camera = new PerspectiveCamera(), rig = new Group();
  camera.position.set(0, 1.6, 0); // the headset would set this
  const taps: Ray[] = [];
  const host = {
    renderer: {
      xr: { enabled: false, setReferenceSpaceType: vi.fn(), setSession: vi.fn(async () => {}), setFoveation: vi.fn(), setFramebufferScaleFactor: vi.fn(), getReferenceSpace: () => ({}) },
      setAnimationLoop: (cb: unknown) => loops.push(cb),
      render: vi.fn(),
    },
    scene, camera, rig, radius: 10, bounds: { min: [-50, 0, -50], max: [50, 5, 50] },
    tick: vi.fn(), restore: vi.fn(() => loops.push("feed")),
    tap: vi.fn((r: Ray) => taps.push(r.clone())), press: vi.fn(), release: vi.fn(), audio: vi.fn(),
  };
  const xr = { requestSession: vi.fn(async () => session as unknown as XRSession) };
  /** A frame whose pose for every space is the given position, looking down -Z. */
  const frame = (x: number, y: number, z: number) => ({ getPose: () => ({ transform: { position: { x, y, z }, orientation: { x: 0, y: 0, z: 0, w: 1 } } }) }) as unknown as XRFrame;
  const src = (o: Partial<FakeSource> = {}): FakeSource => ({ handedness: "right", targetRayMode: "tracked-pointer", targetRaySpace: {}, ...o });
  return { host: host as unknown as XrHost, h: host, loops, session, listeners, count, fire, xr, scene, camera, rig, taps, frame, src, inputSources };
}

describe("startXr", () => {
  it("takes over the loop, sets the documented defaults, and hands back on end", async () => {
    const f = fakes();
    const s = await startXr(f.host, f.xr);
    expect(f.xr.requestSession).toHaveBeenCalledWith("immersive-vr", { optionalFeatures: ["local-floor", "bounded-floor"] });
    expect(f.h.renderer.xr.enabled).toBe(true);
    expect(f.h.renderer.xr.setReferenceSpaceType).toHaveBeenCalledWith("local-floor");
    expect(f.h.renderer.xr.setFoveation).toHaveBeenCalledWith(1);
    expect(f.h.renderer.xr.setFramebufferScaleFactor).toHaveBeenCalledWith(1);
    expect(f.loops).toHaveLength(1);
    await s!.end();
    expect(f.h.renderer.xr.enabled).toBe(false);
    expect(f.loops).toHaveLength(2);
    expect(f.loops[1]).toBe("feed");
    expect(f.count()).toBe(0);
  });
  it("ignores a second start and a second end", async () => {
    const f = fakes();
    const s = await startXr(f.host, f.xr);
    expect(await startXr(f.host, f.xr)).toBeNull();
    await s!.end();
    await s!.end();
    expect(f.h.restore).toHaveBeenCalledTimes(1);
    const again = await startXr(f.host, f.xr); // free again
    expect(again).not.toBeNull();
    await again!.end();
  });
  it("restores the feed when the browser ends the session", async () => {
    const f = fakes();
    await startXr(f.host, f.xr);
    f.fire("end");
    expect(f.h.restore).toHaveBeenCalledTimes(1);
  });
  it("leaves the feed working when the request is denied or setSession fails", async () => {
    const f = fakes();
    f.xr.requestSession.mockRejectedValueOnce(new Error("denied"));
    await expect(startXr(f.host, f.xr)).rejects.toThrow("denied");
    expect(f.h.restore).not.toHaveBeenCalled();
    f.h.renderer.xr.setSession.mockRejectedValueOnce(new Error("boom"));
    await expect(startXr(f.host, f.xr)).rejects.toThrow("boom");
    expect(f.h.restore).toHaveBeenCalledTimes(1);
    expect(f.h.renderer.xr.enabled).toBe(false);
    await (await startXr(f.host, f.xr))!.end();
  });
});

type Loop = (t: number, frame?: XRFrame) => void;

let open: { end(): Promise<void> } | null = null;
afterEach(async () => { await open?.end(); open = null; });

describe("XR locomotion, select and exit panel", () => {
  it("start/end x10 leaves no listeners and no objects behind", async () => {
    const f = fakes();
    for (let i = 0; i < 10; i++) {
      const s = await startXr(f.host, f.xr);
      f.inputSources.push(f.src());
      (f.loops.at(-1) as Loop)(16, f.frame(0, 1.6, 0)); // a ray line appears
      expect(f.scene.children.length).toBeGreaterThan(1);
      await s!.end();
      f.inputSources.length = 0;
      expect(f.count()).toBe(0);
      expect(f.scene.children).toHaveLength(0);
      expect(f.camera.children).toHaveLength(0);
      expect(f.rig.children).toHaveLength(0);
    }
  });
  it("a select on the Exit VR panel ends the session", async () => {
    const f = fakes();
    open = await startXr(f.host, f.xr);
    const s = f.src();
    f.inputSources.push(s);
    const fr = f.frame(0, 1.3, 0);
    (f.loops.at(-1) as Loop)(16, fr); // first frame places the panel 1.2 m ahead of the head
    f.fire("select", { frame: fr, inputSource: s });
    expect(f.h.tap).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(f.h.restore).toHaveBeenCalledTimes(1);
    expect(f.count()).toBe(0);
  });
  it("a select that misses the panel is a tap along that ray; the first one wakes audio", async () => {
    const f = fakes();
    open = await startXr(f.host, f.xr);
    const s = f.src();
    f.inputSources.push(s);
    (f.loops.at(-1) as Loop)(16, f.frame(0, 1.6, 0));
    const up = f.frame(0, 3, 0); // pose far above the panel, still looking down -Z
    f.fire("selectstart", { frame: up, inputSource: s });
    f.fire("select", { frame: up, inputSource: s });
    f.fire("select", { frame: up, inputSource: s });
    expect(f.h.press).toHaveBeenCalledTimes(1);
    expect(f.h.tap).toHaveBeenCalledTimes(2);
    expect(f.h.audio).toHaveBeenCalledTimes(1);
    expect(f.taps[0]!.origin.y).toBeCloseTo(3);
    expect(f.taps[0]!.direction.z).toBeCloseTo(-1);
    f.fire("selectend", {});
    expect(f.h.release).toHaveBeenCalled();
    expect(f.h.restore).not.toHaveBeenCalled();
  });
  it("a select with no pose does nothing", async () => {
    const f = fakes();
    open = await startXr(f.host, f.xr);
    f.fire("select", { frame: { getPose: () => null }, inputSource: f.src() });
    expect(f.h.tap).not.toHaveBeenCalled();
  });
  it("left stick walks along the head, right stick snaps 30 degrees, sources without axes do not throw", async () => {
    const f = fakes();
    open = await startXr(f.host, f.xr);
    const loop = f.loops.at(-1) as Loop;
    f.inputSources.push(f.src({ handedness: "left", gamepad: { axes: [0, 0, 0, -1] } }), f.src({ handedness: "right", gamepad: { axes: [0, 0, 1, 0] } }), f.src({ handedness: "none", targetRayMode: "transient-pointer" }), f.src({ handedness: "left", gamepad: undefined }));
    loop(0, f.frame(0, 1.6, 0));
    loop(1000, f.frame(0, 1.6, 0));
    expect(f.rig.position.y).toBe(0);
    expect(f.rig.position.length()).toBeGreaterThan(0.3); // walked (dt is capped at 0.1 s)
    expect(f.rig.rotation.y).toBeCloseTo(-Math.PI / 6); // one flick, one turn
    loop(1016, f.frame(0, 1.6, 0));
    expect(f.rig.rotation.y).toBeCloseTo(-Math.PI / 6); // held stick: no second turn
    expect(f.h.renderer.render).toHaveBeenCalled();
  });
});
