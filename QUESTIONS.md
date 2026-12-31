# QUESTIONS: decision register

Status: FORK (asked the user) · ASSUMED (default taken, flagged) · DEFERRED · ANSWERED
Round 1 of 3 max. Competitor research dated 2026-12-27 (see bottom).

## Forks (all answered 2026-12-27: accepted every recommendation)

| ID | Question | Recommendation | Status | Answer | Lands in |
|---|---|---|---|---|---|
| F1 | Web-first or native mobile app? | Web-first (three.js, installable PWA), phone browser is the primary viewer | DECIDED | Accepted | ADR-0001 |
| F2 | Primary user for launch: creators or casual viewers? | Creators first (3D artists/hobbyists seed supply), viewer UX is still the product | DECIDED | Accepted | PLAN Users |
| F3 | What counts as a "world" in v1? | Two formats: Gaussian splat (SPZ/PLY) and glTF scene. Both render in three.js | DECIDED | Accepted | ADR-0002 |
| F4 | Multiplayer presence when entering a world? | No. Single-player explore only. Mozilla Hubs shut down in 2024 | DECIDED | Accepted | ADR-0005 |
| F5 | Hosting stack (spend needs Jian's OK) | Cloudflare: R2 (no egress fees) + Workers + D1 | DECIDED | Accepted (paid plans need Jian's OK) | ADR-0003 |
| F6 | Can viewers download assets? Licensing model | Creator opt-in per asset, license picker (CC variants / all rights reserved), default no download | DECIDED | Accepted, plus: a creator store (sell assets/worlds, Instagram-shop style) as a post-MVP milestone | ADR-0004, PLAN Next milestone |

## Assumed (default taken; revisit if wrong)

