// Dev seed bucket (see docs/seed.md). Override with ?media=<base url> (tests do this).
export const DEFAULT_MEDIA_BASE = "https://pub-7f148a7cf9e44d2987764ba3ef8ad20f.r2.dev";

export function mediaBase(search = globalThis.location?.search ?? ""): string {
  const override = new URLSearchParams(search).get("media");
  return (override ?? DEFAULT_MEDIA_BASE).replace(/\/$/, "");
}
