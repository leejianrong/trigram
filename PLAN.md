# Trigram: Plan

Status: agreed (round 1) · Milestone: MVP. A creator store is the next milestone.

## Problem

Photos and video have feeds that make browsing effortless. 3D has no equivalent. Models live on catalog sites (Sketchfab) built for search and embeds. Worlds live in generators and engines. A 3D artist or scan hobbyist has nowhere to post something and have strangers flick through it on a phone. A viewer has nowhere to browse 3D and step inside it.

Earlier attempts show the trap. Facebook 3D Posts and Mozilla Hubs both died, with thin creator supply and heavy rendering as the likely causes. The closest live product, Sparlit, shows models only and is iOS only. See `QUESTIONS.md` for the competitor table.

## Solution

Open the site on a phone and you get a full-screen vertical feed, like TikTok. Each item is either an asset or a world. An asset slowly auto-rotates and you drag to see it from any angle. A world shows a poster and an **Enter** button. Tapping it drops you inside, where you fly around with a touch joystick (or WASD on desktop). Swipe up for the next item. Creators upload a file from their own tools, pick a license, and publish. Viewers like, comment and follow.

## Users and actors

1. **Creators**: 3D artists, scan and splat hobbyists, AI-world generators. First to onboard because without supply nothing else works (F2).
2. **Viewers**: casual, anonymous or signed in, mostly on phones.
3. **Moderator**: one admin working a report queue.

If creator and viewer needs conflict (for example a heavy asset against a smooth feed), the viewer's frame rate wins, and the optimizer enforces size caps.

## Scope

**In MVP**
- Web app, mobile-browser first, installable PWA (ADR-0001)
- Feed of assets (GLB) and worlds (Gaussian splat or glTF scene) (ADR-0002, ADR-0006)
- Enter a world and explore single-player (ADR-0005)
- Upload, automatic optimization, poster generation, draft then publish
- Accounts, profiles, follow, like, comment
- Per-asset license, creator opt-in download (ADR-0004)
- Report button, admin queue, takedown
- Import-from-link for Marble, Luma and Polycam exports

**Out**
- Creator tooling and in-app creation or AI generation. Jian and this project's agent run a spike. Paid compute needs Jian's approval.
- Multiplayer, avatars, voice (Hubs died; ADR-0005)
- Native apps, WebXR/VR, AR place-in-room
- **Store, payments and payouts: next milestone, see below.** The data model is ready for it now (ADR-0004).
- Remix or fork of worlds, DMs, notification systems, ML recommendations
- NSFW content

## Requirements

| ID | Requirement | Status |
|----|-------------|--------|
| R0 | On a mid-range phone, scroll a feed of 3D assets and worlds, inspect assets from any angle, and enter a world | Core goal |
| R1 | Feed stays smooth: first poster under 1.0 s, 3D interactive under 3 s for a 10 MB asset on 4G, 30 fps median in a world on a 2022 mid-range Android | Must-have |
| R2 | Creators upload GLB, SPZ/PLY or glTF scenes and get an optimized, published post in under 2 minutes for 25 MB | Must-have |
| R3 | Accounts, profiles, follow, like, comment | Must-have |
| R4 | Per-asset license and opt-in download | Must-have |
| R5 | Report, admin queue, takedown | Must-have |
| R6 | Hostile uploads cannot harm the service or viewers | Must-have |
| R7 | Import from Marble/Luma/Polycam links | Nice-to-have |
| R8 | Store: creators sell assets and worlds | Next milestone |

## Shape

| Part | Mechanism | ADR |
|------|-----------|-----|
| S1 | Single PWA (TypeScript, three.js, Spark for splats). Feed renders posters from CDN, with exactly one live WebGL context that swaps as you scroll, and the next item prefetched | 0001, 0006 |
| S2 | World viewer: splat or glTF scene in the same three.js scene, free-fly camera, touch joystick, no physics | 0002, 0005 |
| S3 | Upload path: signed direct-to-R2 upload, then a queue job runs the optimizer (gltf-transform with meshopt and KTX2, splat to SPZ, poster render), then status moves draft to published | 0003 |
| S4 | Upload sandbox: parse in an isolated worker, size and triangle caps, extension allowlist, no external URI fetch, reject with a reason | 0007 |
| S5 | API: Workers, JSON under `/api/v1`, D1 database. UI uses only this API | 0003 |
| S6 | Post carries license, download flag and nullable price from day one. Download and (later) purchase go through one access check | 0004 |
| S7 | Moderation: Report rows, admin queue, takedown sets status removed and revokes the public URLs | 0004 |

