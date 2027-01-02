import type { FeedItem } from "./feed/manifest";

/** /p/<id> is the permalink of a post. Returns the id, or null for any other path. */
export function postIdFromPath(pathname: string): string | null {
  const m = /^\/p\/([\w.-]+)\/?$/.exec(pathname);
  return m ? m[1]! : null;
}

export const postUrl = (origin: string, id: string): string => `${origin}/p/${id}`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** What a preview needs of a post: a seed FeedItem or an API post both fit. */
export type PreviewItem = Pick<FeedItem, "id" | "kind" | "title" | "posterUrl" | "license" | "author" | "credit">;

/** Adds the post's title and poster to the page head so chat apps and crawlers (which do not run scripts) show a preview. */
export function renderPost(html: string, item: PreviewItem, origin: string): string {
  const title = `${item.title} · Trigram`;
  const description = `${item.kind === "world" ? "World" : "3D asset"} by ${item.credit?.by ?? item.author} · ${item.license}`;
  const tags = [
    ["og:type", "article"], ["og:site_name", "Trigram"], ["og:title", item.title], ["og:description", description],
    ["og:image", item.posterUrl], ["og:url", postUrl(origin, item.id)],
    ["twitter:card", "summary_large_image"], ["twitter:title", item.title], ["twitter:image", item.posterUrl],
  ].map(([k, v]) => `<meta ${k!.startsWith("og:") ? "property" : "name"}="${k}" content="${esc(v!)}" />`);
  return html
    .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`)
    .replace("</head>", `    <link rel="canonical" href="${esc(postUrl(origin, item.id))}" />\n    ${tags.join("\n    ")}\n  </head>`);
}
