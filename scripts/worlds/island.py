"""Floating island village. blender -b --python scripts/worlds/island.py -- worlds"""
import math, os, random, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
from kit import *

reset()
rng = random.Random(7)
GRASS, GRASS2 = mat("grass", "#4fbf4a"), mat("grass-dark", "#2f9a45")
DIRT, ROCK, ROCK2 = mat("dirt", "#8a5530"), mat("rock", "#6d6a86"), mat("rock-dark", "#4b4866")
WALL = [mat("wall-cream", "#f6dfb0"), mat("wall-pink", "#f59a8e"), mat("wall-blue", "#7fb5e6"), mat("wall-mint", "#8fd4a0")]
ROOF = [mat("roof-red", "#d8382c"), mat("roof-teal", "#1f7f8c"), mat("roof-plum", "#7a3b94"), mat("roof-orange", "#ee7a1c")]
WOOD, WOOD2 = mat("wood", "#8a5a3a"), mat("wood-light", "#c89a68")
GLOW = mat("window-glow", "#ffd88a", "#ffcf70")
WATER = mat("water", "#3fb4f0", "#1f8ed0")
FOAM = mat("foam", "#eaf8ff")
CLOUD = mat("cloud", "#ffffff")
PINE, LEAF, LEAF2 = mat("pine", "#1f6f48"), mat("leaf", "#3aa14a"), mat("leaf-pink", "#ee6a9a")
STONE = mat("stone", "#bdb7aa")
BALLOON, CREAM = mat("balloon", "#e4572e"), mat("balloon-cream", "#f6e9cf")
SAIL = mat("sail", "#fbf3e4")

R = 6.3
# --- island: grass cap, dirt band, rock underside
grass = cyl(GRASS, (0, 0, -0.2), R, 0.4, 16, jitter=0.0)
for v in grass.data.vertices:  # organic outline: wobble radius per vertex, same for top and bottom ring
    a = math.atan2(v.co.y, v.co.x)
    k = 1 + 0.07 * math.sin(a * 3 + 1) + 0.05 * math.sin(a * 5)
    v.co.x *= k; v.co.y *= k
cyl(DIRT, (0, 0, -0.75), R * 0.88, 0.7, 16, r2=R * 0.97, jitter=0.12, rng=rng)
cyl(ROCK, (0, 0, -3.1), R * 0.2, 4.2, 11, r2=R * 0.88, jitter=0.35, rng=rng)
cyl(ROCK2, (0.5, -0.3, -5.6), 0.15, 3.2, 8, r2=R * 0.4, jitter=0.25, rng=rng)
cyl(ROCK2, (-2.6, 1.8, -3.0), 0.1, 3.0, 7, r2=1.7, jitter=0.2, rng=rng)
cyl(ROCK, (2.5, -2.2, -3.3), 0.1, 2.4, 7, r2=1.4, jitter=0.2, rng=rng)
# grass tufts (darker patches)
for i in range(16):
    a = rng.uniform(0, 6.28); d = rng.uniform(1.5, 5.2)
    cyl(GRASS2, (d * math.cos(a), d * math.sin(a), 0.01), rng.uniform(0.35, 0.8), 0.04, 6)

# --- plaza, well, paths
cyl(STONE, (-0.8, -0.6, 0.04), 1.5, 0.08, 12)
cyl(STONE, (-0.8, -0.6, 0.35), 0.35, 0.6, 8)
cyl(WOOD, (-0.8, -0.6, 0.72), 0.5, 0.06, 8)
prism(ROOF[0], (-0.8, -0.6, 0.72), 1.0, 0.8, 0.45)
for (px, py, ang) in [(-0.8 + 0.3, -0.6 + 0.3, 0), (-0.8 - 0.3, -0.6 - 0.3, 0)]:
    box(WOOD, (px, py, 0.65), (0.06, 0.06, 0.6))
# cobble path from plaza to windmill and to the river
for i in range(7):
    t = i / 6
    box(STONE, (-1.8 - 1.8 * t, 0.6 + 2.0 * t, 0.03), (0.7, 0.55, 0.06), (0, 0, 0.6 + rng.uniform(-0.2, 0.2)))
