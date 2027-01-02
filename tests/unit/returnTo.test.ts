import { beforeEach, describe, expect, it } from "vitest";
import { rememberReturn, safeReturnPath, takeReturn } from "../../src/auth/returnTo";

const O = "https://trigram.test";
class Mem {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

describe("safeReturnPath", () => {
  it("keeps same-origin paths with query and fragment", () => {
    expect(safeReturnPath("/g/studio-one?media=https://fixtures.test#invite=gi_abc1234567", O)).toBe("/g/studio-one?media=https://fixtures.test#invite=gi_abc1234567");
    expect(safeReturnPath("/", O)).toBe("/");
  });
  it.each([
    "//evil.com", "/\\evil.com", "\\\\evil.com", "https://evil.com/x", "http://trigram.test/x", "javascript:alert(1)", "data:text/html,x",
    "evil.com", "", "/a\nb", "/a\tb", "/a\u0000b", "/login", "/login?x=1", "/login/", "/login#token=abc", "/" + "a".repeat(512),
  ])("rejects %j", (v) => expect(safeReturnPath(v, O)).toBeNull());
  it("rejects non-strings", () => { expect(safeReturnPath(null, O)).toBeNull(); expect(safeReturnPath(5, O)).toBeNull(); });
});

describe("remember and take", () => {
  let s: Mem;
  beforeEach(() => { s = new Mem(); (globalThis as { location?: unknown }).location = { origin: O, pathname: "/g/x", search: "", hash: "" }; });
  it("round-trips once, then the key is gone", () => {
    rememberReturn("/g/x#invite=gi_abc1234567", 1000, s);
    expect(takeReturn(2000, s, O)).toBe("/g/x#invite=gi_abc1234567");
    expect(takeReturn(2000, s, O)).toBeNull();
  });
  it("ignores stale values (over 30 min) and clears them", () => {
    rememberReturn("/g/x", 0, s);
    expect(takeReturn(31 * 60_000, s, O)).toBeNull();
    expect(s.m.size).toBe(0);
  });
  it("refuses to store an unsafe path and ignores tampered storage", () => {
    rememberReturn("//evil.com", 0, s);
    expect(s.m.size).toBe(0);
    s.setItem("trigram.returnTo", JSON.stringify({ path: "//evil.com", at: 0 }));
    expect(takeReturn(1, s, O)).toBeNull();
    s.setItem("trigram.returnTo", "not json");
    expect(takeReturn(1, s, O)).toBeNull();
  });
});
