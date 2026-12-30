export const MAX_TAGS = 10;
const MAX_TAG_LENGTH = 30;

/** Lowercase, no leading #, letters, digits and hyphens only, so a tag is safe in a URL and in a search box. */
function normalise(raw: string): string {
  return raw.normalize("NFKC").toLowerCase().replace(/^#+/, "").replace(/[^\p{L}\p{N}-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, MAX_TAG_LENGTH).replace(/-+$/, "");
}

/** Tags from a list, or from text like "#Low-Poly, cozy  #cozy": normalised, deduplicated in first-seen order, at most MAX_TAGS. */
export function parseTags(input: string | readonly string[]): string[] {
  const parts = typeof input === "string" ? input.split(/[\s,]+/) : input;
  const seen = new Set<string>();
  for (const p of parts) {
    const t = normalise(p);
    if (t) seen.add(t);
  }
  return [...seen].slice(0, MAX_TAGS);
}
