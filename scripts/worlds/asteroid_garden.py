"""Asteroid garden: a tiny grassy asteroid with a lantern cottage, a tree, mushrooms and crystals, ringed by drifting rocks.
blender -b --python scripts/worlds/asteroid_garden.py -- worlds"""
import math, os, random, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
from kit import *

reset()
rng = random.Random(11)
ROCK, ROCK2, ROCK3 = mat("rock", "#6e6a86"), mat("rock-dark", "#4a4666"), mat("rock-light", "#9a94b8")
GRASS, GRASS2 = mat("grass", "#58c26a"), mat("grass-dark", "#3a9a58")
WALL, ROOF, DOOR = mat("wall", "#f0e2c8"), mat("roof", "#e0503a"), mat("door", "#3a6a9a")
LIGHT = mat("window", "#ffe08a", "#ffcf60")
TRUNK, LEAF, LEAF2 = mat("trunk", "#8a5a38"), mat("leaf", "#ff8aa8"), mat("leaf-2", "#ff6a90")
CAP, SPOT, STEM = mat("mush-cap", "#ff4a4a"), mat("mush-spot", "#fff4e0"), mat("mush-stem", "#f0e8d8")
CR1, CR2 = mat("crystal-cyan", "#4ae8ff", "#2ad0f0"), mat("crystal-violet", "#b06aff", "#9a4ae8")
PLANET, PLANET2, RING = mat("planet", "#ff9a4a"), mat("planet-band", "#e0703a"), mat("planet-ring", "#ffe0a0")
MOON = mat("moon", "#d8d8e8")
STARM = mat("star", "#ffffff", "#ffffff")
ROCKET, ROCKET2, WIN = mat("rocket", "#f4f4f8"), mat("rocket-red", "#e0403a"), mat("rocket-window", "#7ad8ff", "#4ac0f0")

# asteroid: rock ball, grass cap wrapping the top
ball(ROCK, (0, 0, -3.2), 5.0, 3, squash=0.7, jitter=0.28, rng=rng)
ball(ROCK2, (1.2, 0.4, -6.6), 2.2, 2, squash=0.9, jitter=0.2, rng=rng)
ball(ROCK2, (-3.8, 2.2, -4.4), 1.4, 2, jitter=0.15, rng=rng)
ball(GRASS, (0, 0, -1.0), 4.6, 3, squash=0.45)

def gz(d):
    return -1.0 + 0.45 * math.sqrt(max(0.0, 4.6 ** 2 - d * d))

def at(x, y):
    return (x, y, gz(math.hypot(x, y)) - 0.05)

# cottage at (-0.6, 1.0)
cx, cy = -0.6, 1.0
base = gz(math.hypot(cx, cy)) - 0.05
box(WALL, (cx, cy, base + 0.7), (1.8, 1.5, 1.4))
prism(ROOF, (cx, cy, base + 1.4), 2.2, 1.9, 1.0)
box(DOOR, (cx + 0.4, cy - 0.76, base + 0.5), (0.45, 0.04, 0.9))
box(LIGHT, (cx - 0.45, cy - 0.76, base + 0.85), (0.4, 0.04, 0.4))
box(WALL, (cx - 0.5, cy + 0.2, base + 2.1), (0.3, 0.3, 0.7))   # chimney
for k in range(3):  # lamp posts: glowing balls on sticks
    a = -0.5 + k * 0.5
    x, y = 2.0 * math.cos(a) + 0.4, 2.0 * math.sin(a) - 0.5
    p = at(x, y)
    between(STEM, p, (p[0], p[1], p[2] + 0.6), 0.04, 0.04, 5)
    ball(LIGHT, (p[0], p[1], p[2] + 0.68), 0.12, 1)

hitbox("cottage", (cx, cy, base + 1.2), (2.2, 1.9, 2.4), tap="sound thud")
# blossom tree at (-2.4, -0.6)
tx, ty = -2.6, -0.4
p = at(tx, ty)
between(TRUNK, p, (p[0] + 0.1, p[1], p[2] + 1.6), 0.22, 0.14, 6)
for dx, dy, dz, r, m in ((0, 0, 2.1, 0.95, LEAF), (0.6, 0.2, 1.8, 0.7, LEAF2), (-0.5, -0.3, 1.9, 0.7, LEAF), (0.1, 0.5, 2.6, 0.6, LEAF2)):
    ball(m, (p[0] + dx, p[1] + dy, p[2] + dz), r, 1, jitter=0.05, rng=rng)