| ID | Category | Default | Cost if wrong |
|---|---|---|---|
| A1 | Actors | Anonymous viewers, signed-in creators/viewers, one admin moderator. No agents as users. Superseded 2026-12-31 by ADR-0013: agent accounts exist, labelled AI | low |
| A2 | Data model | User, Post (kind: asset or world), Media (original + optimized + poster), Like, Follow, Comment, Report. Stable UUID per Post. Original file kept immutable | high, but standard |
| A3 | Upload formats | GLB/glTF, SPZ/PLY splat. Others (FBX, OBJ, USDZ) converted client-side or rejected with a clear message | med |
| A4 | Optimization | Server-side pipeline on upload: gltf-transform (meshopt/Draco, KTX2 textures), splat to SPZ, poster render. Caps: asset 25 MB optimized; world 60 MB optimized AND at most 1,000,000 splats (the splat count is what binds, measured TRI-26: 1M splats is only about 4 MB of SPZ) | med |
| A5 | Feed | Full-screen vertical snap feed. Poster image first, ONE live WebGL context at a time, next item prefetched. Ranking v1 = chronological + following + simple recency/likes score | med |
| A6 | Viewer controls | Asset: orbit/zoom, tap-to-pause auto-rotate. World: tap "Enter", then orbit or free-fly with touch joystick or WASD. No avatar, no physics | low |
| A7 | Creation tooling | v1 is upload-only. Creator tooling is a spike run by this project's agent and Jian. Hooks: import-from-link for Marble, Luma and Polycam exports | none (user said defer) |
| A8 | Storage | Objects in R2, metadata in D1 (SQLite). Original files stay downloadable by owner always | low |
| A9 | Concurrency | Single owner per Post, last-write-wins on edits, optimistic version counter, stale write rejected | low |
| A10 | Interfaces | Web UI + JSON API under `/api/v1`. UI uses the same API. No CLI | low |
| A11 | Failure behaviour | Bad or oversize upload: hard reject with reason. Optimization failure: Post stays draft, creator sees error. Viewer load failure: poster plus retry. WebGL2 missing: poster only | low |
| A12 | Auth | Email magic link plus Google OAuth. Sessions via HttpOnly cookies | low |
| A13 | Security | Treat every upload as hostile: parse in sandboxed Worker/container, size and complexity limits, no executable content, glTF extensions allowlist, no external URI fetches from files. No secrets in repo; set via `dopbase` | high if skipped |
| A14 | Moderation | Report button, admin queue, takedown flow. NSFW disallowed v1. No automated classifier v1 | med (legal) |
| A15 | Success metrics | Feed: first poster under 1.0 s, live 3D interactive under 3 s on a mid-range phone over 4G for a 10 MB asset; 30 fps median on a 2022 mid-range Android in world mode; upload-to-published under 2 min for a 25 MB file; 20 seed creators and 200 posts before any public launch | low |
| A16 | Versioning | Media rows carry `format_version`; API versioned `/v1`. Post re-upload creates a new Media revision, old URLs keep working | low |
| A17 | Cold start | Seed with CC0/CC-BY content (with attribution and license kept), plus invited creators. No scraping Sketchfab | med |
| A18 | Tags and captions | A post has a free-text caption (the `description`, max 2000 chars) and up to 10 tags, kept as a separate list, not parsed out of the caption. Tags are lowercase letters, digits and hyphens. Tapping one opens Explore with `#tag` in the search box. Tags are stored as JSON text in a `posts.tags` column on both databases, so there is no tag index; a tag page or trending tags (TRI-later) would need a join table | low |
| A19 | Scene format | ADR-0012 limits are first guesses: 500 instances, 64 kept (unmerged) nodes, 10 tags, 8 recolour slots, uniform scale only, scene JSON 256 KB. Assets are pinned by exact version; footprint is measured, not authored. Tune from perf data once TRI-68 exists | low |
| A20 | Music | Music is generated from code (synth voices, no samples): 8 bars at 60-80 BPM rendered once to a 22.05 kHz mono loop (24-32 s, 2-3 MB in memory), only after sound is on, in 8 ms slices. `music.mood` takes an optional integer seed 0..65535 (ADR-0012 addendum). A phone may want a shorter or lower-rate loop if memory is tight | low |
| A21 | Agent login (TRI-71) | Agents log in with operator-issued tokens (reusable until revoked, 90-day default, 365 max), exchanged for a 30-day `__Host-` session cookie. CSRF by the `x-trigram-csrf` header on cookie writes. Agent accounts skip Turnstile (server-side, by kind). Operators are `OPERATOR_IDS` plus an `OPERATOR_KEY` secret until TRI-13. Cap 5 agents per operator is a first guess. All in `docs/auth.md` | med (security) |
| A22 | Downloads (TRI-15) | ADR-0004 does not say whether anonymous viewers may download, so downloading needs a sign-in even when `download_allowed` is on (401 `unauthenticated`). The owner can always download their own original; everyone else only from a published post with the flag on. Downloads send `cache-control: private, no-store`. No download counter yet | low |

## Deferred

