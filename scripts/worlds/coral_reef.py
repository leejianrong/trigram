"""Coral reef: a floating seafloor disc with coral, kelp, a rock arch, a treasure chest, fish and a glowing jellyfish.
blender -b --python scripts/worlds/coral_reef.py -- worlds"""
import math, os, random, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
from kit import *

reset()
rng = random.Random(7)
SAND, SAND2 = mat("seabed", "#d9b274"), mat("seabed-shade", "#a07a4a")
ROCK, ROCK2 = mat("rock", "#4f6a86"), mat("rock-dark", "#38506a")
PINK, ORANGE, PURPLE, YELLOW = mat("coral-pink", "#ff5c8a"), mat("coral-orange", "#ff8a3a"), mat("coral-purple", "#9a4ee0"), mat("coral-yellow", "#ffd23a")
KELP, KELP2 = mat("kelp", "#2fa05a"), mat("kelp-light", "#69c46a")
FISH1, FISH2, FISHW = mat("fish-orange", "#ff7a2a"), mat("fish-blue", "#2a8cff"), mat("fish-stripe", "#fff4e0")
WOOD, GOLD = mat("wood", "#7a4a2a"), mat("gold", "#ffc83a", "#ffb02a")
JELLY, JELLY2 = mat("jelly", "#d46aff", "#b84cff"), mat("jelly-tentacle", "#e8a0ff", "#c070ff")
STAR = mat("starfish", "#ff6a3a")

R = 8.5
cap = cyl(SAND, (0, 0, -0.25), R, 0.5, 20)
for v in cap.data.vertices:
    a = math.atan2(v.co.y, v.co.x)
    k = 1 + 0.06 * math.sin(a * 3 + 1) + 0.04 * math.sin(a * 5)
    v.co.x *= k; v.co.y *= k
cyl(SAND2, (0, 0, -0.85), R * 0.85, 0.7, 18, r2=R * 0.97, jitter=0.12, rng=rng)
cyl(ROCK, (0, 0, -3.6), R * 0.18, 5.0, 12, r2=R * 0.84, jitter=0.4, rng=rng)
cyl(ROCK2, (1.0, 0.5, -6.4), 0.15, 3.2, 8, r2=R * 0.32, jitter=0.25, rng=rng)

def branch_coral(x, y, h, m):
    stem = [(x, y, 0.0), (x + rng.uniform(-0.1, 0.1), y + rng.uniform(-0.1, 0.1), h * 0.45)]
    between(m, stem[0], stem[1], 0.16, 0.12, 6)
    for k in range(4):
        a = k * 1.57 + rng.uniform(-0.3, 0.3)
        mid = (x + math.cos(a) * 0.35, y + math.sin(a) * 0.35, h * 0.45 + h * 0.2)
        top = (x + math.cos(a) * 0.55, y + math.sin(a) * 0.55, h)
        between(m, stem[1], mid, 0.1, 0.08, 5)
        between(m, mid, top, 0.08, 0.05, 5)
        ball(m, top, 0.07, 1)

def brain(x, y, r, m):
    ball(m, (x, y, 0.0), r, 2, squash=0.6, jitter=r * 0.06, rng=rng)

def tubes(x, y, m, m2):
    for k in range(6):
        a = rng.uniform(0, 6.28); d = rng.uniform(0, 0.4)
        px, py, h = x + math.cos(a) * d, y + math.sin(a) * d, rng.uniform(0.4, 0.9)
        cyl(m, (px, py, h / 2), 0.12, h, 7, r2=0.1)
        cyl(m2, (px, py, h + 0.01), 0.075, 0.04, 7)

def fan(x, y, h, m, yaw):
    between(m, (x, y, 0), (x, y, h * 0.35), 0.06, 0.05, 5)
    o = ball(m, (x, y, h * 0.65), h * 0.42, 1, squash=1.0, jitter=0.03, rng=rng)
    o.scale = (1, 0.1, 1.2); o.rotation_euler = (0, 0, yaw)

