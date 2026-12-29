import { describe, expect, it } from "vitest";
import { parseManifest } from "../../src/feed/manifest";
import { postIdFromPath, postUrl, renderPost } from "../../src/share";

const item = parseManifest([{ id: "x1", kind: "world", title: 'Street <&> "corner"', format: "spz", file: "a.spz", poster: "a.webp", bytes: 1, license: "CC-BY-4.0", author: "Ana" }], "https://m.example")[0]!;
const page = "<!doctype html><html><head><title>Trigram</title></head><body></body></html>";

describe("post links", () => {
  it("reads the post id from /p/<id> only", () => {
    expect(postIdFromPath("/p/fx-1")).toBe("fx-1");
    expect(postIdFromPath("/p/fx-1/")).toBe("fx-1");
    for (const no of ["/", "/p", "/p/", "/assets", "/p/a/b", "/pp/a", "/p/a%20b"]) expect(postIdFromPath(no), no).toBeNull();
  });
  it("builds the permalink", () => expect(postUrl("https://t.example", "fx-1")).toBe("https://t.example/p/fx-1"));
});

describe("preview tags", () => {
  const html = renderPost(page, item, "https://t.example");
  it("sets the title and the open-graph and twitter tags with the poster", () => {
    expect(html).toContain("<title>Street &lt;&amp;&gt; &quot;corner&quot; · Trigram</title>");
    expect(html).toContain('property="og:image" content="https://m.example/a.webp"');
    expect(html).toContain('property="og:url" content="https://t.example/p/x1"');
    expect(html).toContain('property="og:description" content="World by Ana · CC-BY-4.0"');
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain('<link rel="canonical" href="https://t.example/p/x1" />');
  });
  it("escapes post text so a title cannot inject markup", () => {
    expect(html).not.toContain('<&>');
    expect(renderPost(page, { ...item, title: '"><script>alert(1)</script>' }, "https://t.example")).not.toContain("<script>");
  });
  it("keeps the rest of the page", () => expect(html).toContain("<body></body></html>"));
});