hitbox("tree", (-2.5, -0.3, 2.0), (2.0, 1.6, 3.4), tap="hold wind")
# mushrooms
hitbox("mushrooms", (1.6, -1.6, 1.0), (1.2, 1.2, 0.6), tap="sound pop")
for x, y, h in ((1.6, -1.6, 0.5), (2.0, -1.2, 0.35), (1.2, -2.0, 0.28), (-2.0, 2.8, 0.45), (3.0, 0.6, 0.3)):
    p = at(x, y)
    cyl(STEM, (p[0], p[1], p[2] + h / 2), 0.08 * h / 0.4 + 0.04, h, 6)
    ball(CAP, (p[0], p[1], p[2] + h), h * 0.62, 1, squash=0.6)
    for k in range(3):
        a = k * 2.1
        ball(SPOT, (p[0] + math.cos(a) * h * 0.35, p[1] + math.sin(a) * h * 0.35, p[2] + h + h * 0.28), h * 0.1, 0)

# crystals at the back, and grass tufts
def crystal(x, y, h, m, tilt):
    p = at(x, y)
    top = (p[0] + tilt[0] * h, p[1] + tilt[1] * h, p[2] + h)
    between(m, p, top, 0.16 * h, 0.01, 5)
for x, y, h, m, t in ((-1.2, 3.1, 1.3, CR1, (0.1, 0.1)), (-0.7, 3.3, 0.8, CR2, (-0.2, 0.1)), (-1.7, 2.9, 0.7, CR2, (0.2, 0.2)), (-0.9, 2.7, 0.5, CR1, (0.1, -0.2))):
    crystal(x, y, h, m, t)
hitbox("crystals", (-1.2, 3.1, 1.2), (1.4, 1.0, 1.3), tap="sound chime", ambient="hum 0.3 6")
for i in range(18):
    a = rng.uniform(0, 6.28); d = rng.uniform(0.5, 4.1)
    p = at(d * math.cos(a), d * math.sin(a))
    cyl(GRASS2, (p[0], p[1], p[2] + 0.11), 0.1, 0.24, 4, r2=0.01)

# tiny rocket parked at the edge
rx, ry = 2.4, -2.4
p = at(rx, ry)
cyl(ROCKET, (p[0], p[1], p[2] + 0.7), 0.3, 1.2, 8)
cyl(ROCKET2, (p[0], p[1], p[2] + 1.55), 0.3, 0.5, 8, r2=0.02)
ball(WIN, (p[0] + 0.24, p[1] - 0.1, p[2] + 0.85), 0.11, 1)
for k in range(3):
    a = k * 2.1 + 0.4
    between(ROCKET2, (p[0] + math.cos(a) * 0.28, p[1] + math.sin(a) * 0.28, p[2] + 0.4), (p[0] + math.cos(a) * 0.6, p[1] + math.sin(a) * 0.6, p[2] + 0.05), 0.05, 0.03, 4)

hitbox("rocket", (p[0], p[1], p[2] + 0.9), (0.7, 0.7, 1.8), tap="sound whoosh")
hitbox("space", (0, 0, 2), (14, 14, 8), ambient="hum 0.2 20")

# ring of drifting rocks, tilted, with a gap on the camera side
with animated("rock-ring", (0, 0, 0), "spin z 3"):
    for i in range(26):
        a = i * 2 * math.pi / 26 + rng.uniform(-0.1, 0.1)
        d = rng.uniform(6.4, 7.6)
        x, y = d * math.cos(a), d * math.sin(a)
        z = 0.6 * math.sin(a * 2) + rng.uniform(-0.4, 0.4) + 0.2 * x
        if x - y > 5.0 and abs(z) < 3.0:
            continue
        ball(ROCK3 if i % 3 == 0 else ROCK, (x, y, z), rng.uniform(0.2, 0.55), 1, jitter=0.07, rng=rng)

# a ringed planet and moon in the distance (behind the asteroid from the camera)
px, py, pz = -6.5, 7.0, 3.5
with animated("planet", (px, py, pz), "spin z 6", "sound chime; pulse", ambient="hum 0.3 12"):
    ball(PLANET, (px, py, pz), 1.8, 2)
    cyl(PLANET2, (px, py, pz + 0.55), 1.5, 0.45, 14, r2=1.65)
    for k in range(24):  # ring: flat slats around a tilted circle
        a0, a1 = k * math.pi / 12, (k + 1) * math.pi / 12
        def rp(a, r):
            x, y = math.cos(a) * r, math.sin(a) * r
            return (px + x, py + y * math.cos(0.4), pz + y * math.sin(0.4))
        between(RING, rp(a0, 3.3), rp(a1, 3.3), 0.32, 0.32, 4)
with animated("moon", (-2.5, 7.5, 6.0), "bob z 0.3 8", "sound bell; hop"):
    ball(MOON, (-2.5, 7.5, 6.0), 0.6, 1)

for i in range(70):
    a = rng.uniform(0, 6.28); d = rng.uniform(8.5, 11)
    x, y = d * math.cos(a), d * math.sin(a)
    if x - y > 7:
        continue
    ball(STARM, (x, y, rng.uniform(-5, 9)), rng.uniform(0.05, 0.12), 0)

music("lofi 0.45 19")
join_by_material()
export(os.path.join(out_dir(), "asteroid-garden.glb"))
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out_dir(), "asteroid-garden.blend"), compress=True)
