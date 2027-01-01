# Optimizer

Code: `optimizer/`. Decisions: ADR-0009, and the pod below. Tests: `tests/unit/optimizer*.test.ts`.

| Step | What it does |
|------|--------------|
| `validateUpload` | Full check of the original (`worker/validate/`, TRI-10) |
| `optimizeGlb` | dedup, prune, textures to WebP at most 2048 px, meshopt |
| `toSpz` | PLY or .splat to SPZ; an .spz passes through |
| `renderPoster` | 720x1280 webp; glb via headless Chromium, splat gets a plain card |
| `processJob` | The pod's whole job: fetch the original, validate, optimize, delivered-cap check, poster, upload both outputs (`optimizer/process.ts`) |
| `compileScene` | Scene to one glb: merge by material, keep moving parts, budgets (TRI-68, `docs/scenes.md`) |
| `compileAssetDoc` | Asset source document (primitives) to one glb: vertex colours, one mesh per moving group, one merged mesh for the rest (TRI-102, `docs/assets.md`) |
| `runJob` | In the server: presigns URLs, asks the pod, then fills the media row and sets the post `published` (`optimizer/job.ts`) |

A failure stores `error_code` on the media row, leaves the post a draft and writes nothing public. Codes: the validator's, plus `original_missing`, `publish_failed`, `optimize_failed`, `not_uploaded`.

Measured (3 cores, niced, Chromium software GL): 57 MB glb, 179k triangles, one 4096 px texture to 2.55 MB with poster in 4.0 s.

## The isolated pod (TRI-50, 2026-12-31)
Untrusted files are parsed in a separate Deployment (`deploy/helm/trigram/templates/optimizer.yaml`, image target `optimizer`), not in the app.
- **Channel.** The app calls `POST /jobs` on the pod's cluster Service (port 8081) with the filename, the post kind and three presigned Garage URLs (GET the original, PUT the model, PUT the poster; `server/optimizerClient.ts`). The pod answers with `{ ok, format, bytes, triangles, splats }` or `{ ok: false, code }`; the app does all database writes. So the pod needs no Postgres address, no DB secret and no bucket keys, only one object per URL for an hour.
- **Queue.** `MAX_JOBS` (default 1) jobs run at once. A request beyond that gets `429` with `Retry-After`; the client waits and retries (up to 120 times). A job past `JOB_TIMEOUT_MS` (default 120 s) is answered `timeout` and the pod exits, because CPU-bound work cannot be cancelled in-process; Kubernetes restarts it.
- **Inside the process.** Every URL in a job must start with `ALLOWED_ORIGIN` (the object store's address) or the job fails `url_not_allowed` before any request. Fetches use `redirect: "error"` and the original is read with a 100 MB cap, whatever its headers say.
- **Pod hardening.** Own ServiceAccount with `automountServiceAccountToken: false`, no service-link env, non-root, read-only root filesystem (`/tmp` is a 1 Gi emptyDir), all capabilities dropped, seccomp `RuntimeDefault`, CPU, memory and ephemeral-storage limits. Chromium runs with `--no-sandbox` (`CHROMIUM_NO_SANDBOX`) because seccomp blocks its own sandbox; the pod is the sandbox.
- **NetworkPolicy.** Ingress to the pod: the app only. Egress: kube-dns and Garage's S3 port (3900, not the admin port). With an external S3 (`garage.enabled=false`, e.g. R2 on the homelab with `s3.egress.mode: internet`) it is port 443 to public addresses only (private, CGNAT, link-local and loopback ranges excepted).
- **Chromium stays offline (defence in depth).** Only the Node process fetches and uploads (presigned URLs, `processJob` and friends); Chromium just renders a glb served from a throwaway `127.0.0.1` server (`optimizer/poster.ts`). So `renderPoster` routes every request of its browser context through `isLocalRequest` and aborts anything but that server, `data:` and `blob:`, so a hostile glb cannot make the renderer call out. This is not a network boundary: a NetworkPolicy applies per pod, and the Node process and Chromium share one network namespace, so the pod's egress to R2 is also available to a compromised Chromium (it runs `--no-sandbox`). A real boundary needs the renderer in its own pod with no egress (it receives the optimized glb over the cluster network and returns a webp; cost: a second image and Deployment, a Service and policy, one extra hop and the glb crossing the network, about 200 to 500 MB more memory when both run). Not done; a decision for Jian.
- **Tests.** `tests/unit/optimizerHostile.test.ts` runs hostile files (external URIs at 127.0.0.1, the metadata address and `file:///etc/passwd`, texture and triangle and splat bombs) through `processJob` with an injected fetch and asserts a failure code, no socket opened, only the presigned URL requested and a small memory and time budget. Hostile inputs are small files that declare huge sizes. `scripts/check-chart.sh` asserts the pod has no secrets and the policy allows DNS and Garage only.
- **Only a live cluster proves** that the CNI enforces the policy (k3s enforces NetworkPolicy with its built-in controller), and that Chromium starts under the seccomp profile. Drill: see the PR for TRI-50.
- **Not wired yet.** Nothing in `server/main.ts` calls `runJob` (upload completion does not trigger the optimizer yet); the client, the pod and the chart are ready for it. Look the pod up at `http://<release>-trigram-optimizer:8081`.