_kelp_n = 0
def kelp(x, y, h):
    global _kelp_n
    _kelp_n += 1
    with animated("kelp-%d" % _kelp_n, (x, y, 0.0), "sway y 6 %d" % (5 + _kelp_n % 4)):
        p = (x, y, 0.0)
        for i in range(1, 6):
            q = (x + math.sin(i * 0.9 + x) * 0.25, y + math.cos(i * 0.7 + y) * 0.2, h * i / 5)
            between(KELP if i % 2 else KELP2, p, q, 0.13 * (1 - i / 7), 0.13 * (1 - (i + 1) / 7), 5)
            p = q
        ball(KELP2, p, 0.09, 1)

# placement, keeping the +x/-y front low
corals = [("b", -4.2, 2.5, 1.7, PINK), ("b", -1.0, 4.4, 1.4, ORANGE), ("b", -5.6, -1.0, 1.5, PURPLE), ("b", 2.2, 5.0, 1.3, PINK),
          ("b", -2.6, 0.2, 1.0, YELLOW), ("b", 4.8, 3.2, 1.2, ORANGE), ("b", 1.0, 2.2, 0.8, PURPLE),
          ("b", -3.0, -3.2, 0.9, PINK), ("b", 1.8, -2.0, 0.8, YELLOW), ("b", 4.6, -1.8, 0.9, PURPLE), ("b", -5.2, -3.4, 1.1, ORANGE), ("b", 0.2, -4.6, 0.7, ORANGE), ("b", 3.0, -5.2, 0.8, PINK)]
for _, x, y, h, m in corals:
    branch_coral(x, y, h, m)
for x, y, r, m in ((-2.8, -2.6, 0.7, ORANGE), (0.6, 0.0, 0.55, PINK), (3.4, -0.4, 0.5, YELLOW), (-6.1, 2.6, 0.9, PURPLE), (5.3, -3.0, 0.45, PINK), (-0.2, -3.6, 0.45, PURPLE), (-4.4, -2.2, 0.55, PINK), (2.0, -4.4, 0.6, ORANGE), (-1.8, -1.2, 0.5, YELLOW)):
    brain(x, y, r, m)
tubes(-3.6, -4.2, YELLOW, ROCK2); tubes(2.6, -3.6, PURPLE, YELLOW); tubes(-1.2, 1.6, ORANGE, ROCK2)
for x, y, h, m, yaw in ((-5.0, 0.8, 1.6, PINK, 0.4), (0.2, 5.7, 1.5, ORANGE, 0.1), (3.6, 4.4, 1.2, PURPLE, 1.2), (-3.0, 5.0, 1.3, YELLOW, 2.0)):
    fan(x, y, h, m, yaw)
for x, y, h in ((-6.4, -3.0, 3.6), (-5.2, 4.2, 3.2), (-7.2, 1.2, 2.8), (-2.2, 6.6, 3.0), (0.8, 6.6, 2.6), (3.4, 6.2, 2.9), (5.4, 5.2, 2.5)):
    kelp(x, y, h)

# rock arch at the back, chest in front of it
AX, AY = 1.0, 3.4
for s in (-1.4, 1.4):
    cyl(ROCK, (AX + s, AY, 1.2), 0.9, 2.4, 7, r2=0.6, jitter=0.1, rng=rng)
ball(ROCK2, (AX, AY, 2.6), 1.0, 2, squash=0.55, jitter=0.08, rng=rng).scale = (1.9, 0.9, 0.55)
for x, y, r in ((-6.6, -1.8, 0.8), (6.0, -0.6, 0.7), (-0.8, -5.8, 0.6), (4.4, -4.6, 0.5)):
    ball(ROCK, (x, y, 0.1), r, 1, squash=0.7, jitter=0.1, rng=rng)

