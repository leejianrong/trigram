import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Autosaver, moveDraft, readDraft, writeDraft, type SaveStatus } from "../../src/studio/autosave";
import { ApiError, StudioApi, explain } from "../../src/studio/api";

beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("window", globalThis); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function make(save: (d: string) => Promise<unknown>) {
  const status: SaveStatus[] = [];
  const a = new Autosaver({ save, onStatus: (s) => status.push(s), now: () => Date.now() });
  return { a, status };
}
describe("autosave", () => {
  it("saves once, 3 s after the last change, however many changes came before", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { a, status } = make(save);
    a.change("1"); await vi.advanceTimersByTimeAsync(2000);
    a.change("2"); await vi.advanceTimersByTimeAsync(2000);
    a.change("3");
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("3");
    expect(status).toEqual(["saving", "saved"]);
  });
  it("skips a document identical to the saved one", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { a } = make(save);
    a.markSaved("same");
    a.change("same");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(save).not.toHaveBeenCalled();
    a.change("x"); await vi.advanceTimersByTimeAsync(3000);
    a.change("x"); await vi.advanceTimersByTimeAsync(10_000);
    expect(save).toHaveBeenCalledTimes(1);
  });
  it("a change back to the saved text before the timer cancels the save", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { a } = make(save);
    a.markSaved("A");
    a.change("B"); a.change("A");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(save).not.toHaveBeenCalled();
  });
  it("never starts two saves less than 3 s apart, even for a change right after a save", async () => {
    const starts: number[] = [];
    const { a } = make(async () => { starts.push(Date.now()); });
    a.change("1"); await vi.advanceTimersByTimeAsync(3000);
    a.change("2"); await vi.advanceTimersByTimeAsync(3000);
    expect(starts).toHaveLength(2);
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(3000);
  });
  it("a change during a save is saved after it, not lost", async () => {
    let release!: () => void;
    const save = vi.fn().mockImplementationOnce(() => new Promise<void>((r) => (release = r))).mockResolvedValue(undefined);
    const { a } = make(save);
    a.change("1"); await vi.advanceTimersByTimeAsync(3000);
    a.change("2");
    release(); await vi.advanceTimersByTimeAsync(3000);
    expect(save.mock.calls.map((c) => c[0])).toEqual(["1", "2"]);
  });
  it("reports offline on failure and retries with backoff until it works", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down")).mockResolvedValue(undefined);
    const { a, status } = make(save);
    a.change("1"); await vi.advanceTimersByTimeAsync(3000);
    expect(status.at(-1)).toBe("offline");
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(save).toHaveBeenCalledTimes(3);
    expect(status.at(-1)).toBe("saved");
  });
  it("flush saves now; flushNow hands the pending text to a keepalive sender", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { a } = make(save);
    a.change("1");
    await a.flush();
    expect(save).toHaveBeenCalledWith("1");
    const send = vi.fn();
    a.change("2");
    a.flushNow(send);
    expect(send).toHaveBeenCalledWith("2");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(save).toHaveBeenCalledTimes(1); // the timer was cleared: the keepalive send took over
  });
});

describe("local copy", () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
  it("round-trips, tolerates junk, and moves from the local key to a post id", () => {
    const s = mem();
    expect(readDraft("local", s)).toBeNull();
    writeDraft("local", { doc: "{}", savedAt: 1, synced: false }, s);
    expect(readDraft("local", s)).toEqual({ doc: "{}", savedAt: 1, synced: false });
    s.setItem("trigram.studio.draft.bad", "not json");
    expect(readDraft("bad", s)).toBeNull();
    moveDraft("local", "p1", s);
    expect(readDraft("local", s)).toBeNull();
    expect(readDraft("p1", s)).toMatchObject({ doc: "{}", postId: "p1" });
  });
});

describe("api client", () => {
  const res = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
  const api = (f: (u: string, i?: RequestInit) => Promise<Response>) => new StudioApi(f, () => ({ "x-trigram-csrf": "1" }));
  it("creates a world post with the CC-BY default and returns its id", async () => {
    const f = vi.fn().mockResolvedValue(res(201, { id: "p9" }));
    expect(await api(f).createWorld("")).toBe("p9");
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("/api/v1/posts");
    expect(JSON.parse(init.body)).toEqual({ kind: "world", title: "Untitled world", license: "CC-BY-4.0" });
    expect(init.headers["x-trigram-csrf"]).toBe("1");
  });
  it("saves a scene with PUT, optionally keepalive, and reads the new version", async () => {
    const f = vi.fn().mockResolvedValue(res(201, { version: 3 }));
    expect(await api(f).saveScene("p9", '{"v":1}', true)).toEqual({ version: 3 });
    expect(f.mock.calls[0]![0]).toBe("/api/v1/posts/p9/scene");
    expect(f.mock.calls[0]![1]).toMatchObject({ method: "PUT", keepalive: true, body: '{"v":1}' });
  });
  it("turns failures into ApiError with plain words: 401, 429 with Retry-After, 501, over budget, offline", async () => {
    await expect(api(async () => res(401, {})).saveScene("p", "{}")).rejects.toMatchObject({ status: 401, message: expect.stringContaining("Sign in") });
    const e = await api(async () => res(429, { error: { code: "rate_limited" } }, { "retry-after": "30" })).asset("a-1", 1).catch((x: ApiError) => x);
    expect(e).toMatchObject({ status: 429, retryAfter: 30 });
    expect((e as ApiError).message).toContain("busy");
    await expect(api(async () => res(501, { error: { code: "not_supported" } })).publish("p", 1)).rejects.toMatchObject({ message: "Publishing worlds needs the home server. This deployment cannot compile them yet; your scene is saved." });
    await expect(api(async () => res(422, { error: { code: "scene_over_budget", message: "The scene is over its triangles budget: 400,000 against a limit of 300,000.", suggestion: "Remove instances." } })).saveScene("p", "{}")).rejects.toMatchObject({ message: "The scene is over its triangles budget: 400,000 against a limit of 300,000. Remove instances." });
    await expect(api(async () => { throw new TypeError("net"); }).saveScene("p", "{}")).rejects.toMatchObject({ status: null, code: "offline" });
  });
  it("reads an asset's footprint and file link from one call", async () => {
    const f = vi.fn().mockResolvedValue(res(200, { id: "a-1", version: 2, title: "Mug", credit_line: "Mug by Ana", footprint: { w: 1, d: 2, h: 3 }, glb_url: "https://m/x.glb", author: { kind: "agent" } }));
    expect(await api(f).asset("a-1", 2)).toEqual({ glbUrl: "https://m/x.glb", info: { id: "a-1", version: 2, title: "Mug", footprint: { w: 1, d: 2, h: 3 }, credit: "Mug by Ana", kind: "agent" } });
    expect(f.mock.calls[0]![0]).toBe("/api/v1/library/a-1/versions/2");
  });
  it("signedIn is false for 401 and for a network error", async () => {
    expect(await api(async () => res(200, { id: "u1" })).signedIn()).toBe(true);
    expect(await api(async () => res(200, {})).signedIn()).toBe(false);
    expect(await api(async () => res(401, {})).signedIn()).toBe(false);
    expect(await api(async () => { throw new Error("x"); }).signedIn()).toBe(false);
  });
  it("lists unavailable assets by id", () => {
    expect(explain(422, { error: { code: "asset_unavailable", unavailable: [{ asset: "a-1" }, { asset: "a-2" }] } }, "publish")).toContain("a-1, a-2");
  });
});
