"""Winter cabin clearing: a snowy floating disc with a log cabin, frozen pond, snowman and snowy pines.
blender -b --python scripts/worlds/winter_cabin.py -- worlds"""
import math, os, random, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
from kit import *

reset()
rng = random.Random(23)
SNOW, SNOW2 = mat("snow", "#f4f8ff"), mat("snow-shade", "#c9d9ee")
EARTH, ROCK, ROCK2 = mat("frozen-earth", "#6b5a6e"), mat("rock", "#5c6a8a"), mat("rock-dark", "#454e6c")
ICE = mat("ice", "#9fd8f0")
LOG, LOG2 = mat("log", "#8a5a38"), mat("log-dark", "#5e3a22")
ROOF = mat("roof", "#a8412f")
STONE = mat("stone", "#8d8f9a")
GLOW = mat("window-glow", "#ffcf80", "#ffb957")
DOOR = mat("door", "#3f6e8c")
PINE = mat("pine", "#1f6f58")
COAL, CARROT, SCARF = mat("coal", "#222233"), mat("carrot", "#f28a1e"), mat("scarf", "#d83a4a")
SMOKE = mat("smoke", "#dde4ee")
PATH = mat("path", "#aebfd8")
FIRE = mat("firewood", "#b98050")
SLED = mat("sled", "#d84a3a")
FLAKE = mat("flake", "#ffffff", "#ffffff")

R = 9.0
# --- floating disc: snow cap, frozen earth band, tapering rock underneath (cone radius1 is the BOTTOM radius)
cap = cyl(SNOW, (0, 0, -0.25), R, 0.5, 18)
for v in cap.data.vertices:
    a = math.atan2(v.co.y, v.co.x)
    k = 1 + 0.06 * math.sin(a * 3 + 1) + 0.04 * math.sin(a * 5)
    v.co.x *= k; v.co.y *= k
cyl(EARTH, (0, 0, -0.85), R * 0.85, 0.7, 18, r2=R * 0.97, jitter=0.12, rng=rng)
cyl(ROCK, (0, 0, -3.6), R * 0.18, 5.0, 12, r2=R * 0.84, jitter=0.4, rng=rng)
cyl(ROCK2, (1.0, 0.5, -6.4), 0.15, 3.2, 8, r2=R * 0.32, jitter=0.25, rng=rng)
cyl(ROCK2, (-3.5, 2.5, -3.2), 0.1, 3.0, 7, r2=1.8, jitter=0.2, rng=rng)
for i in range(7):  # drifts: soft mounds
    a = rng.uniform(0, 6.28); d = rng.uniform(4.5, 8)
    ball(SNOW, (d * math.cos(a), d * math.sin(a), 0.0), rng.uniform(0.9, 1.8), 1, squash=0.3)

# --- frozen pond with rocks
PX, PY = -3.6, -3.4
cyl(ICE, (PX, PY, 0.03), 2.3, 0.06, 14)
for k in range(11):
    a = k * 0.57
    ball(STONE, (PX + math.cos(a) * 2.4, PY + math.sin(a) * 2.4, 0.1), rng.uniform(0.2, 0.34), 1, squash=0.7, jitter=0.03, rng=rng)

# --- cabin at (2.0, 1.5): ridge along x, door on the -y face (towards the usual viewpoint)
CX, CY = 2.0, 1.5
W, D, H = 4.4, 3.4, 2.2
box(LOG2, (CX, CY, 0.1), (W + 0.2, D + 0.2, 0.2))
box(LOG, (CX, CY, H / 2 + 0.1), (W, D, H))
for i in range(7):  # log courses: darker bands that stand proud of the wall
    z = 0.35 + i * 0.3
    box(LOG2, (CX, CY - D / 2 - 0.015, z), (W + 0.05, 0.04, 0.06))
    box(LOG2, (CX, CY + D / 2 + 0.015, z), (W + 0.05, 0.04, 0.06))
    box(LOG2, (CX - W / 2 - 0.015, CY, z), (0.04, D + 0.05, 0.06))
    box(LOG2, (CX + W / 2 + 0.015, CY, z), (0.04, D + 0.05, 0.06))
