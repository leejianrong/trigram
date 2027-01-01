# WebXR (TRI-105 spike 42a, TRI-106 controls 42b, of TRI-42)

Status: **UNVERIFIED on any device.** Unit tests with fake sessions and a faked `navigator.xr` in e2e only. Nothing here has run in a headset.

## What it does
- Behind `?xr=1` (temporary, removed in 42c). Without the flag nothing loads and nothing shows.
- In an entered **mesh** world (glb), if `navigator.xr.isSessionSupported('immersive-vr')` resolves true (1.5 s cap, false on any error), an **Enter VR** button (`data-testid="enter-vr"`) appears next to Exit. Phones and browsers without immersive-vr see none. Splat worlds never show it in this spike (Spark stereo is 42c).
- The tap starts the session on the one shared renderer (ADR-0006): `local-floor` (optional `bounded-floor`), `setFoveation(1)`, `setFramebufferScaleFactor(1)` (starting values, untuned). The camera rides in a rig at the world origin, floor at y=0. `xr.ts` is a lazy chunk (about 0.9 KB gz), loaded only when `?xr=1` and a world is entered.
- While presenting, the session's `setAnimationLoop` draws the scene (animations tick; emitters, sound and fly controls are off). On `end` (Exit VR in the headset, browser ends it, error) the feed's own loop, pixel ratio and size come back. Denied or failed requests show a toast and the feed keeps working.
- Input is ray plus select (ADR-0010 #7), wired in 42b (below). All of it lives in the lazy xr chunk; pure math is `src/feed/xrInput.ts`.

## Controls (42b, UNVERIFIED)
| Input | Does |
|---|---|
| Left thumbstick | Walk along where the head faces, floor locked (no flying), speed = `flySpeed(radius)` capped at 4 m/s, clamped to the world box. Axes 2,3 (xr-standard) or 0,1 when 2,3 are silent. |
| Right thumbstick | Snap turn 30 degrees about the head, one flick = one turn (fires past 0.7, re-arms under 0.3). |
| Trigger, hand pinch, gaze+pinch (any input source) | `select`: a ray from the source's target ray space picks the same tap targets as a finger tap (`Viewer.tapRay`). `selectstart`/`selectend` drive press-and-hold samples. |
| Exit VR panel | Small quad about 1.2 m ahead of the head and a little below eye level, placed on the first frame. Select it to end the session. Squeeze re-places it in front of you. The system exit gesture still works. |
| Comfort vignette | Black ring on the camera, opacity from speed and turning (eased in fast, out slow). Always on, no setting yet. |
| Ray line | A line for each tracked-pointer controller; none for transient pointers (pinch, gaze). |

Audio: the first select resumes audio if the user already had sound on. Otherwise it stays off.

## Known gaps (42b)
- Emitters and the positional soundscape are not ticked in VR (the host's `tick` only runs the animator).
- Tap picking is the feed's padded-box test, so it does not model occlusion (the touch path is the same).
- No vignette toggle, no smooth turn, no teleport, no hand-tracking locomotion; pinch selects only.
- The exit panel does not follow you while walking; squeeze to bring it back.

## Known limits
- World scale: the spawn is the glb's origin in metres as authored; a world built at another scale will look too big or small, and the origin may be inside geometry.
- `camera.near/far` are the framed-radius values from the feed.

## How to test
1. `npm run dev -- --host` is HTTP only; WebXR needs HTTPS. Use the deployed Worker (`npm run deploy`) or an HTTPS tunnel.
2. Quest Browser: open `https://<host>/?xr=1`, open a world post, tap Enter, then Enter VR.
3. Remote debugging: Quest in developer mode, USB, `chrome://inspect` on the desktop.
4. Vision Pro Safari: Settings, Safari, Advanced, enable WebXR; debug with Web Inspector from a Mac. Immersive-vr support there is unverified.

## Unverified
Everything in the controls table, session start on Quest and Vision Pro, frame pacing, foveation/scale values, controller-less (hands) use, Spark stereo (42c), world-scale spawn.

## Headset checklist (42b)
1. Enter VR, world appears at the spawn with the Exit VR panel ahead and below eye level.
2. Left stick walks toward where you look (turn your head, walk again: direction follows the head). You cannot rise off the floor or leave the world box.
3. Right stick flick turns 30 degrees once; hold does not spin; vignette darkens edges while moving or turning and fades out.
4. Trigger (or pinch) on a tappable thing plays its effect and sound; hold a hold-sample thing to hear it loop.
5. Point at Exit VR and select: back in the feed, frame loop and sizes normal. Repeat enter/exit 5 times.
6. Vision Pro: gaze and pinch selects; no ray line is drawn.
