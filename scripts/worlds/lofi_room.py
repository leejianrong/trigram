"""Lofi room at night: a cut-away bedroom (back and left walls, open front and ceiling) with rain on the window.
blender -b --python scripts/worlds/lofi_room.py -- worlds"""
import math, os, random, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
from kit import *
import kit, colorsys

def _dim(h, v):
    r, g, b = (int(h[i:i + 2], 16) / 255 for i in (1, 3, 5))
    hh, ss, vv = colorsys.rgb_to_hsv(r, g, b)
    r, g, b = colorsys.hsv_to_rgb(hh, ss, vv * v)
    return "#%02x%02x%02x" % (round(r * 255), round(g * 255), round(b * 255))

_mat = kit.mat
def mat(name, color, glow=None):
    """Cosy night lighting: surfaces dimmed hard so only the lamp, screen and windows glow."""
    return _mat(name, _dim(color, 0.3) if not glow else color, _dim(glow, 0.8) if glow else None)

reset()
rng = random.Random(11)
FLOOR, WALL, TRIM = mat("floor", "#a8744a"), mat("wall", "#4a3b78"), mat("trim", "#e8d8c0")
WOOD, WOOD2, DARK = mat("wood", "#7a4e32"), mat("wood-light", "#d0a06c"), mat("dark", "#23212e")
SCREEN = mat("screen", "#2a6f7a", "#46d6e0")
GLASS = mat("glass", "#1b2a52", "#2a3f7a")
WARM = mat("warm-glow", "#ffcf8a", "#ffbd5c")
MOON = mat("moon", "#fff4d0", "#fff0b8")
CITY, CITYWIN = mat("city", "#161a33"), mat("city-window", "#ffd88a", "#ffd070")
BED, BLANKET, PILLOW = mat("bed", "#e8e2f0"), mat("blanket", "#e0607a"), mat("pillow", "#fff0e0")
CAT, CAT2 = mat("cat", "#f2a65a"), mat("cat-light", "#fff1de")
RUG, RUG2 = mat("rug", "#2a9d8f"), mat("rug-ring", "#f4a6c1")
POT, LEAF, LEAF2 = mat("pot", "#c86a4a"), mat("leaf", "#3aa65a"), mat("leaf-dark", "#237a4a")
BEAN = mat("beanbag", "#f07a3a")
BOOKS = [mat("book%d" % i, c) for i, c in enumerate(["#e4572e", "#4a90d9", "#f2c14e", "#7bc67e", "#c06ac8", "#f5f0e6"])]
POSTER = [mat("poster%d" % i, c) for i, c in enumerate(["#ff8fab", "#4cc9f0", "#ffd166", "#9b5de5"])]
KEYS, METAL = mat("keys", "#d8d8e0"), mat("metal", "#8a8fa0")

# --- shell: floor slab, back wall (with a window opening), left wall
box(FLOOR, (0, 0.1, -0.15), (6.4, 5.4, 0.3))
# plank seams
for i in range(1, 8):
    box(WOOD, (-3.2 + i * 0.8, 0.1, 0.004), (0.02, 5.4, 0.008))
WY, WT = 2.6, 0.2
box(WALL, (0, WY, 0.5), (6.4, WT, 1.0))
box(WALL, (0, WY, 2.9), (6.4, WT, 0.6))
box(WALL, (-2.4, WY, 1.8), (1.6, WT, 1.6))
box(WALL, (1.7, WY, 1.8), (3.0, WT, 1.6))
box(WALL, (-3.1, 0.1, 1.6), (0.2, 5.4, 3.2))
box(TRIM, (0, 2.48, 0.08), (6.4, 0.04, 0.16)); box(TRIM, (-2.98, 0.1, 0.08), (0.04, 5.4, 0.16))
# window frame, glass, moon, rain, skyline
wx0, wx1, wz0, wz1 = -1.6, 0.2, 1.0, 2.6
wcx, wcz = (wx0 + wx1) / 2, (wz0 + wz1) / 2
box(GLASS, (wcx, 3.3, 1.75), (2.6, 0.05, 1.9))  # night-sky backdrop behind the skyline; the window itself is open
for (cx, cz, sx, sz) in [(wcx, wz0, 2.0, 0.1), (wcx, wz1, 2.0, 0.1), (wx0, wcz, 0.1, 1.7), (wx1, wcz, 0.1, 1.7), (wcx, wcz, 0.06, 1.6), (wcx, wcz, 1.8, 0.06)]:
    box(TRIM, (cx, 2.5, cz), (sx, 0.14, sz))
box(TRIM, (wcx, 2.45, wz0 - 0.05), (2.1, 0.22, 0.06))
ball(MOON, (wcx + 0.45, 3.2, 2.15), 0.22, 2)
for i in range(14):
    ball(MOON, (rng.uniform(wx0 + 0.1, wx1 - 0.1), 3.2, rng.uniform(wz0 + 0.7, wz1 - 0.1)), 0.025, 0)