RW, RH = D + 0.9, 1.4
SW = RW - 0.3  # snow layer: same slope as the roof, lifted 0.2 and inset at the ends, so no surface is coplanar with the roof
prism(ROOF, (CX, CY, H + 0.1), RW, W + 0.7, RH, math.pi / 2)
prism(SNOW, (CX, CY, H + 0.3), SW, W + 0.5, RH * SW / RW, math.pi / 2)
box(STONE, (CX + 1.4, CY + 0.3, H + 1.1), (0.55, 0.55, 1.3)); box(SNOW, (CX + 1.4, CY + 0.3, H + 1.8), (0.65, 0.65, 0.14))
with animated("smoke", (CX + 1.4, CY + 0.3, H + 2.1), "bob z 0.3 5; sway y 6 7", "sound pop; pulse"):
    for k, (dx, dy, dz, r) in enumerate([(0, 0, 0, 0.26), (0.2, 0.1, 0.55, 0.32), (0.45, 0.25, 1.1, 0.38), (0.8, 0.4, 1.7, 0.42)]):
        ball(SMOKE, (CX + 1.4 + dx, CY + 0.3 + dy, H + 2.1 + dz), r, 1)
# door, windows, porch (front = -y)
fy = CY - D / 2
box(DOOR, (CX - 0.6, fy - 0.03, 0.2 + 0.85), (0.95, 0.08, 1.7)); box(LOG2, (CX - 0.6, fy - 0.07, 0.2 + 0.85), (1.1, 0.04, 1.85))
box(GLOW, (CX - 0.6, fy - 0.09, 1.55), (0.4, 0.03, 0.3))
for wx in (CX + 1.1,):
    box(LOG2, (wx, fy - 0.04, 1.25), (1.0, 0.06, 0.9)); box(GLOW, (wx, fy - 0.08, 1.25), (0.84, 0.03, 0.74)); box(LOG2, (wx, fy - 0.1, 1.25), (0.05, 0.03, 0.74))
box(LOG2, (CX + W / 2 + 0.04, CY, 1.25), (0.06, 1.0, 0.9)); box(GLOW, (CX + W / 2 + 0.08, CY, 1.25), (0.03, 0.84, 0.74))
box(LOG2, (CX - W / 2 - 0.04, CY - 0.3, 1.25), (0.06, 1.0, 0.9)); box(GLOW, (CX - W / 2 - 0.08, CY - 0.3, 1.25), (0.03, 0.84, 0.74))
box(LOG, (CX - 0.6, fy - 0.8, 0.12), (2.2, 1.4, 0.24)); box(SNOW, (CX - 0.6, fy - 0.8, 0.26), (2.3, 1.5, 0.06))
for sx in (-1, 1):
    box(LOG2, (CX - 0.6 + sx * 1.0, fy - 1.45, 0.9), (0.12, 0.12, 1.5))
box(LOG2, (CX - 0.6, fy - 1.45, 1.65), (2.3, 0.18, 0.12))
box(GLOW, (CX - 1.45, fy - 1.3, 1.25), (0.14, 0.14, 0.22))
# firewood stack on the west wall
for row in range(3):
    for k in range(4 - row):
        cyl(FIRE, (CX - W / 2 - 0.35, CY + 0.7 + 0.28 * k + 0.14 * row, 0.2 + 0.26 * row), 0.13, 1.1, 7, rot=(0, math.pi / 2, 0))
box(SNOW, (CX - W / 2 - 0.35, CY + 1.0, 0.85), (1.15, 1.3, 0.08))

# --- sled by the door
box(SLED, (CX - 2.7, fy - 0.6, 0.3), (0.5, 1.2, 0.06), (0.0, 0.0, 0.2))
box(LOG2, (CX - 2.9, fy - 0.6, 0.18), (0.05, 1.3, 0.05), (0, 0, 0.2)); box(LOG2, (CX - 2.5, fy - 0.6, 0.18), (0.05, 1.3, 0.05), (0, 0, 0.2))

