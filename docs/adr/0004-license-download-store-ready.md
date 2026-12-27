# ADR-0004: Per-asset license, opt-in download, and a store-ready data model

- Status: Accepted
- Date: 2026-12-27
- Deciders: Jian (F6, plus the store request)

## Context
Viewers will want downloads, and creators will want control. Sketchfab-style sites suffer from ripped content. Jian also wants a creator store (sell assets and worlds) after the MVP.

## Decision
Every Post has a license (CC0, CC-BY, CC-BY-NC, CC-BY-SA, or all rights reserved) and a `download_allowed` flag, default false. All file access beyond the viewer goes through one function, `canDownload(user, post)`. Post also has nullable `price_cents` and `currency`, unused in MVP. The immutable original file is kept per Media revision. Report and takedown flow ships in MVP.

## Alternatives considered
| Option | Why not |
|--------|---------|
| No downloads ever | Fails the main Sparlit complaint, and blocks the store later |
| Downloads on by default | Invites ripped content and surprises creators |
| Build the store now | Payments, tax and disputes would stall the MVP, and creator supply is unproven |

## Consequences
The store becomes an extension of `canDownload` (paid and purchased) rather than a rewrite. Viewer streaming still exposes the optimized file to anyone, so "no download" is a courtesy control, not DRM. Say so in the UI. Payments, fees and terms need Jian's approval at the store milestone.