## Affordances

**UI**

| Affordance | Place | Wires to |
|------------|-------|----------|
| Snap-scroll feed with poster, live 3D, like, follow | Home | S1, S5 |
| Enter button, joystick, exit | Post (world) | S2 |
| Upload form with progress and optimizer result | Create | S3 |
| License picker and download toggle | Create / Edit | S6 |
| Profile grid | Profile | S5 |
| Report button | Post | S7 |
| Queue and takedown | Admin | S7 |

**Non-UI**

| Affordance | Kind | Wires to |
|------------|------|----------|
| Optimizer job | queue consumer | S3 |
| Upload validator | worker | S4 |
| Signed-URL issuer | API handler | S3 |
| Access check (`canDownload(user, post)`) | function | S6 |

## Implementation decisions

- **Data model.** User, Post, Media, Like, Follow, Comment, Report. Post has a UUID, owner, kind (`asset` or `world`), title, description, license, `download_allowed`, nullable `price_cents` and `currency` (unused in MVP), status (`draft`, `published`, `removed`) and a current Media pointer. Media holds the immutable original, the optimized file, the poster, `format_version` and sizes. Editing a file creates a new Media revision, and old public URLs keep working. Edits to metadata use an optimistic version counter, and a stale write is rejected.
- **Contracts.** JSON errors with stable codes. Upload rejection reasons are specific, such as `too_many_triangles` and `unsupported_extension`.
- **Rendering budget.** Optimized caps: assets 25 MB, worlds 60 MB and at most 1,000,000 splats (500k recommended; TRI-26 phone numbers in `docs/perf-v1.md`). Over-cap splats are decimated by importance, not rejected. Textures KTX2, meshes meshopt, splats SPZ.
- **Secrets.** None in the repo. Cloudflare tokens and OAuth secrets are set by Jian through `dopbase`.
- **Auth.** Email magic link plus Google OAuth, HttpOnly cookie sessions.

## Next milestone: store (not in MVP slices)

Creators sell assets and worlds, as with an Instagram shop. Prerequisites already in the MVP: price fields, the single access check, license field, an immutable original per Media. What the store adds: Stripe Connect (or similar) for payouts, a Purchase entity and signed download links, creator tax/KYC via the payment provider, license terms shown at checkout, refund and dispute handling, and a "shop" tab on profiles with product tags on feed items. Payments, fees and legal terms need Jian's explicit go-ahead before work starts. Plan it as its own run of this skill once the MVP has real creators.

## Testing approach

Test at three seams: the browser viewer (Playwright on a real mobile profile, with a frame-time HUD for budgets), the API plus optimizer (fixture files in, published Post out), and the upload validator (hostile fixtures in, rejection out). Unit tests cover pure logic only, such as limits and the access check. Performance budgets are tests, not impressions. Per-slice plans are in `SLICES.md`.

## Assumed defaults

See `QUESTIONS.md` A1 to A17. The ones whose failure hurts most:

| ID | Assumed | Cost if wrong |
|----|---------|---------------|
| A4 | Caps of 25 MB and 60 MB are playable on mid-range phones | V1 tests this directly. Tighten caps or add LOD |
| A5 | One live WebGL context at a time is enough for a smooth feed | V1 tests this. Fallback is video-style turntable previews |
| A14 | Manual moderation only and no NSFW | Legal and reputation risk if public launch outpaces the admin |
| A17 | Seeding from CC0/CC-BY and invited creators is enough | Cold-start failure. Early signal at V6 |

## Open risks

- Phone performance of splats in a scrolling feed (revealed in V1).
- Creator supply, the reason Facebook 3D Posts and Hubs faded (revealed after V6, not before).
- Ripped or copyrighted assets (V5 report flow, V4 license picker).
- Spatial, Luma and Polycam community feeds were not researched. A fast follower such as Marble adding social features could crowd the space.