for i in range(6):
    t = i / 5
    box(STONE, (0.4 + 1.4 * t, -1.2 - 0.6 * t, 0.03), (0.7, 0.55, 0.06), (0, 0, -0.4 + rng.uniform(-0.2, 0.2)))

# --- houses
def house(x, y, rz, wi, w, d, h, ri, z0=0.0):
    c, s = math.cos(rz), math.sin(rz)
    def loc(lx, ly, lz): return (x + lx * c - ly * s, y + lx * s + ly * c, z0 + lz)
    box(WALL[wi], loc(0, 0, h / 2), (w, d, h), (0, 0, rz))
    prism(ROOF[ri], loc(0, 0, h), w + 0.5, d + 0.3, h * 0.55, rz + math.pi / 2)
    box(WOOD, loc(0, -d / 2 - 0.01, 0.45), (0.45, 0.06, 0.9), (0, 0, rz))
    for sx in (-w * 0.3, w * 0.3):
        if abs(sx) > 0.3:
            box(GLOW, loc(sx, -d / 2 - 0.01, h * 0.62), (0.32, 0.06, 0.32), (0, 0, rz))
    box(GLOW, loc(w / 2 + 0.01, 0, h * 0.6), (0.06, 0.34, 0.34), (0, 0, rz))
    box(STONE, loc(w * 0.28, d * 0.2, h + h * 0.4), (0.28, 0.28, 0.7), (0, 0, rz))
    hitbox("house", loc(0, 0, h * 0.8), (max(w, d), max(w, d), h * 1.6), tap="sound thud")  # a knock

house(-3.4, -2.6, 0.5, 0, 1.9, 1.6, 1.4, 0)
house(1.2, 2.2, -2.6, 1, 1.6, 1.5, 1.3, 1)
house(1.8, -3.0, 2.2, 2, 2.0, 1.7, 1.2, 3)
house(-1.0, 2.6, -0.4, 3, 1.5, 1.4, 1.1, 2)
house(3.2, 0.6, 3.1, 0, 1.4, 1.3, 2.4, 2)  # tall house
# lanterns
for (lx, ly) in [(-2.0, -0.6), (0.5, -0.6), (-0.8, 0.9), (-0.8, -2.2)]:
    cyl(WOOD, (lx, ly, 0.5), 0.04, 1.0, 5)
    box(GLOW, (lx, ly, 1.08), (0.18, 0.18, 0.2))

# --- windmill
wx, wy = -3.7, 2.7
cyl(WALL[0], (wx, wy, 1.6), 1.0, 3.2, 8, r2=0.6)
cyl(ROOF[0], (wx, wy, 3.55), 0.8, 0.8, 8, r2=0.05)
box(WOOD, (wx, wy - 0.7, 0.5), (0.5, 0.06, 1.0))
box(GLOW, (wx, wy - 0.58, 2.3), (0.3, 0.06, 0.35))
hub = (wx, wy - 0.95, 3.0)
cyl(WOOD, hub, 0.2, 0.3, 6, rot=(math.pi / 2, 0, 0))
with animated("windmill-blades", hub, "spin y 22", "sound whoosh; spin", ambient="creak 0.3 7"):
    for k in range(4):
        a = k * math.pi / 2 + 0.3
        bx, bz = hub[0] + math.sin(a) * 1.25, hub[2] + math.cos(a) * 1.25
        box(WOOD2, (bx, hub[1] - 0.1, bz), (0.12, 0.08, 2.5), (0, a, 0))
        ox, oz = math.cos(a) * 0.55, -math.sin(a) * 0.55
        box(SAIL, (bx + ox, hub[1] - 0.15, bz + oz), (0.55, 0.04, 2.0), (0, a, 0))

# --- river, pond, waterfall off the +x edge
cyl(WATER, (3.0, -1.4, 0.05), 1.0, 0.06, 10)
box(WATER, (4.7, -1.4, 0.05), (2.6, 0.7, 0.06))
for k in range(5):
    box(WATER, (6.15 + 0.05 * k, -1.4, -0.45 - 0.9 * k), (0.62 - 0.05 * k, 0.72 - 0.06 * k, 0.95))