hitbox("arch", (AX, AY, 1.6), (4.2, 1.8, 3.2), tap="sound thud")
CX, CY = 3.6, 1.4  # treasure chest, lid towards -y
hitbox("chest", (CX, CY, 0.4), (1.3, 1.0, 0.8), tap="sound chime", ambient="bubbles 0.5 8")
box(WOOD, (CX, CY, 0.3), (1.0, 0.65, 0.6), (0, 0, 0.25))
box(WOOD, (CX, CY, 0.68), (1.04, 0.69, 0.16), (0, 0, 0.25))
box(GOLD, (CX - 0.05, CY - 0.1, 0.62), (0.7, 0.4, 0.12), (0, 0, 0.25))
for k in range(5):
    ball(GOLD, (CX + 0.5 + k * 0.12, CY - 0.7 - 0.1 * k, 0.07), 0.08, 0)
for k in range(5):
    a = k * 2 * math.pi / 5 + 0.3
    p0 = (-1.8, -1.8, 0.12)
    between(STAR, p0, (p0[0] + math.cos(a) * 0.5, p0[1] + math.sin(a) * 0.5, 0.06), 0.1, 0.03, 4)

# fish schools, swimming round a ring
_fish_n = 0


def fish(x, y, z, yaw, body, big=1.0):
    dx, dy = math.cos(yaw), math.sin(yaw)
    global _fish_n
    _fish_n += 1
    with animated("fish-%d" % _fish_n, (x, y, z), "bob z 0.15 %d; sway z 9 %d" % (3 + _fish_n % 3, 2 + _fish_n % 3), "sound bloop; hop"):
        o = ball(body, (x, y, z), 0.2 * big, 1); o.scale = (1.7, 0.6, 0.9); o.rotation_euler = (0, 0, yaw)
        cyl(body, (x - dx * 0.42 * big, y - dy * 0.42 * big, z), 0.16 * big, 0.2 * big, 3, r2=0.02, rot=(0, math.pi / 2, yaw))
        ball(FISHW, (x + dx * 0.08 * big, y + dy * 0.08 * big, z + 0.02), 0.07 * big, 0)

for k in range(11):
    a = k * 0.57
    d = 3.8 + 0.4 * math.sin(k * 2)
    x, y = d * math.cos(a) - 0.5, d * math.sin(a) + 0.5
    fish(x, y, 2.4 + 0.35 * math.sin(k * 1.7), a + math.pi / 2, FISH1 if k % 2 else FISH2)
fish(-4.5, -3.8, 3.6, 0.5, FISH2, 2.0)

# jellyfish
JX, JY, JZ = -2.4, 1.8, 4.3
with animated("jellyfish", (JX, JY, JZ), "bob z 0.4 5; sway x 4 6", "sound chime; pulse", ambient="hum 0.25 6"):
    ball(JELLY, (JX, JY, JZ), 0.8, 2, squash=0.65)
    for k in range(7):
        a = k * 2 * math.pi / 7
        p0 = (JX + math.cos(a) * 0.45, JY + math.sin(a) * 0.45, JZ - 0.1)
        between(JELLY2, p0, (p0[0] + math.cos(a) * 0.15, p0[1] + math.sin(a) * 0.15, JZ - 1.4), 0.04, 0.02, 4)

# the swell, felt everywhere
hitbox("swell", (0, 0, 3), (16, 16, 6), ambient="waves 0.4 25")
# bubbles: drifting through the water, and a column from the chest
emitter("bubbles", (0, 0, 3.5), (15, 15, 6), "bubble 3 10 0.6 0.1 0.2")
emitter("chest-bubbles", (CX, CY, 2.2), (0.3, 0.3, 4), "bubble 2 6 0.7 0.08 0.1", "puff 10")

music("piano 0.5 5")
join_by_material()
export(os.path.join(out_dir(), "coral-reef.glb"))
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out_dir(), "coral-reef.blend"), compress=True)
