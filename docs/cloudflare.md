# Cloudflare edge: tunnel, DNS and cache rules (TRI-52, ADR-0011)

Goal: media is served from Cloudflare's edge, so the home upload line only sees cache misses. Target: repeat media requests show `cf-cache-status: HIT`, and origin traffic is under 10 percent of downloads.

**Every dashboard step below is Jian's (needs-human).** Nothing in the repo applies them, and no agent has Cloudflare access.

## What the origin already sends
| Path | Served by | Cache-Control | Notes |
|---|---|---|---|
| `media/<post>/<media>/model.(glb\|spz)`, `poster.webp` on the media hostname | Garage (website, port 3902) | `public, max-age=31536000, immutable` | Set when the optimizer publishes the object (`worker/cache.ts`). Names carry the version, so content under a name never changes. |
| `manifest.json` on the media hostname | Garage | `public, max-age=60, stale-while-revalidate=300` | Mutable. Upload it with that header (`scripts/seed/upload.sh` does for R2; with Garage use `aws s3 cp --cache-control ...`). |
| `/assets/*` | the app | `public, max-age=31536000, immutable` | Hashed file names. |
| `/`, client routes, `/sw.js`, `/manifest.webmanifest` | the app | `no-cache` + `ETag` | Revalidates with `If-None-Match`, answered 304. |
| other static files (icons, fonts) | the app | `public, max-age=3600` + `ETag` | |
| `/p/<id>` share preview | the app | `public, max-age=60` | |
| `/api/*` | the app | `private, no-store` | Set on every API answer, errors included. |

Objects published before this change have no Cache-Control stored. The Cache Rule below overrides the origin value, so they are covered anyway. Unverified: whether Garage's website endpoint returns the stored `Cache-Control` (check step 5).

