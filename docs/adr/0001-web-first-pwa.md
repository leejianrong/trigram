# ADR-0001: Build web-first as an installable PWA, not a native app

- Status: Accepted
- Date: 2026-12-27
- Deciders: Jian (F1)

## Context
The product is a scroll feed of 3D, mostly viewed on phones. Native gives the best GPU access, but it needs two codebases and passes through app-store review for user-generated content. Links must open instantly when shared, since sharing is the growth loop.

## Decision
Ship one TypeScript web app using three.js (WebGL2) and Spark for Gaussian splats. Make it a PWA. The mobile browser is the primary viewer and desktop is supported.

## Alternatives considered
| Option | Why not |
|--------|---------|
| Native iOS/Android | Two codebases, store review, no instant share links |
| Cross-platform (Flutter, React Native) | 3D support is weaker than three.js and still goes through stores |

## Consequences
Instant shareable URLs and one codebase. GPU limits and iOS Safari memory ceilings are real, so budgets (ADR-0006) are enforced. WebGPU is opportunistic, not required. A native wrapper stays possible later.
