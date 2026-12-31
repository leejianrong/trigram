import { afterEach, describe, expect, it, vi } from "vitest";
import { mountTurnstile } from "../../src/upload/turnstile";

afterEach(() => vi.unstubAllGlobals());
const mount = () => mountTurnstile({} as HTMLElement, () => undefined);

describe("mountTurnstile", () => {
  it("does nothing when no site key is configured", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ turnstile_site_key: null }));
    expect(await mount()).toBeNull();
  });
  it("does nothing when /config is not JSON (static host, test mocks)", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html></html>"));
    expect(await mount()).toBeNull();
  });
  it("does nothing when the request fails", async () => {
    vi.stubGlobal("fetch", async () => { throw new Error("offline"); });
    expect(await mount()).toBeNull();
  });
});
