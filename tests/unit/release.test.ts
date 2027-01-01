import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs modules without types
import { bumpImageTags, checkVersions, parseChartVersions } from "../../scripts/release-version.mjs";
// @ts-expect-error plain .mjs modules without types
import { diffMigrations, formatDraft, newEnvVars, parseSubjects } from "../../scripts/changelog-draft.mjs";

describe("checkVersions", () => {
  const ok = { tag: "v0.2.0", packageVersion: "0.2.0", chartVersion: "0.2.0", chartAppVersion: "0.2.0" };
  it("accepts matching versions", () => expect(checkVersions(ok)).toEqual([]));
  it("rejects a malformed tag", () => {
    expect(checkVersions({ ...ok, tag: "0.2.0" })).not.toEqual([]);
    expect(checkVersions({ ...ok, tag: "v0.2" })).not.toEqual([]);
    expect(checkVersions({ ...ok, tag: "v0.2.0-rc1" })).not.toEqual([]);
  });
  it("names each mismatch", () => {
    const p = checkVersions({ ...ok, packageVersion: "0.1.0", chartVersion: "0.1.0", chartAppVersion: "dev" });
    expect(p).toHaveLength(3);
    expect(p.join("\n")).toMatch(/package\.json/);
    expect(p.join("\n")).toMatch(/Chart\.yaml version/);
    expect(p.join("\n")).toMatch(/appVersion/);
  });
  it("without a tag only checks the three agree", () => {
    expect(checkVersions({ ...ok, tag: undefined })).toEqual([]);
    expect(checkVersions({ ...ok, tag: undefined, chartVersion: "0.1.0" })).toHaveLength(1);
  });
});

describe("parseChartVersions", () => {
  it("reads version and appVersion, quoted or not", () => {
    expect(parseChartVersions('name: x\nversion: 0.1.0\nappVersion: "0.1.0"\n')).toEqual({ chartVersion: "0.1.0", chartAppVersion: "0.1.0" });
  });
});

describe("bumpImageTags", () => {
  const text = 'image:\n  repository: r\n  tag: "0.1.0" # release-tag\noptimizer:\n  image:\n    tag: "0.1.0" # release-tag\n    other: 1\nfoo:\n  tag: "keep"\n';
  it("rewrites exactly the marked lines", () => {
    const { text: out, count } = bumpImageTags(text, "0.2.0");
    expect(count).toBe(2);
    expect(out).toBe(text.replaceAll('"0.1.0"', '"0.2.0"'));
  });
  it("reports zero when nothing is marked", () => expect(bumpImageTags("a: 1\n", "0.2.0").count).toBe(0));
});

describe("parseSubjects", () => {
  it("extracts PR number and card ids from squash subjects", () => {
    const r = parseSubjects(["Appeals, notices and audit-log view (TRI-100, 79c) (#119)", "Fix typo (#120)", "Direct commit without a PR"]);
    expect(r).toEqual([
      { title: "Appeals, notices and audit-log view (TRI-100, 79c)", pr: 119, card: "TRI-100" },
      { title: "Fix typo", pr: 120, card: null },
      { title: "Direct commit without a PR", pr: null, card: null },
    ]);
  });
});

describe("diffMigrations", () => {
  it("lists added migrations in both trees, sorted, ignoring others", () => {
    const lines = ["A\tmigrations/0009_x.sql", "A\tmigrations/pg/0009_x.sql", "M\tmigrations/pg/0002_y.sql", "A\tdocs/x.md", "A\tmigrations/pg/0008_a.sql"];
    expect(diffMigrations(lines)).toEqual({ d1: ["migrations/0009_x.sql"], pg: ["migrations/pg/0008_a.sql", "migrations/pg/0009_x.sql"], modified: ["migrations/pg/0002_y.sql"] });
  });
});

describe("newEnvVars", () => {
  it("finds env names added in a diff and flags secrets", () => {
    const diff = "+++ b/server/config.ts\n+  foo: env.NEW_THING || null,\n+  k: env.SOME_API_KEY,\n-  old: env.REMOVED,\n   ctx: env.UNCHANGED,\n";
    expect(newEnvVars(diff)).toEqual([{ name: "NEW_THING", secret: false }, { name: "SOME_API_KEY", secret: true }]);
  });
});

describe("formatDraft", () => {
  const prs = parseSubjects(["B thing (TRI-12) (#2)", "A thing (TRI-3) (#1)", "Plain (#4)", "TRI-5: Echoed prefix (#5)"]);
  it("drops a repeated card prefix", () => {
    const md = formatDraft({ from: "a", to: "b", prs, migrations: { d1: [], pg: [], modified: [] }, env: [] });
    expect(md).toContain("- TRI-5: Echoed prefix (#5)");
  });
  it("groups cards first in card order, then other", () => {
    const md = formatDraft({ from: "v0.1.0", to: "v0.2.0", prs, migrations: { d1: [], pg: ["migrations/pg/0009_x.sql"], modified: [] }, env: [{ name: "X_KEY", secret: true }] });
    expect(md.indexOf("TRI-3")).toBeLessThan(md.indexOf("TRI-12"));
    expect(md).toContain("- TRI-3: A thing (#1)");
    expect(md).toContain("### Other changes\n- Plain (#4)");
    expect(md).toContain("migrations/pg/0009_x.sql");
    expect(md).toContain("`X_KEY` (secret)");
  });
  it("says none when there is nothing", () => {
    const md = formatDraft({ from: "a", to: "b", prs: [], migrations: { d1: [], pg: [], modified: [] }, env: [] });
    expect(md).toContain("No database migrations.");
    expect(md).toContain("No new environment variables.");
  });
});
