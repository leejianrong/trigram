import { afterEach, describe, expect, it, vi } from "vitest";
import { putWithProgress, startUpload, UploadError } from "../../src/upload/client";

class FakeXhr {
  static last: FakeXhr;
  upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  status = 200;
  responseText = "";
  method = "";
  url = "";
  headers: Record<string, string> = {};
  sent: unknown;
  constructor() { FakeXhr.last = this; }
  open(m: string, u: string) { this.method = m; this.url = u; }
  setRequestHeader(k: string, v: string) { this.headers[k] = v; }
  send(body: unknown) { this.sent = body; }
}

afterEach(() => vi.unstubAllGlobals());

describe("upload client", () => {
  it("reports progress as bytes go out and resolves on success", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const seen: [number, number][] = [];
    const file = new Blob(["x".repeat(100)]);
    const done = putWithProgress("/api/v1/media/m1/content", file, (s, t) => seen.push([s, t]), { "x-dev-user": "ana" });
    const x = FakeXhr.last;
    expect([x.method, x.url, x.headers, x.sent]).toEqual(["PUT", "/api/v1/media/m1/content", { "x-dev-user": "ana" }, file]);
    x.upload.onprogress!({ lengthComputable: true, loaded: 40, total: 100 });
    x.upload.onprogress!({ lengthComputable: false, loaded: 50, total: 0 }); // ignored
    x.upload.onprogress!({ lengthComputable: true, loaded: 100, total: 100 });
    x.onload!();
    await done;
    expect(seen).toEqual([[40, 100], [100, 100]]);
  });

  it("turns an API error into an UploadError with its code", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const p = putWithProgress("/u", new Blob(["x"]), () => {});
    Object.assign(FakeXhr.last, { status: 400, responseText: JSON.stringify({ error: { code: "size_mismatch", message: "Expected 5 bytes, got 1" } }) });
    FakeXhr.last.onload!();
    await expect(p).rejects.toMatchObject({ code: "size_mismatch", message: "Expected 5 bytes, got 1" });
  });

  it("reports a dropped connection as a network error", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const p = putWithProgress("/u", new Blob(["x"]), () => {});
    FakeXhr.last.onerror!();
    await expect(p).rejects.toBeInstanceOf(UploadError);
    await expect(p).rejects.toMatchObject({ code: "network" });
  });

  it("starts an upload with the file's name and size", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ media_id: "m1", upload_url: "/api/v1/media/m1/content" }), { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await startUpload("p1", { name: "chair.glb", size: 1024, type: "model/gltf-binary" })).toEqual({ mediaId: "m1", uploadUrl: "/api/v1/media/m1/content" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/posts/p1/media");
    expect(JSON.parse(init.body as string)).toEqual({ filename: "chair.glb", bytes: 1024, content_type: "model/gltf-binary" });
  });

  it("surfaces a start error by code", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { code: "unsupported_type", message: "Upload one of: .glb" } }), { status: 415 }));
    await expect(startUpload("p1", { name: "a.exe", size: 1, type: "" })).rejects.toMatchObject({ code: "unsupported_type" });
  });
});
