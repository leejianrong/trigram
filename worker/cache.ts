/** Cache-Control for public media (TRI-52). Object names carry the version (`media/<post>/<media>/...`, docs/worlds.md), so a name never changes content. */
export const MEDIA_CACHE_CONTROL = "public, max-age=31536000, immutable";
/** manifest.json is the one mutable file next to the media: short, and serve a stale copy while the edge refetches. */
export const MANIFEST_CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=300";
/** Anything under /api: per-user or changing, never shared and never stored. */
export const API_CACHE_CONTROL = "private, no-store";
