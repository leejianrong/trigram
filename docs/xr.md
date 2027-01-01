# WebXR spike (TRI-105, step 42a of TRI-42)

Status: **UNVERIFIED on any device.** Unit tests and a faked `navigator.xr` in e2e only. Nothing here has run in a headset.

## What it does
- Behind `?xr=1` (temporary, removed in 42c). Without the flag nothing loads and nothing shows.
- In an entered **mesh** world (glb), if `navigator.xr.isSessionSupported('immersive-vr')` resolves true (1.5 s cap, false on any error), an **Enter VR** button (`data-testid="enter-vr"`) appears next to Exit. Phones and browsers without immersive-vr see none. Splat worlds never show it in this spike (Spark stereo is 42c).
- The tap starts the session on the one shared renderer (ADR-0006): `local-floor` (optional `bounded-floor`), `setFoveation(1)`, `setFramebufferScaleFactor(1)` (starting values, untuned). The camera rides in a rig at the world origin, floor at y=0. `xr.ts` is a lazy chunk (about 0.9 KB gz), loaded only when `?xr=1` and a world is entered.
- While presenting, the session's `setAnimationLoop` draws the scene (animations tick; emitters, sound and fly controls are off). On `end` (Exit VR in the headset, browser ends it, error) the feed's own loop, pixel ratio and size come back. Denied or failed requests show a toast and the feed keeps working.
- Input is ray plus select (ADR-0010 #7): not wired yet. No locomotion (42b).

## Known limits
- World scale: the spawn is the glb's origin in metres as authored; a world built at another scale will look too big or small, and the origin may be inside geometry.
- `camera.near/far` are the framed-radius values from the feed.

## How to test
1. `npm run dev -- --host` is HTTP only; WebXR needs HTTPS. Use the deployed Worker (`npm run deploy`) or an HTTPS tunnel.
2. Quest Browser: open `https://<host>/?xr=1`, open a world post, tap Enter, then Enter VR.
3. Remote debugging: Quest in developer mode, USB, `chrome://inspect` on the desktop.
4. Vision Pro Safari: Settings, Safari, Advanced, enable WebXR; debug with Web Inspector from a Mac. Immersive-vr support there is unverified.

## Unverified
Session start on Quest and Vision Pro, frame pacing, foveation/scale values, controller-less (hands) use, Spark stereo (42c), world-scale spawn.
