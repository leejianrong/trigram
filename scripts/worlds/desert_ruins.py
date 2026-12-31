"""Desert ruins at golden hour: a floating dune disc with a stepped temple, broken colonnade, sun gate, obelisk and an oasis.
blender -b --python scripts/worlds/desert_ruins.py -- worlds"""
import math, os, random, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
from kit import *

reset()
rng = random.Random(41)
SAND, DUNE, SHADE = mat("sand", "#e8bd74"), mat("dune", "#f2d08e"), mat("sand-shade", "#c6964f")
RUIN, RUIN2, DARK = mat("ruin", "#dcb98a"), mat("ruin-shade", "#b58a5c"), mat("ruin-dark", "#4f3428")
ROCK, ROCK2 = mat("rock", "#a56c4a"), mat("rock-dark", "#74452f")
SUN = mat("sun", "#ffd27a", "#ffc860")
GOLD = mat("gold", "#f0b83a")
PALM, TRUNK, CACT = mat("palm", "#2f9a52"), mat("trunk", "#8a5a38"), mat("cactus", "#3f9a5a")
WATER, CLOTH = mat("oasis", "#2fc4c0", "#1d9e9e"), mat("banner", "#d8402f")

R = 9.0
cap = cyl(SAND, (0, 0, -0.25), R, 0.5, 20)
for v in cap.data.vertices:
    a = math.atan2(v.co.y, v.co.x)
    k = 1 + 0.06 * math.sin(a * 3 + 1) + 0.04 * math.sin(a * 5)
    v.co.x *= k; v.co.y *= k
cyl(SHADE, (0, 0, -0.85), R * 0.85, 0.7, 18, r2=R * 0.97, jitter=0.12, rng=rng)
cyl(ROCK, (0, 0, -3.6), R * 0.18, 5.0, 12, r2=R * 0.84, jitter=0.4, rng=rng)
cyl(ROCK2, (1.0, 0.5, -6.4), 0.15, 3.2, 8, r2=R * 0.32, jitter=0.25, rng=rng)
cyl(ROCK2, (-3.5, 2.5, -3.2), 0.1, 3.0, 7, r2=1.8, jitter=0.2, rng=rng)

# dunes (soft mounds ringing the edge, none on the camera side)
for i in range(9):
    a = rng.uniform(0, 6.28); d = rng.uniform(5.5, 8.2)
    if math.cos(a) - math.sin(a) > 0.9:
        continue
    ball(DUNE, (d * math.cos(a), d * math.sin(a), 0.0), rng.uniform(1.0, 1.9), 1, squash=0.3)

# the sun, low behind the ruins
ball(SUN, (-9.5, 8.5, 5.2), 2.0, 2)

# --- stepped temple at (-1.5, 2.0)
CX, CY = -1.5, 2.0
half = [3.5, 2.8, 2.1, 1.4]
for j, hf in enumerate(half):
    box(RUIN if j % 2 == 0 else RUIN2, (CX, CY, 0.8 * j + 0.4), (hf * 2, hf * 2, 0.8))
    box(DARK, (CX, CY - hf - 0.01, 0.8 * j + 0.08), (hf * 2 + 0.04, 0.04, 0.16))  # plinth line
    # stairs: one block per level in front of its face
    box(RUIN2 if j % 2 == 0 else RUIN, (CX, CY - hf - 0.3, 0.4 * (j + 1)), (1.4, 0.6, 0.8 * (j + 1)))
box(RUIN, (CX, CY, 3.2 + 0.5), (1.6, 1.6, 1.0))               # shrine
box(DARK, (CX, CY - 0.81, 3.2 + 0.4), (0.6, 0.06, 0.8))        # doorway
box(RUIN2, (CX, CY, 3.2 + 1.08), (1.9, 1.9, 0.16))             # roof slab
cyl(TRUNK, (CX, CY, 4.9), 0.04, 1.2, 5)
with animated("banner", (CX, CY, 5.25), "sway z 10 3", "sound whoosh; pulse"):
    box(CLOTH, (CX + 0.32, CY, 5.25), (0.6, 0.04, 0.34))           # banner

hitbox("temple", (CX, CY, 2.2), (7.0, 7.0, 4.4), tap="sound bell", near="chime 4")
# --- broken colonnade along y=-4.6 (cols at x = -7..2)
def column(x, y, h, broken=False):
    cyl(RUIN, (x, y, 0.1), 0.5, 0.2, 8)
    cyl(RUIN, (x, y, 0.2 + h / 2), 0.34, h, 8, r2=0.3)
    if not broken:
        box(RUIN2, (x, y, 0.2 + h + 0.1), (0.8, 0.8, 0.2))
    else:
        ball(RUIN, (x + 0.1, y, 0.2 + h), 0.3, 1, squash=0.5, jitter=0.08, rng=rng)

cols = [-7, -5.2, -3.4, -1.6, 0.2, 2.0]
heights = [2.6, 2.6, 1.4, 2.6, 0.9, 2.6]
for x, h in zip(cols, heights):
    column(x, -4.6, h, broken=h < 2)
box(RUIN2, (-6.1, -4.6, 2.9 + 0.2), (2.0, 0.7, 0.4))      # lintels over intact pairs
box(RUIN2, (-2.5, -4.6, 2.9 + 0.2), (2.0, 0.7, 0.4))
cyl(RUIN2, (-2.6, -3.9, 0.28), 0.3, 0.5, 8, rot=(0, math.pi / 2, 0.3))  # fallen column drum