x = wx0 + 0.05
while x < wx1 - 0.15:
    w, h = rng.uniform(0.25, 0.45), rng.uniform(0.35, 0.8)
    box(CITY, (x + w / 2, 3.0, wz0 + h / 2 - 0.02), (w, 0.1, h))
    for j in range(int(h / 0.18)):
        if rng.random() < 0.6:
            box(CITYWIN, (x + w * rng.choice([0.3, 0.7]), 2.94, wz0 + 0.12 + j * 0.18), (0.06, 0.02, 0.07))
    x += w + 0.04
emitter("rain", (wcx, 2.85, 1.8), (1.7, 0.2, 1.6), "rain 40 2 1.2 0.03")
hitbox("window", (wcx, 2.6, 1.8), (1.8, 0.4, 1.6), ambient="rain 0.6 9")
# --- bed (back wall, right of the window)
box(WOOD, (1.75, 1.55, 0.2), (2.6, 1.7, 0.3))
box(BED, (1.75, 1.55, 0.5), (2.5, 1.6, 0.3))
box(BLANKET, (1.35, 1.5, 0.68), (1.5, 1.66, 0.12))
box(PILLOW, (2.75, 1.9, 0.72), (0.5, 0.7, 0.14)); box(PILLOW, (2.75, 1.2, 0.72), (0.5, 0.6, 0.14))
box(WOOD, (3.08, 1.55, 0.7), (0.12, 1.7, 1.0))
for (lx, ly) in [(0.55, 0.78), (0.55, 2.32), (2.95, 0.78), (2.95, 2.32)]:
    box(WOOD, (lx, ly, 0.03), (0.1, 0.1, 0.06))
# cat curled on the blanket: every part overlaps its neighbour so it reads as one animal
ball(CAT, (1.1, 1.55, 0.9), 0.27, 2, squash=0.7)
ball(CAT, (1.38, 1.7, 0.93), 0.17, 2)
for sx in (-1, 1):
    cyl(CAT, (1.38 + sx * 0.09 - 0.03 * 0, 1.7 - sx * 0.03, 1.1), 0.06, 0.12, 4, r2=0.01)
ball(CAT2, (1.38 + 0.152, 1.7 + 0.076, 0.92), 0.045, 0)
tail = [(0.88, 1.45, 0.82), (0.8, 1.62, 0.8), (0.9, 1.84, 0.79), (1.12, 1.94, 0.79), (1.3, 1.9, 0.79)]
for p0, p1, r0, r1 in zip(tail, tail[1:], (0.08, 0.075, 0.065, 0.055), (0.075, 0.065, 0.055, 0.04)):
    between(CAT, p0, p1, r0, r1, 6)
    ball(CAT, p1, r1, 1)
hitbox("cat", (1.1, 1.7, 0.9), (0.75, 0.8, 0.45), tap="sound meow; hold purr")
hitbox("bed", (1.75, 1.55, 0.5), (2.6, 1.7, 0.7), tap="hold creak")
# --- desk, monitor, lamp, chair
box(WOOD2, (-2.45, -0.25, 0.75), (1.1, 2.6, 0.08))
for (dx, dy) in [(-2.9, -1.4), (-2.9, 0.9), (-2.0, -1.4), (-2.0, 0.9)]:
    box(WOOD, (dx, dy, 0.36), (0.08, 0.08, 0.72))
box(DARK, (-2.78, -0.2, 1.22), (0.06, 1.05, 0.62)); box(SCREEN, (-2.74, -0.2, 1.22), (0.02, 0.93, 0.5))
box(DARK, (-2.75, -0.2, 0.88), (0.2, 0.2, 0.18)); box(DARK, (-2.75, -0.2, 0.81), (0.3, 0.4, 0.04))
box(KEYS, (-2.2, -0.2, 0.8), (0.3, 0.8, 0.03)); ball(KEYS, (-2.2, 0.45, 0.82), 0.05, 0, squash=0.6)
box(DARK, (-2.75, -1.15, 1.0), (0.18, 0.18, 0.4)); box(DARK, (-2.75, 0.75, 1.0), (0.18, 0.18, 0.4))
cyl(METAL, (-2.8, 0.85, 0.8), 0.14, 0.04, 8)
cyl(METAL, (-2.8, 0.85, 1.1), 0.02, 0.6, 5)
cyl(WARM, (-2.7, 0.85, 1.42), 0.07, 0.22, 8, r2=0.2, rot=(0, 0, 0))
cyl(WOOD, (-2.0, -1.2, 0.84), 0.07, 0.12, 8); box(WOOD, (-1.92, -1.2, 0.85), (0.02, 0.1, 0.06))
cyl(POT, (-2.3, -1.0, 0.85), 0.06, 0.1, 6)
for k in range(4):
    cyl(LEAF, (-2.3 + math.cos(k * 1.6) * 0.03, -1.0 + math.sin(k * 1.6) * 0.03, 0.98), 0.015, 0.14, 4, r2=0.04)
