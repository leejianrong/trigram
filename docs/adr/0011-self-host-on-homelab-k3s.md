# ADR-0011: Self-host on the homelab k3s behind Cloudflare, move to a cloud provider later

- Status: Accepted (Jian, 2026-12-31). Supersedes ADR-0003.
- Deciders: Jian, Claude

## Context
ADR-0003 chose Cloudflare Workers, D1 and R2 to stay free. Jian wants the app running on the homelab before any public release: no bill, data under their control, and room to tune. A move to AWS, GCP or Azure is expected once there are enough users.

## Decision
- **Runtime:** a Node API server (Hono) in a container on k3s. It serves the built app, `/api/v1` and the `/p/<id>` share previews. The Worker handlers move across with their tests.
- **Database:** Postgres (replaces D1). Migrations are plain SQL files.
- **Object storage:** Garage, through the S3 API (replaces R2). Code talks to a small storage interface, never to a vendor SDK type.
- **Optimizer:** runs as an isolated pod on the same cluster (replaces the paid optimizer host in TRI-36): no network access except Garage, CPU, memory and time limits, a queue with a concurrency cap.
- **Edge:** Cloudflare is only the DNS proxy, the Tunnel (outbound only: no open ports, no static IP needed) and the free CDN. Media is immutable with a one-year cache, so most downloads never reach home.
- **Deploy:** a Helm chart (app, Postgres, Garage, optimizer, cloudflared). Secrets come from the existing secret flow, never from the repo.
- **Portability rule:** only the S3 API, Postgres and containers. That keeps the later move to a managed cloud (RDS or Cloud SQL, S3 or GCS, a managed Kubernetes) a config change.

## Capacity estimate (rough, to be measured)
Assumes 15 MB of media per session, 90% served by the CDN, a 1 Gbps symmetric line.
- About 1.5 MB per session reaches the house, so bandwidth is not the first limit.
- The first limits are Postgres and CPU, and the optimizer queue.
- One modest node should carry a few thousand daily active users. Revisit at roughly 5k to 10k daily active users, or when an outage at home would cost real money or an uptime promise is wanted.

## Risks
- **Cloudflare free-plan terms** restrict serving a disproportionate share of non-HTML content (large files, video) through the proxy. A 3D feed is mostly large files. Unlikely to bite at small scale; verify the current wording before launch. Fallback: serve media from a paid Cloudflare storage and CDN, or from the cloud provider.
- **Uptime and ISP:** a home line has no SLA, and residential terms may restrict public services. Check the plan before launch.
- **Untrusted uploads are processed at home:** hence the isolated optimizer pod and the quotas in TRI-53.
- **Backups:** the homelab holds the only copy until TRI-51 is done.

## Consequences
The Worker code stays in the repo until the Node server passes the same API tests, so we can go back. D1 and R2 specific code (`wrangler.jsonc`, the seed bucket scripts) are replaced in TRI-48 and TRI-49. The public seed bucket moves to Garage behind the tunnel.

## Update 2026-12-31: how a job reaches the optimizer pod (TRI-50)
The app hands the pod a job over HTTP on a cluster-internal Service (filename, post kind, presigned Garage GET and PUT URLs) and receives the result back; the app writes the database. The pod therefore holds no Postgres address or credentials and no bucket keys, and its NetworkPolicy allows ingress from the app only and egress to Garage's S3 port and DNS only. Details: `docs/optimizer.md`.

## Update 2026-12-31: media edge layout (TRI-52)
No decision changes. Detail: public media stays on its own cookieless hostname routed to Garage's website port with the Host header rewritten to `<bucket>.web.garage`, the optimizer publishes media with `Cache-Control: public, max-age=31536000, immutable`, and the tunnel's routes can be chart-managed (`cloudflared.local`) instead of set in the dashboard. Steps and the hit-rate drill: `docs/cloudflare.md`.
