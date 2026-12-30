import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ICON_NAMES, icon, logoMark } from "../../src/ui/icons";

const root = path.resolve(import.meta.dirname, "../..");
const tokens = fs.readFileSync(path.join(root, "src/styles/tokens.css"), "utf8");

function vars(block: string): Record<string, string> {
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6,8})\s*;/g)].map((m) => [m[1]!, m[2]!]));
}
const lightBlock = /^:root \{([^}]*)\}/m.exec(tokens)![1]!;
const darkMedia = /prefers-color-scheme: dark\) \{\s*:root:not\(\[data-theme="light"\]\) \{([^}]*)\}/.exec(tokens)![1]!;
const darkAttr = /^:root\[data-theme="dark"\] \{([^}]*)\}/m.exec(tokens)![1]!;
const light = vars(lightBlock);
const dark = { ...light, ...vars(darkMedia) };

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

/** [text role, background role]: every text pairing the UI uses. AA for normal text is 4.5. */
const PAIRS: [string, string][] = [
  ["ink", "paper"], ["ink", "sunken"], ["muted", "paper"], ["muted", "sunken"], ["accent", "paper"], ["on-accent", "accent"], ["danger", "paper"], ["like", "paper"],
  ["stage-ink", "stage"], ["stage-muted", "stage"], ["stage-muted", "stage-raised"], ["stage-on-accent", "stage-accent"],
];

describe("design tokens", () => {
  for (const [name, theme] of [["light", light], ["dark", dark]] as const) {
    it(`${name} theme: all text pairs meet WCAG AA (4.5:1)`, () => {
      for (const [fg, bg] of PAIRS) {
        expect(theme[fg], `--${fg}`).toBeDefined();
        expect(theme[bg], `--${bg}`).toBeDefined();
        expect(contrast(theme[fg]!, theme[bg]!), `${fg} on ${bg} (${name})`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  it("the system-dark block and the data-theme=dark block define the same colours", () => {
    expect(vars(darkAttr)).toEqual(vars(darkMedia));
  });

  it("colours live only in tokens.css: no hex or rgb() elsewhere in styles or index.html", () => {
    const files = ["index.html", ...fs.readdirSync(path.join(root, "src/styles")).filter((f) => f.endsWith(".css") && f !== "tokens.css").map((f) => `src/styles/${f}`)];
    for (const f of files) {
      const text = fs.readFileSync(path.join(root, f), "utf8").replace(/<meta name="theme-color"[^>]*>/g, "");
      expect(text.match(/#[0-9a-fA-F]{6,8}\b(?![\w-])|rgba?\(/g) ?? [], f).toEqual([]);
    }
    expect(fs.readFileSync(path.join(root, "index.html"), "utf8")).not.toContain("<style");
  });
});

describe("icons", () => {
  it("renders every icon as an svg, decorative unless labelled", () => {
    expect(ICON_NAMES.length).toBeGreaterThanOrEqual(10);
    for (const n of ICON_NAMES) expect(icon(n)).toMatch(/^<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">/);
    expect(icon("like", { filled: true, label: "Like" })).toContain('class="icon filled" viewBox="0 0 24 24" role="img" aria-label="Like"');
  });
  it("the logo takes its colours from the tokens", () => {
    for (const t of ["--logo-1", "--logo-2", "--logo-3", "--logo-4", "--logo-core"]) expect(logoMark()).toContain(`var(${t})`);
    expect(logoMark()).not.toMatch(/#[0-9a-f]{6}/i);
  });
});