cyl(DARK, (-1.2, -0.2, 0.28), 0.04, 0.56, 6); cyl(DARK, (-1.2, -0.2, 0.55), 0.38, 0.08, 10)
box(DARK, (-0.88, -0.2, 0.85), (0.08, 0.7, 0.6))
for k in range(5):
    a = k * 1.26
    box(DARK, (-1.2 + math.cos(a) * 0.3, -0.2 + math.sin(a) * 0.3, 0.04), (0.28, 0.05, 0.05), (0, 0, a))
hitbox("monitor", (-2.75, -0.2, 1.1), (0.3, 1.1, 0.7), tap="sound chime", ambient="hum 0.3 5")
hitbox("lamp", (-2.7, 0.85, 1.2), (0.4, 0.4, 0.7), tap="sound pop")
hitbox("chair", (-1.2, -0.2, 0.5), (0.8, 0.8, 1.0), tap="hold creak")
# --- shelf and posters on the left wall
for z in (1.75, 2.25):
    box(WOOD2, (-2.9, -0.2, z), (0.25, 2.2, 0.05))
x = -1.2
for i in range(11):
    h, w = rng.uniform(0.2, 0.34), rng.uniform(0.05, 0.1)
    box(BOOKS[i % 6], (-2.9, x, 1.775 + h / 2), (0.18, w, h))
    x += w + 0.01  # books march along +y
box(POT, (-2.9, -1.2, 2.31 + 0.06), (0.14, 0.14, 0.12))
ball(LEAF, (-2.9, -1.2, 2.55), 0.14, 1)
for i in range(6):
    box(BOOKS[(i + 2) % 6], (-2.9, -0.9 + i * 0.1, 2.25 + 0.13), (0.16, 0.07, 0.26 - (i % 3) * 0.03))
for (py, pz, ph, pw, pm) in [(-1.95, 1.9, 0.9, 0.62, 0), (-1.95, 2.0, 0.6, 0.45, 1), (1.4, 2.0, 0.8, 0.55, 2), (0.45, 2.35, 0.5, 0.4, 3)]:
    box(POSTER[pm], (-2.97, py, pz), (0.03, pw, ph))
# --- string lights along the back wall
pts = []
for k in range(16):
    t = k / 15
    pts.append((-3.0 + 6.0 * t, 2.46, 3.0 - 0.38 * math.sin(math.pi * t)))
for k, (x, y, z) in enumerate(pts):
    ball(WARM if k % 2 else MOON, (x, y, z), 0.05, 0)
    if k:
        px_, py_, pz_ = pts[k - 1]
        box(DARK, ((x + px_) / 2, y, (z + pz_) / 2), (math.hypot(x - px_, z - pz_) + 0.01, 0.012, 0.012), (0, -math.atan2(z - pz_, x - px_), 0))
# --- rug, bean bag, plant
cyl(RUG, (0.4, -1.1, 0.012), 1.4, 0.024, 20); cyl(RUG2, (0.4, -1.1, 0.026), 0.95, 0.024, 20); cyl(RUG, (0.4, -1.1, 0.04), 0.45, 0.024, 16)
ball(BEAN, (2.1, -1.5, 0.35), 0.6, 2, squash=0.65, jitter=0.02, rng=rng)
ball(BEAN, (2.1, -1.5, 0.78), 0.3, 1, squash=0.6)
cyl(POT, (2.85, -0.4, 0.3), 0.2, 0.6, 8, r2=0.28)
for k in range(9):
    a = k * 0.7
    cyl(LEAF if k % 2 else LEAF2, (2.85 + math.cos(a) * 0.22, -0.4 + math.sin(a) * 0.22, 0.95 + (k % 3) * 0.1), 0.02, 0.7, 4, r2=0.22, rot=(math.sin(a) * 0.5, -math.cos(a) * 0.5, 0))
hitbox("beanbag", (2.1, -1.5, 0.5), (1.2, 1.2, 0.9), tap="sound pop")
# --- slippers and a stack of books by the bed
box(POSTER[0], (0.4, 0.2, 0.05), (0.14, 0.3, 0.08)); box(POSTER[0], (0.62, 0.25, 0.05), (0.14, 0.3, 0.08))
for i in range(4):
    box(BOOKS[i], (3.0 - 0.0, 0.5, 0.05 + i * 0.1), (0.4 - i * 0.03, 0.3, 0.09), (0, 0, i * 0.3))

music("lofi 0.5 11")
join_by_material()
export(os.path.join(out_dir(), "lofi-room.glb"))
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out_dir(), "lofi-room.blend"), compress=True)