# --- snowman near the pond, looking at the cabin
SX, SY = -1.0, -3.8
ball(SNOW, (SX, SY, 0.55), 0.62, 2); ball(SNOW, (SX, SY, 1.4), 0.45, 2); ball(SNOW, (SX, SY, 2.05), 0.32, 2)
cyl(COAL, (SX, SY, 2.4), 0.3, 0.05, 8); cyl(COAL, (SX, SY, 2.55), 0.2, 0.28, 8)
cyl(SCARF, (SX, SY, 1.75), 0.33, 0.1, 8); box(SCARF, (SX + 0.2, SY - 0.28, 1.5), (0.12, 0.06, 0.4))
cyl(CARROT, (SX + 0.2, SY + 0.25, 2.05), 0.05, 0.28, 5, r2=0.005, rot=(-math.pi / 2, 0, -0.5))
for da in (-0.4, 0.4):  # eyes either side of the nose (the nose points at angle 0.9 rad), sitting proud of the head
    ea = 0.9 + da
    ball(COAL, (SX + math.cos(ea) * 0.315, SY + math.sin(ea) * 0.315, 2.14), 0.04, 0)
for k in range(3):
    ball(COAL, (SX + 0.1, SY + 0.43, 1.55 - k * 0.2), 0.04, 0)
for s in (-1, 1):
    box(LOG2, (SX + s * 0.62, SY, 1.5), (0.7, 0.04, 0.04), (0, s * -0.5, 0))

# --- path from the door, lantern post
for i in range(8):
    t = i / 7
    box(PATH, (CX - 0.6 - 2.2 * t + 0.35 * math.sin(t * 6), fy - 1.7 - 2.6 * t, 0.015), (0.55, 0.4, 0.03), (0, 0, 0.4 * math.sin(t * 5) + rng.uniform(-0.2, 0.2)))
LX, LY = 1.2, -4.4
cyl(LOG2, (LX, LY, 0.9), 0.06, 1.8, 5); box(GLOW, (LX, LY, 1.95), (0.26, 0.26, 0.34)); cyl(LOG2, (LX, LY, 2.2), 0.28, 0.12, 4, r2=0.02)
ball(SNOW, (LX, LY, 2.3), 0.2, 1, squash=0.5)

# --- snowy pines
avoid = [(CX, CY, 3.6), (PX, PY, 3.3), (SX, SY, 1.5), (LX, LY, 1.0), (CX - 2.5, fy - 2.4, 2.2), (-0.6, -2.0, 1.4)]
def pine(x, y, s):
    cyl(LOG2, (x, y, 0.35 * s), 0.12 * s, 0.7 * s, 5)
    for k in range(4):
        r, z = (1.0 - 0.2 * k) * s, (1.0 + 0.78 * k) * s
        cyl(PINE, (x, y, z), r, 1.05 * s, 8, r2=0.05 * s, jitter=0.03, rng=rng)
        cyl(SNOW, (x, y, z + 0.2 * s), r * 0.78, 0.8 * s, 8, r2=0.04 * s, jitter=0.02, rng=rng)
n = 0
while n < 22:
    a = rng.uniform(0, 6.28); d = rng.uniform(3.0, R - 0.9)
    x, y = d * math.cos(a), d * math.sin(a)
    if any(math.hypot(x - ax, y - ay) < r for ax, ay, r in avoid):
        continue
    if x - y > 0.5:  # the usual viewpoint is from +x, -y: keep the front of the clearing open so the cabin shows
        continue
    avoid.append((x, y, 1.3)); pine(x, y, rng.uniform(0.8, 1.35)); n += 1

# --- falling snow
for g in range(3):  # three sheets of flakes bobbing out of step
    with animated("snow-%d" % g, (0, 0, 3.5), "bob z %.1f %d; bob x 0.3 %d" % (0.5 + 0.15 * g, 5 + g, 9 + g)):
        for i in range(20):
            a = rng.uniform(0, 6.28); d = rng.uniform(0, R + 1)
            ball(FLAKE, (d * math.cos(a), d * math.sin(a), rng.uniform(0.6, 7.0)), rng.uniform(0.04, 0.08), 0)

join_by_material()
export(os.path.join(out_dir(), "winter-cabin.glb"))
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out_dir(), "winter-cabin.blend"), compress=True)