for k, (dx, dy, dz) in enumerate([(0, 0, 0), (0.45, 0.2, -0.3), (-0.2, -0.35, -0.5), (0.7, -0.2, 0.1), (0.2, 0.4, 0.2)]):
    ball(CLOUD, (6.5 + dx, -1.4 + dy, -5.1 + dz), 0.55 - 0.05 * k, 1, squash=0.7)
hitbox("waterfall", (6.4, -1.4, -2.7), (1.2, 1.2, 5.4), tap="hold waterfall", ambient="waterfall 0.8 16")
hitbox("river", (4.0, -1.4, 0.1), (4.0, 2.0, 0.4), tap="sound bloop", ambient="river 0.5 8")
hitbox("well", (-0.8, -0.6, 0.5), (1.0, 1.0, 1.0), tap="sound bloop")
# bridge over the river
hitbox("bridge", (4.6, -1.4, 0.45), (0.9, 1.5, 0.4), tap="hold creak")
box(WOOD2, (4.6, -1.4, 0.32), (0.9, 1.5, 0.08))
box(WOOD, (4.6, -0.7, 0.55), (0.9, 0.05, 0.08)); box(WOOD, (4.6, -2.1, 0.55), (0.9, 0.05, 0.08))

# --- trees (kept off buildings by distance checks)
spots = [(-0.8, -0.6, 1.9), (-3.4, -2.6, 1.8), (1.2, 2.2, 1.6), (1.8, -3.0, 1.9), (-1.0, 2.6, 1.5), (3.2, 0.6, 1.5), (-3.7, 2.7, 2.0), (-3.7, 0.9, 1.5), (-5.0, 1.0, 1.3), (-2.4, 1.0, 1.3), (3.0, -1.4, 1.5), (4.8, -1.4, 1.5)]
def free(x, y):
    return math.hypot(x, y) < R - 1.0 and all(math.hypot(x - sx, y - sy) > r for sx, sy, r in spots)
def pine(x, y, s, z0=0.0):
    cyl(WOOD, (x, y, z0 + 0.3 * s), 0.1 * s, 0.6 * s, 5)
    for k in range(3):
        cyl(PINE, (x, y, z0 + (0.9 + 0.62 * k) * s), (0.75 - 0.17 * k) * s, 0.9 * s, 7, r2=0.05 * s, jitter=0.03, rng=rng)
def round_tree(x, y, s, m):
    cyl(WOOD, (x, y, 0.4 * s), 0.12 * s, 0.8 * s, 5)
    ball(m, (x, y, 1.2 * s), 0.7 * s, 1, jitter=0.06, rng=rng)
n = 0
while n < 22:
    a = rng.uniform(0, 6.28); d = rng.uniform(2.5, R - 0.7)
    x, y = d * math.cos(a), d * math.sin(a)
    if not free(x, y):
        continue
    spots.append((x, y, 0.9))
    s = rng.uniform(0.8, 1.3)
    (pine(x, y, s) if rng.random() < 0.6 else round_tree(x, y, s, LEAF2 if rng.random() < 0.3 else LEAF))
    n += 1
# flowers
for i in range(30):
    a = rng.uniform(0, 6.28); d = rng.uniform(0.5, R - 0.5)
    x, y = d * math.cos(a), d * math.sin(a)
    if free(x, y):
        ball(mat("flower%d" % (i % 3), ["#ffe066", "#ff8fab", "#ffffff"][i % 3]), (x, y, 0.1), 0.09, 0)

# --- neighbour islet with a rope bridge
ix, iy, iz = -5.8, -7.4, -0.7
cyl(GRASS, (ix, iy, iz - 0.15), 1.8, 0.3, 10, jitter=0.1, rng=rng)
cyl(DIRT, (ix, iy, iz - 0.55), 1.4, 0.5, 10, r2=1.7, jitter=0.1, rng=rng)
cyl(ROCK, (ix, iy, iz - 2.3), 0.1, 3.0, 8, r2=1.5, jitter=0.2, rng=rng)
pine(ix + 0.5, iy - 0.3, 1.1, iz)
house(ix - 0.1, iy + 0.5, 0.8, 2, 1.1, 1.0, 0.9, 1, iz)
sx0, sy0, sz0 = -2.9, -4.9, 0.0
ex, ey, ez = ix + 1.3, iy + 1.2, iz
ang = math.atan2(ey - sy0, ex - sx0)
px, py = -math.sin(ang), math.cos(ang)
N = 10
pts = [(sx0 + (ex - sx0) * k / N, sy0 + (ey - sy0) * k / N, sz0 + (ez - sz0) * k / N - 0.3 * math.sin(math.pi * k / N)) for k in range(N + 1)]
for (x, y, z) in pts:
    box(WOOD2, (x, y, z), (0.32, 0.85, 0.05), (0, 0, ang + math.pi / 2))
