import { afterEach, describe, expect, it, vi } from "vitest";
import { AI_KEY, getAiPref, setAiPref, withAi } from "../../src/ui/aiPref";

const store = (v?: string) => { const m = new Map<string, string>(v === undefined ? [] : [[AI_KEY, v]]); return { m, s: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, x: string) => void m.set(k, x) } }; };

describe("the AI content preference", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("defaults to show, and only the exact value hide hides", () => {
    expect(getAiPref(store().s)).toBe("show");
    expect(getAiPref(store("hide").s)).toBe("hide");
    for (const junk of ["", "HIDE", "1", "false", "show"]) expect(getAiPref(store(junk).s)).toBe("show");
  });
  it("shows when storage is missing or throws", () => {
    expect(getAiPref(null)).toBe("show");
    expect(getAiPref({ getItem: () => { throw new Error("blocked"); }, setItem: () => undefined })).toBe("show");
    expect(() => setAiPref("hide", { getItem: () => null, setItem: () => { throw new Error("blocked"); } })).not.toThrow();
  });
  it("saves under trigram.ai and announces the change", () => {
    const heard: unknown[] = [];
    vi.stubGlobal("dispatchEvent", (e: CustomEvent) => heard.push(e.type + ":" + e.detail));
    const { m, s } = store();
    setAiPref("hide", s);
    expect(m.get("trigram.ai")).toBe("hide");
    setAiPref("show", s);
    expect(getAiPref(s)).toBe("show");
    expect(heard).toEqual(["trigram:ai:hide", "trigram:ai:show"]);
  });
  it("adds agents=hide only when hiding, with ? or & as needed", () => {
    expect(withAi("/feed", "show")).toBe("/feed");
    expect(withAi("/feed", "hide")).toBe("/feed?agents=hide");
    expect(withAi("/feed?cursor=x", "hide")).toBe("/feed?cursor=x&agents=hide");
  });
});
