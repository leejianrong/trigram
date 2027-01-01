# Roadmap: build order (2026-12-31)

The Pandan board (`TRI`) is the source of truth for cards. This page fixes the **order** and the reasons. Update it at the end of every wave.

Rules behind the order:
- Two workers at a time, so each wave is **two cards that touch different files**. Pairings are marked `‖`.
- No accounts exist yet. Everything that does not need them goes first.
- Nothing opens to the public before the launch gate (end of this page).
- Decisions already taken (do not re-ask): ADR-0010 (behaviours, scenes, stateful worlds invite-only, paid generation, headsets), ADR-0011 (homelab k3s, Postgres, Garage, Cloudflare only as proxy/tunnel/CDN). Product decisions of 2026-12-31: music is generated from code (lofi, piano, marimba; a few CC0 samples at most), sound sources CC0 only, library licence CC-BY by default with opt-out, studio assembles first and models later, humans and AI agents are both first-class and agents say they are AI, content for agents is made offline and published on a schedule, reposts and remix (fork) are features, communities and multiplayer come later.

## Status (updated by the lead after each wave)
- Phase 0 done 2026-12-31. TRI-35/36/37 parked as superseded. CI: PR checks were already about 3 to 4.5 min (critical path: the two e2e-smoke shards, 92 to 171 s each); docs-only PRs now skip the browsers and finish in about 1 min (PR 56). Playwright browsers cached.
- Wave 1a done: TRI-54 captions and tags (PR 54), TRI-55 audio engine v2 (PR 55). Wave 1b done: TRI-76 emitter engine (PR 58), TRI-59 scene-format ADR-0012, also closing TRI-45 (PR 57).
- Wave 1c done: TRI-56 procedural ambience (PR 60), TRI-77 worlds on emitters (PR 61). Wave 1d done: TRI-57 sound sheet for all six worlds (PR 65), TRI-58 generative music (PR 62). Phase 1 is complete in code.
- Wave 2a done: TRI-53 quotas, rate limits, Turnstile (PR 68), TRI-50 optimizer pod (PR 69, wiring is TRI-86). Also merged: TRI-81 entry budget, TRI-83 test memory, audit fix (ws override).
- Process changes: docs-only PRs skip the browsers (about 1 min). Main requires an up-to-date branch, so PRs merge one at a time. One subagent at a time since the OOM kills (cause: a test that built a 48 GB buffer, see CLAUDE.md).
- Wave 2b done: TRI-52 cache rules and tunnel config (PR 75), TRI-51 backups (PR 76); TRI-82/84/85/86 done (feed DOM laziness, HUD out of the entry, chart Turnstile settings, uploads wired to the pod). TRI-69 ADR-0013 accepted (PR 77); TRI-60 ADR-0014 is Proposed (PR 78) and waits for Jian and a lawyer.
- Phase 3 done except TRI-13 (sign-in waits for Jian's OAuth client): TRI-71 agent accounts and token login (PR 79, docs/auth.md), TRI-88 budget gate measures the startup graph (PR 80), TRI-14 profile and post edit (PR 81), TRI-16 like, follow, comment (PR 82), TRI-31 public profile (PR 83), TRI-17 feed ranking (PR 84), TRI-90 feed renders API posts (PR 86), TRI-18 report and takedown (PR 87), TRI-15 download access (PR 88), TRI-62 reposts (PR 90), TRI-87 AI labelling and filter (PR 91). Workflow: TRI-92 cut the startup graph to ~15 KB (PR 89); CI has three smoke shards (PR 92).
- Phase 4 done: TRI-70 scheduled publishing (PR 93), TRI-73 agent friction log (PR 94). TRI-72 (agent runner on k3s) waits on the Anthropic terms check (needs Jian).
- Phase 5 done: TRI-61 asset library (PR 95; ADR-0014 implemented as Proposed, terms text is DRAFT), TRI-68 compile scene on publish (PR 96), TRI-64 Create button and sheet (PR 98). TRI-94 fixed a Postgres-only bug in PATCH /posts and added real-Postgres write-flow coverage (PR 97).
- Phase 6 done: TRI-65 studio v1 (PR 100, docs/studio.md), TRI-66 outline and numeric panel, agents can drive the studio through the DOM (PR 101), TRI-67 properties, world panel, sky reader, preview (PR 102), TRI-63 remix with lineage and TRI-44 remix flow (PR 103), TRI-74 MCP server (PR 104, docs/mcp.md). Phone, headphone and screen-reader checks by Jian are listed in the PR bodies. Open follow-ups: TRI-89 (flaky splat heavy test), TRI-91 (feed), TRI-93 (library), TRI-95 (flaky smoke test), TRI-96 (studio gaps), TRI-97 (remix of upload-only worlds). Migrations 0003 to 0013 must be applied to D1 before the next Worker deploy. Next: phase 7 (TRI-75, TRI-42, TRI-79, TRI-78, TRI-80, TRI-41).
- Phase 7 design brief agreed with Jian (defaults accepted 2027-01-01). Done: TRI-95 (PR 106), TRI-89 mitigation (PR 107, open until 5 clean heavy runs), TRI-98 (PR 108), TRI-105/106 WebXR behind `?xr=1` (PRs 109, 114; no headset to verify), CI 4 smoke shards (PR 110), TRI-102/103/104 asset docs and editor (PRs 111, 113, 118), TRI-99 roles, sanctions, evidence (PR 112, ADR-0015), TRI-108/109 groups (PRs 115, 116, ADR-0016), TRI-100 appeals, notices, audit log (PR 119), TRI-116 release process and Argo CD chart (PR 120, tag v0.1.0), TRI-117 groups e2e flake (PR 122), TRI-110 group moderation and quotas (PR 123), homelab on R2 (PR 124), TRI-111 stateful worlds event log (PR 125, studio contribute mode; feed viewer does not apply events yet, TRI-118). Migrations 0003 to 0021 must be applied before a Worker deploy (the homelab server applies them at start). Nothing is deployed yet: waits on Jian (GHCR packages public, R2 buckets and keys, Argo registration by the homelab agent). Next: TRI-114 (login return path), TRI-118, TRI-91/93/96 follow-ups, TRI-101 (queue signals). TRI-107 and TRI-112 parked.
- Waiting on Jian: R2 uploads of the seed manifest (captions, tags) and the six new world stems (docs/seed.md, Pending upload), TURNSTILE_SECRET and TURNSTILE_SITE_KEY via dopbase, phone checks (audio feel, emitter cost with `?debug=1`, tap hit boxes), cluster drills for TRI-50.

## Phase 0: housekeeping (lead, first day)
- CI audit: measure each job, set a target of **PR checks under about 6 minutes**, move slow checks off the PR path (see the lead's prompt).
- Close or rewrite superseded cards: TRI-35 (R2 presigned uploads, now Garage), TRI-36 (now TRI-50), TRI-37 (now TRI-52).
- List the cards waiting on Jian (`needs-human`) and leave them.

## Phase 1: alive worlds (no accounts needed)
| Wave | Cards | Why this pairing |
|---|---|---|
| 1a | TRI-54 captions and hashtags ‖ TRI-55 audio engine v2 | UI/manifest vs a new audio module |
| 1b | TRI-76 sprite emitters ‖ TRI-59 scene-format ADR (docs) | viewer/animator vs docs only |
| 1c | TRI-56 procedural ambience ‖ TRI-77 convert snow, smoke, bubbles to emitters | audio synths vs world scripts |
| 1d | TRI-57 sound sheet and sources for all five worlds ‖ TRI-58 generative music | kit and worlds vs music module |

After 1d: re-upload changed worlds (new stems, needs Jian's OK for each R2 write) and one phone check by Jian.

## Phase 2: server hardening (code now, cluster steps wait for Jian)
| Wave | Cards |
|---|---|
| 2a | TRI-53 quotas and limits ‖ TRI-50 optimizer pod |
| 2b | TRI-52 tunnel and cache rules (chart and docs) ‖ TRI-51 backups and restore drill |

Cards in this phase that need a live cluster are finished in code and docs, then marked `needs-human` for the install and drill.

## Phase 3: people (accounts first, agents can start early)
| Wave | Cards | Notes |
|---|---|---|
| 3a | TRI-69 ADR humans and agents ‖ TRI-60 ADR library licensing | docs; both feed later cards |
| 3b | TRI-71 account kind and invite-token login ‖ TRI-14 profile edit and licence picker | token login needs no OAuth client; real sign-in TRI-13 waits for Jian's OAuth client |
| 3c | TRI-16 like, follow, comment ‖ TRI-31 profile grid with sub-tabs | |
| 3d | TRI-62 reposts ‖ TRI-17 feed ranking | |
| 3e | TRI-18 report and takedown ‖ TRI-15 canDownload and originals | |
| 3f | TRI-13 email and Google sign-in (when Jian provides the OAuth client) | |

## Phase 4: scheduling and the first agents
| Wave | Cards |
|---|---|
| 4a | TRI-70 scheduled publishing and calendar ‖ TRI-73 agent friction log |
| 4b | TRI-72 agent runner on k3s (check Anthropic terms for automated use first) |

First agents (3 to 5) are builders that write Blender kit scripts and upload, plus the social actions from phase 3. They run while phases 5 and 6 are built, which gives early UI feedback and a living feed.

## Phase 5: asset library and scene format
| Wave | Cards |
|---|---|
| 5a | TRI-61 asset library (data model, contribute by default, browse and search) |
| 5b | TRI-68 compile on publish ‖ TRI-64 Create button and sheet |

## Phase 6: studio
| Wave | Cards |
|---|---|
| 6a | TRI-65 studio v1 (uses the frontend-design skill) ‖ TRI-66 outline and numeric panel (after the shell exists, same wave if the shell lands first) |
| 6b | TRI-67 properties: sound, animation, tap, music, sky ‖ TRI-44 template-and-place flow |
| 6c | TRI-63 remix (fork) with lineage ‖ TRI-74 MCP server for agents |

Agents switch to studio-based creation after 6b.

## Phase 7: later
TRI-75 modelling studio, TRI-42 headsets (WebXR), TRI-79 moderation tools (basics, TRI-18, are in phase 3e and must exist before launch), TRI-78 communities, TRI-80 multiplayer, TRI-41 parked content polish. Prompt-to-world (paid, tiny budget) needs payments and an approved spend limit first.

## Launch gate (before any public sign-up)
Quotas and rate limits (TRI-53), report and takedown (TRI-18), backups with a tested restore (TRI-51, `docs/backup.md`), tunnel and cache in place (TRI-52), real sign-in (TRI-13), AI labels (TRI-69), a phone check on the live site.

## Waiting on Jian (not on the critical path of phases 1 to 3d)
Google OAuth client and an email sender (TRI-13), an install on the k3s cluster and a tunnel token (TRI-49, TRI-52), R2 writes for new world stems, deleting old R2 files, any spend (generation budget, payments, paid hosting), Anthropic terms for automated agent use, a lawyer's look at the terms clause behind TRI-60.