for side in (-1, 1):
    for k, (x, y, z) in enumerate(pts):
        ox, oy = px * 0.42 * side, py * 0.42 * side
        if k % 2 == 0:
            box(WOOD, (x + ox, y + oy, z + 0.25), (0.05, 0.05, 0.5))
        if k < N:
            x2, y2, z2 = pts[k + 1]
            box(WOOD, ((x + x2) / 2 + ox, (y + y2) / 2 + oy, (z + z2) / 2 + 0.5), (math.hypot(x2 - x, y2 - y) + 0.04, 0.035, 0.035), (0, -math.atan2(z2 - z, math.hypot(x2 - x, y2 - y)), ang))

hitbox("rope-bridge", (-3.7, -5.55, -0.2), (1.8, 1.5, 0.8), tap="hold creak")
hitbox("island-wind", (0, 0, 3), (10, 10, 5), ambient="wind 0.3 18")

# --- hot air balloon
bx, by, bz = 6.0, 6.5, 5.5
with animated("balloon", (bx, by, bz), "bob z 0.35 7; sway x 3 9", "sound whoosh; hop", ambient="fire 0.35 6"):
    ball(BALLOON, (bx, by, bz), 1.2, 2, squash=1.2)
    cyl(CREAM, (bx, by, bz - 1.7), 0.5, 0.9, 8, r2=0.1, rot=(math.pi, 0, 0))
    box(WOOD, (bx, by, bz - 2.35), (0.5, 0.5, 0.4))
    for sx, sy in [(-1, -1), (1, -1), (-1, 1), (1, 1)]:
        cyl(WOOD, (bx + sx * 0.2, by + sy * 0.2, bz - 1.85), 0.015, 0.9, 3)

# --- clouds and drifting rocks
for i in range(8):
    a = rng.uniform(0, 6.28); d = rng.uniform(8.5, 11)
    cx, cy, cz = d * math.cos(a), d * math.sin(a), rng.uniform(-6.5, 4.5)
    if d < 11.5 and -2.0 < cz < 4.0:
        cz = rng.choice([-4.5, 5.5])
    if cz > 0 and cx - cy > 0:  # poster and feed view from +x, -y, above: keep high clouds from covering the village
        cz = -4.5
    with animated("cloud-%d" % i, (cx, cy, cz), "bob x %.1f %d" % (rng.uniform(1.0, 2.2), rng.randint(30, 55)), "sound pop; pulse"):
        for k in range(rng.randint(3, 5)):
            ball(CLOUD, (cx + k * 0.9 - 1.5, cy + rng.uniform(-0.4, 0.4), cz + rng.uniform(-0.2, 0.3)), rng.uniform(0.6, 1.1), 2, squash=0.65, jitter=0.03, rng=rng)
for i in range(7):
    a = rng.uniform(0, 6.28); d = rng.uniform(8, 10)
    rx, ry, rz_ = d * math.cos(a), d * math.sin(a), rng.uniform(-4, 4)
    if math.hypot(rx - ix, ry - iy) < 4.5 or math.hypot(rx + 4.4, ry + 6.2) < 4.5:
        continue
    with animated("rock-%d" % i, (rx, ry, rz_), "bob z %.2f %d; sway y 10 %d" % (rng.uniform(0.15, 0.35), rng.randint(6, 10), rng.randint(8, 14)), "sound thud; hop"):
        ball(ROCK if i % 2 else ROCK2, (rx, ry, rz_), rng.uniform(0.25, 0.6), 1, jitter=0.08, rng=rng)

music("marimba 0.5 7")
join_by_material()
export(os.path.join(out_dir(), "island.glb"))
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out_dir(), "island.blend"), compress=True)
