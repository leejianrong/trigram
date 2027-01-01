import { describe, expect, it, vi } from "vitest";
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

function fakes() {
  const loops: unknown[] = [];
  const listeners: (() => void)[] = [];
  const session = {
    addEventListener: (_: "end", cb: () => void) => listeners.push(cb),
    removeEventListener: (_: "end", cb: () => void) => { listeners.splice(listeners.indexOf(cb), 1); },
    end: vi.fn(async () => { [...listeners].forEach((l) => l()); }),
  };
  const camera = { parent: null as unknown };
  const scene = { add: vi.fn(), remove: vi.fn() };
  const host = {
    renderer: {
      xr: { enabled: false, setReferenceSpaceType: vi.fn(), setSession: vi.fn(async () => {}), setFoveation: vi.fn(), setFramebufferScaleFactor: vi.fn() },
      setAnimationLoop: (cb: unknown) => loops.push(cb),
      render: vi.fn(),
    },
    scene, camera: { ...camera, add: vi.fn() }, rig: { add: vi.fn(), remove: vi.fn() },
    tick: vi.fn(), restore: vi.fn(() => loops.push("feed")),
  };
  const xr = { requestSession: vi.fn(async () => session as unknown as XRSession) };
  return { host: host as unknown as XrHost, h: host, loops, session, listeners, xr };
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
    expect(f.listeners).toHaveLength(0);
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
    f.listeners[0]!();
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