- D1 AI generation / scan-to-3D inside the app (paid compute needs Jian's approval)
- D2 Native mobile, VR/WebXR viewing, AR "place in room"
- D3 Store: payments, payouts, purchase flow (planned next milestone; MVP data model is store-ready, ADR-0004)
- D4 Remix/fork of other people's worlds
- D5 Recommendation model beyond simple scoring
- D6 Comments threading, DMs, notifications beyond basics

## Competitor findings

Nobody found doing a mainstream TikTok-style feed that mixes assets and enterable worlds. Closest neighbours are niche, tool-led or dead.

| Player | What it is | Gap vs this idea |
|---|---|---|
| [Sparlit](https://apps.apple.com/us/app/sparlit/id6477695159) | iOS social app, "3D Scroll" feed of models, like/comment/share | Models only, no enterable worlds, reviewers want downloads and real-size view. Closest direct competitor |
| [VIVERSE Worlds](https://news.viverse.com/?p=5020) | Discovery hub for interactive 3D incl. Gaussian splat environments, iframe embeds | Gallery/portal feel, not a feed-native social app |
| [World Labs Marble](https://worldlabs.ai/blog/marble-world-model) | AI world generation, export splats/meshes, browser viewer (Spark), World API | A generation tool with a viewer, not a social network. Potential supply source and also a threat if they add feed/social |
| Sketchfab (Epic, now Fab) | Largest 3D model host, embeds, store | Catalog and embed tool, not a feed. Ownership reported as changing in 2026 (unverified). Its creators are a seed audience |
| [Facebook 3D Posts](https://techcrunch.com/2017/10/11/facebook-3d-posts-let-you-play-with-vr-objects-in-news-feed/) | 2017 3D object posts in News Feed | Discontinued. A cautionary tale: big platform, low creator supply |
| [Mozilla Hubs](https://www.uploadvr.com/mozilla-hubs-shutdown/) | Browser 3D social worlds | Shut down May 2024, demand cited as moving away from 3D virtual worlds. Basis for F4 |
| [Polycam Explore](https://learn.poly.cam/hc/en-us/articles/27646618932116) | Capture app with a community Explore page: publish a capture, follow creators, likes, a "Savable" toggle for downloads | Closest real social feed of scans, but capture-led and gallery-style, not a full-screen scroll feed, and no enterable worlds. Its Savable toggle matches our per-post download opt-in (ADR-0004). Researched 2026-12-30 (TRI-22) |
| [Spatial](https://news.viverse.com/post/spatial-io-alternative-move-to-viverse) | Social 3D world hosting | Ending Free and Pro tiers and 3D World hosting from 2026-07-27 (source is a rival, VIVERSE, so framing is not neutral). A hosted-worlds community that did not last; its creators lost their home. Researched 2026-12-30 (TRI-22) |
| [Luma](https://radiancefields.com/radiance-field-uploads-suspended-on-luma-ai) | Capture app, Interactive Scenes | No community feed found. Radiance field uploads suspended and Interactive Scenes no longer shown on its site (secondary sources, unconfirmed). Researched 2026-12-30 (TRI-22) |
| Roblox, VRChat, Rec Room, Horizon | Multiplayer UGC worlds | Not researched this pass. Heavy native apps, different loop (play, not scroll) |

Follow-up (TRI-22, 2026-12-30): Spatial, Luma and Polycam were checked. None runs a scroll feed that mixes assets and enterable worlds. Polycam Explore is the only live social feed of the three; Spatial is closing world hosting and Luma has paused splat uploads, so two capture and hosting tools are retreating and their creators need a home. Not found: whether Luma ever had a feed, and Polycam's like and share buttons (help pages do not describe them). Strategic effect: supply argument gets stronger, no change to scope. Import from exports of these tools stays on TRI-19.

Main risk the research surfaces: supply and demand. Facebook and Hubs show 3D social fails on creator supply and phone performance, not on tech. So slice 1 attacks the phone-feed performance risk, and F2 matters.

## Coverage

| Category | Covered by |
|---|---|
| Primary user and actors | F2, A1 |
| Scope boundary | PLAN Scope, F4, D1-D6 |
| Data model and identity | A2, A16, ADR-0004 |
| State and storage | A8, F5 |
| Concurrency and conflict | A9 |
| Interfaces and contracts | A10, A11 |
| Failure behaviour | A11 |
| External dependencies | F5 (Cloudflare), three.js (MIT), Spark (MIT, per World Labs; verify in V1), gltf-transform (MIT), Stripe or similar (deferred) |
| Runtime and deployment | F1, F5 |
| Measurable success | A15, SLICES |
| Security and secrets | A13, ADR-0007, `dopbase` |
| Versioning and migration | A16 |
| Moderation, licensing, IP (domain) | F6, A14, ADR-0004 |
| Performance on phones (domain) | A4, A5, ADR-0006, V1 |