## Layout
- `trigram.example.com`: the app (`http://<release>-trigram:8080`). Cookies and the API live here.
- `media.example.com`: public media only (`http://<release>-trigram-garage:3902`). A separate hostname means requests carry no cookies, so Cloudflare can cache them (TRI-37). Set `MEDIA_BASE` / the feed's media base to `https://media.example.com`.
- Garage chooses the bucket from the Host header (`<bucket>.web.garage`, `root_domain` in the chart's `garage.toml`). The tunnel route must therefore rewrite Host to `media.web.garage` (the value of `mediaBucket`).

## 1. Tunnel and public hostnames
Pick one mode.

**A. Remotely managed (token, the chart default).** Routes live in the dashboard. Zero Trust > Networks > Tunnels > your tunnel > Public Hostname:
1. `trigram.example.com` -> HTTP `trigram-trigram:8080`.
2. `media.example.com` -> HTTP `trigram-trigram-garage:3902`. Open Additional settings > HTTP Settings and set **HTTP Host Header** to `media.web.garage`.
3. The dashboard creates the proxied DNS CNAMEs for you.
(Names assume a release called `trigram`; see `deploy.md`.)

**B. Locally managed (routes in the chart).** `cloudflared tunnel create trigram` on any machine gives a tunnel id and a credentials JSON. Then:
```
kubectl -n trigram create secret generic cloudflared-creds --from-file=credentials.json=<path>
helm upgrade trigram deploy/helm/trigram -n trigram --reuse-values \
  --set cloudflared.enabled=true --set cloudflared.local.enabled=true \
  --set cloudflared.local.tunnelId=<id> --set cloudflared.local.credentialsSecret.name=cloudflared-creds \
  --set cloudflared.local.hostnames.app=trigram.example.com --set cloudflared.local.hostnames.media=media.example.com
```
The chart writes the ingress rules and the Host rewrite. DNS is still yours (step 2). Do not combine this with a token: in token mode cloudflared ignores local ingress rules.

## 2. DNS
DNS > Records, for each hostname a **proxied** (orange cloud) CNAME to `<tunnel-id>.cfargotunnel.com`. A grey-cloud record bypasses the cache and exposes the tunnel name.

## 3. Cache Rules
Caching > Cache Rules > Create rule. Order matters; rules run top to bottom.
1. **API: bypass.** If URI Path starts with `/api/` (any hostname) -> Cache eligibility: Bypass cache. (Defence in depth: the origin already sends `private, no-store`.)
2. **Manifest: short.** If Hostname equals `media.example.com` and URI Path equals `/manifest.json` -> Eligible for cache; Edge TTL: Use cache-control header if present (the origin says 60 s); Browser TTL: Respect origin.
3. **Media: cache everything.** If Hostname equals `media.example.com` -> Eligible for cache; Edge TTL: Ignore cache-control header and use 1 year (this also covers older objects that have no header); Browser TTL: Respect origin; Respect strong ETags on. Rule 2 sits above it so the manifest keeps its short TTL.
4. Leave the app hostname on defaults. Cloudflare does not cache HTML by default, and `/assets/*` follows its immutable header.

Do not enable Always Online, Rocket Loader, or Auto Minify on the media hostname.

## 4. Free-plan terms
ADR-0011 lists the risk that the free plan restricts serving mostly non-HTML content. Re-read the current Self-Serve Subscription Agreement section on that before launch.

## 5. Verify with curl
Pick a real media URL (`media/<post>/<media>/model.glb`, or `manifest.json`):
```
U=https://media.example.com/media/<post>/<media>/model.glb
curl -sI "$U" | grep -iE '^(HTTP|cf-cache-status|age|cache-control|etag|set-cookie)'
curl -sI "$U" | grep -iE '^(cf-cache-status|age)'
```
Expected: the first call may be `MISS` (or `EXPIRED`), the second `cf-cache-status: HIT` with `age:` above 0. Also expected: `cache-control: public, max-age=31536000, immutable` and no `set-cookie`. `DYNAMIC` means the rule did not match (check hostname and that the record is proxied); `BYPASS` means a bypass rule or a `Set-Cookie`. If `cache-control` is missing from the origin answer, Garage is not returning the stored header: the edge TTL override still works, but the browser TTL then needs "Override origin" in rule 2.
App checks: `curl -sI https://trigram.example.com/assets/<hash>.js` (immutable, HIT on the second call); `curl -sI https://trigram.example.com/api/v1/posts` must show `cache-control: private, no-store` and no HIT.

## 6. Drill: repeat requests hit, origin traffic under 10 percent (Jian)
1. Note the baseline, in the cluster: `kubectl -n trigram port-forward deploy/trigram-trigram-cloudflared 2000:2000`, then `curl -s localhost:2000/metrics | grep -E 'cloudflared_tunnel_(total_requests|response_by_code)'` and the Garage Service log count: `kubectl -n trigram logs sts/trigram-trigram-garage --since=10m | grep -c GET` (Garage logs requests to its web endpoint at info level; if it logs nothing, raise `RUST_LOG=garage_web=info` on the pod, or use the metrics alone).
2. Download volume at the edge: Cloudflare dashboard > Analytics & Logs > Traffic (or Caching > Cache analytics), filter hostname `media.example.com`. Note total requests and bandwidth, and "Cached" versus "Uncached".
3. Generate load: from a few networks (phone on mobile data, laptop) open the feed and scroll through 20 posts twice, then run `for i in $(seq 50); do curl -s -o /dev/null "$U"; done`.
4. Compare. Pass when (cached bytes / total bytes) is at least 90 percent for `media.example.com`, and the growth in tunnel requests for the media route is under 10 percent of the growth in edge requests. Garage bytes served (the origin side) should match the uncached bytes in the dashboard.
5. Record the numbers (date, requests, cached percent) on the TRI-52 card. If the hit rate is low, check rule order, `Vary` and `Set-Cookie` on media responses, and that objects have stable URLs (no query-string signatures on the public URL).

## Takedown and cached media (TRI-18)
Public media is not proxied by the app: it is served by Garage, and Cache Rule 3 lets the edge keep an object for a year. A takedown (`POST /admin/reports/:id/resolve`) therefore does two things. It marks the post `removed`, so the API stops handing out its URLs (410) at once. And it deletes the post's `media/<post>/<media>/model.*` and `poster.webp` from the media bucket (`MEDIA_STORE`; only keys under `media/<post id>/`, never the seed bucket). Deleting the origin copy stops new fetches, but **an edge or browser copy that was already cached can still be served until it expires or is purged: up to 1 year (the immutable header and the 1-year edge TTL), and anyone holding the URL can reach it until then.** Closing that gap needs a Cloudflare purge by URL (Purge Cache API, a zone-scoped token set by Jian through `dopbase`). That is not wired: the takedown log lists the deleted keys, so the URLs to purge are known. The Worker deployment has no binding to the public media bucket, so there a takedown hides the post but deletes no files (the response says `failed`, and a later resolve retries).