hitbox("colonnade", (-2.4, -4.6, 1.5), (9.6, 1.0, 3.0), tap="sound thud")
# --- sun gate at (5.2, 3.0)
GX, GY = 5.2, 3.2
for s in (-1.2, 1.2):
    box(RUIN, (GX, GY + s, 1.5), (0.8, 0.8, 3.0))
    box(RUIN2, (GX, GY + s, 0.1), (1.0, 1.0, 0.2))
box(RUIN2, (GX, GY, 3.2), (1.0, 3.6, 0.4))
cyl(GOLD, (GX - 0.52, GY, 3.8), 0.6, 0.12, 12, rot=(0, math.pi / 2, 0))  # gold disc on the lintel

hitbox("sun-gate", (GX, GY, 1.8), (1.2, 4.0, 3.6), tap="sound chime", ambient="hum 0.25 6")
# --- obelisk at (5.4, -1.2)
OX, OY = 5.4, -1.0
cyl(RUIN2, (OX, OY, 0.15), 0.7, 0.3, 4, rot=(0, 0, math.pi / 4))
cyl(RUIN, (OX, OY, 2.1), 0.5, 3.6, 4, r2=0.3, rot=(0, 0, math.pi / 4))
cyl(GOLD, (OX, OY, 4.12), 0.3, 0.45, 4, r2=0.02, rot=(0, 0, math.pi / 4))

hitbox("obelisk", (OX, OY, 2.2), (1.0, 1.0, 4.4), tap="sound bell", ambient="hum 0.2 6")
# --- oasis at (-4.8, -0.8)... keep it clear of the front diagonal
PX, PY = -5.6, 0.6
cyl(WATER, (PX, PY, 0.04), 1.8, 0.08, 14)
for k in range(10):
    a = k * 0.63
    ball(RUIN2, (PX + math.cos(a) * 1.95, PY + math.sin(a) * 1.95, 0.1), rng.uniform(0.2, 0.32), 1, squash=0.7, jitter=0.03, rng=rng)

def palm(x, y, h, lean):
    pts = [(x + lean[0] * (t / 4) ** 2 * 1.4, y + lean[1] * (t / 4) ** 2 * 1.4, h * t / 4) for t in range(5)]
    for i in range(4):
        between(TRUNK, pts[i], pts[i + 1], 0.22 - 0.03 * i, 0.22 - 0.03 * (i + 1), 6)
    top = pts[-1]
    for k in range(7):
        a = k * 2 * math.pi / 7
        tip = (top[0] + math.cos(a) * 1.5, top[1] + math.sin(a) * 1.5, top[2] - 0.55)
        between(PALM, (top[0], top[1], top[2] + 0.05), tip, 0.28, 0.02, 3)
    ball(TRUNK, (top[0], top[1], top[2] - 0.05), 0.2, 1)

palm(PX + 1.3, PY + 1.5, 3.4, (0.4, 0.3))
palm(PX - 1.6, PY + 0.2, 2.8, (-0.5, 0.2))
palm(PX + 0.1, PY - 1.9, 2.4, (0.2, -0.4))
palm(7.0, 0.8, 2.8, (0.3, 0.5))

hitbox("oasis", (PX, PY, 0.1), (3.8, 3.8, 0.3), tap="sound bloop", ambient="river 0.25 6")
hitbox("desert-wind", (0, 0, 3), (14, 14, 6), ambient="wind 0.5 20")
# cacti
def cactus(x, y, h):
    cyl(CACT, (x, y, h / 2), 0.2, h, 6, r2=0.16)
    ball(CACT, (x, y, h), 0.17, 1)
    for s, hh in ((-1, 0.55), (1, 0.7)):
        between(CACT, (x, y, h * hh), (x + s * 0.4, y, h * hh), 0.1, 0.1, 5)
        between(CACT, (x + s * 0.4, y, h * hh), (x + s * 0.4, y, h * hh + 0.45), 0.1, 0.08, 5)
cactus(3.0, -6.2, 1.2); cactus(-7.6, -2.6, 1.0); cactus(1.6, 6.2, 1.4)

# rubble and fallen blocks
for i in range(16):
    a = rng.uniform(0, 6.28); d = rng.uniform(2.5, 7.8)
    x, y = d * math.cos(a), d * math.sin(a)
    if abs(x - CX) < 4.3 and abs(y - CY) < 4.3 or math.hypot(x - PX, y - PY) < 2.4 or x - y > 6.5:
        continue
    box(RUIN2 if i % 2 else RUIN, (x, y, 0.15), (rng.uniform(0.3, 0.7), rng.uniform(0.3, 0.7), 0.3), (0, 0, rng.uniform(0, 3)))

# floating blocks drifting above the temple
for x, y, z, s in ((-6.5, 6.0, 5.5, 0.9), (0.5, 7.0, 4.0, 0.6), (-8.0, 2.0, 3.6, 0.5), (3.0, 7.5, 6.2, 0.5)):
    with animated("float-%d" % int(x * 10), (x, y, z), "bob z 0.35 %d; sway z 12 %d" % (6 + int(s * 4), 9 + int(s * 5)), "sound thud; hop"):
        box(RUIN2, (x, y, z), (s, s, s * 0.8), (0.4, 0.3, rng.uniform(0, 3)))

music("marimba 0.5 41")
join_by_material()
export(os.path.join(out_dir(), "desert-ruins.glb"))
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out_dir(), "desert-ruins.blend"), compress=True)
