# Releasing (TRI-116)

SemVer `0.x`, one tag per wave of merged work. The Worker deploy stays manual (`npm run deploy`, Jian's OK, D1 migrations applied first). The homelab is deployed by its Argo CD; this repo only publishes images and the values Argo reads.

## The flow
1. **Prepare (a normal PR).** Set the version in three places, which must agree: `package.json` (`npm version X.Y.Z --no-git-tag-version`), `version` and `appVersion` in `deploy/helm/trigram/Chart.yaml`. Move the `[Unreleased]` notes in `CHANGELOG.md` under a new `[X.Y.Z]` heading; `node scripts/changelog-draft.mjs vPREV HEAD` prints a draft (PR titles by card, new migrations, new environment variables). `make release-check` verifies the three versions.
2. **Tag.** Once that PR is merged and CI on main is green, tag the merge commit: `git tag vX.Y.Z <sha> && git push origin vX.Y.Z`. The tag is the trigger; nothing else starts a release.
3. **`release.yml` runs** (only on `v*.*.*` tags):
   - `verify`: tag is `vX.Y.Z`, matches `package.json` and Chart.yaml, the commit is on main, its CI jobs (`lint typecheck unit budgets integration chart image e2e`) succeeded (read through the checks API, the e2e shards are not re-run), and neither `ghcr.io/leejianrong/trigram:X.Y.Z` nor `...-optimizer:X.Y.Z` exists. A published tag is never overwritten; fix forward with a new version.
   - `images`: builds both images (`linux/amd64`, OCI labels, provenance attestation) and pushes `X.Y.Z` (no `v`, never `latest`).
   - `draft-release`: creates a **draft** GitHub Release with the generated notes. The lead reviews, edits and publishes it.
   - `bump-pr`: opens `release/vX.Y.Z` with one change, the two `# release-tag` lines in `deploy/helm/trigram/values-homelab.yaml`, and dispatches CI on that branch.
4. **Deploy.** Review the bump PR against the draft notes (new migrations, new secrets). Merging it is the deploy: Argo CD tracks `main`, path `deploy/helm/trigram`, values `values-homelab.yaml`, and syncs. Never point Argo at git tags.
5. **Rollback.** Revert the bump PR; Argo rolls the image tags back. The database is not rolled back, which is why the rule below exists.

## Required checks on the bump PR
A PR opened by `GITHUB_TOKEN` triggers no workflows, so its required checks would sit pending. The workflow therefore runs `gh workflow run ci.yml --ref release/vX.Y.Z` (`workflow_dispatch` is exempt from that rule); check runs attach to the commit, so they satisfy the PR's required checks. It needs `actions: write` and no extra secret. If the checks still do not show, push an empty commit to the branch by hand. Do not add a personal access token for this.

## Migrations must be backward compatible
Rolling updates (`maxUnavailable: 0`) run the old and new version side by side, and a rollback runs the old code on the new schema. The server applies `migrations/pg/*.sql` at start under an advisory lock and `/readyz` stays red until they finish, so a new pod takes traffic only when migrated. Keep each release's migrations expand/contract: add nullable columns, tables and indexes in release N; switch the code over; drop or tighten in release N+1 or later. Never rename or drop something the previous version reads. The draft notes list every new migration so the reviewer checks this.

## One-time setup (Jian)
- In GitHub, Packages, set `trigram` and `trigram-optimizer` (they appear after the first push) to **public**, so the cluster pulls without a pull secret. Package visibility is not settable from a workflow.
- Branch protection on `main` (PR and required checks) is assumed; the workflow never pushes to main.
- The homelab agent registers the Argo CD Application and the Secrets listed in `docs/deploy.md`.

## Files
`scripts/release-version.mjs` (version checks, tag bump of values-homelab), `scripts/changelog-draft.mjs` (release-notes draft), `scripts/chart-lint.mjs` (policy checks on the rendered chart, run by `scripts/check-chart.sh` in CI), `.github/workflows/release.yml`.
