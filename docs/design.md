# Design system (TRI-30)

Look and feel: close to Instagram (clean chrome, hairline borders, one accent, full-bleed media), with our own mark and assets.

- **Two layers.** Chrome (nav, profile, settings, buttons) follows the system light or dark theme. The stage (the full-screen 3D feed and its controls) is dark in both themes, so models always sit on the same backdrop.
- **Tokens** live in `src/styles/tokens.css`. Other CSS uses `var(--role)` only; a unit test fails on any hex or `rgb()` elsewhere and on any text pair under WCAG AA (4.5:1) in either theme. Force a theme with `data-theme="light|dark"` on `<html>`.
- **Components** in `src/styles/base.css`: `.btn` (`secondary`, `ghost`, `pill`), `.avatar` (`.ring` = unseen posts), `.skeleton`, `.icon`. Icons and the logo mark are in `src/ui/icons.ts` (our own drawings).
- **Prism gradient** appears only on the logo and the avatar ring. Do not use it elsewhere.
- **Type:** the system font stack; scale `--text-xs` to `--text-xl`; weights 400, 600, 700. Sentence case.
- **Motion** uses `--dur` and `--ease` and is switched off by `prefers-reduced-motion`.
- Explanations live behind an (i) control, not on the surface; the surface shows names, numbers and states.

## Explore (TRI-32)
Search box, All/Assets/Worlds chips, poster grid (2 columns on phones, 3 from 600 px). Search is client-side over the loaded posts (`src/explore/search.ts`: title, author, kind, licence; every word must match; title start ranks first). No trending score exists yet, so the grid is in feed order. Tapping a tile closes Explore and scrolls the feed to that post on its tab. When the API serves posts (TRI-37), only the item source changes.
