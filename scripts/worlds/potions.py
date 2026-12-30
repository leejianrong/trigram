"""Potion set: five glowing bottles. Liquid is emissive and opaque (no transparency, so it stays cheap and renders the same everywhere).
blender -b --python scripts/worlds/potions.py -- props"""
import math, os, random, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kit import *

PI = math.pi


def common():
    """Shared materials. Made per object because the scene (and its materials) is reset between objects."""
    global CORK, GLASS, WOODB, LABEL, INK
    CORK, GLASS, WOODB = mat("cork", "#b8845a"), mat("glass", "#c8dce8"), mat("base", "#6b4a32")
    LABEL, INK = mat("label", "#f2e6c8"), mat("ink", "#6a3a2a")


def base(r=0.6):
    cyl(WOODB, (0, 0, 0.05), r, 0.1, 10)


def liquid(name, color, glow):
    return mat(name, color, glow)


def round_flask():
    common()
    L = liquid("purple-potion", "#9a4ee0", "#8a3ee0")
    base(0.7)
    cyl(GLASS, (0, 0, 0.18), 0.4, 0.14, 12)
    ball(L, (0, 0, 0.75), 0.62, 2)
    cyl(GLASS, (0, 0, 1.55), 0.2, 0.7, 10, r2=0.17)
    cyl(GLASS, (0, 0, 1.93), 0.26, 0.08, 10)
    cyl(CORK, (0, 0, 2.05), 0.17, 0.2, 8, r2=0.2)
    box(LABEL, (0, -0.58, 0.8), (0.4, 0.03, 0.34), (0, 0, 0)); ball(INK, (0, -0.6, 0.8), 0.07, 0)
    for k in range(5):
        a = k * 1.3
        ball(L, (math.cos(a) * 0.35, math.sin(a) * 0.35, 2.4 + k * 0.18), 0.05 + 0.01 * (k % 3), 1)


def tall_vial():
    common()
    L = liquid("cyan-potion", "#2ed6e8", "#22c8e0")
    base(0.5)
    cyl(L, (0, 0, 0.75), 0.3, 1.3, 10, r2=0.3)
    cyl(GLASS, (0, 0, 1.55), 0.3, 0.3, 10, r2=0.17)
    cyl(GLASS, (0, 0, 1.9), 0.17, 0.4, 10)
    cyl(CORK, (0, 0, 2.15), 0.14, 0.2, 8, r2=0.17)
    box(LABEL, (0, -0.3, 0.75), (0.3, 0.02, 0.5)); box(mat("star", "#e8b030"), (0, -0.315, 0.8), (0.14, 0.01, 0.14), (0, 0, 0.4)); box(mat("star", "#e8b030"), (0, -0.315, 0.8), (0.14, 0.01, 0.14), (0, 0, 0.4 + PI / 4))
    cyl(mat("ring", "#d8b84a"), (0, 0, 1.72), 0.2, 0.06, 10)


def erlenmeyer():
    common()
    L = liquid("pink-potion", "#f060a8", "#e84898")
    base(0.8)
    cyl(L, (0, 0, 0.55), 0.7, 0.9, 12, r2=0.3)
    cyl(GLASS, (0, 0, 1.12), 0.3, 0.24, 12, r2=0.2)
    cyl(GLASS, (0, 0, 1.565), 0.2, 0.65, 10)
    cyl(GLASS, (0, 0, 1.93), 0.26, 0.08, 10)
    cyl(CORK, (0, 0, 2.07), 0.18, 0.2, 8, r2=0.21)
    box(LABEL, (0, -0.51, 0.55), (0.42, 0.02, 0.36), (-0.42, 0, 0)); ball(INK, (0, -0.53, 0.55), 0.06, 0)
    for k in range(4):
        ball(mat("bubble", "#ffd0e8", "#ffc0e0"), (0.3 * math.sin(k * 2), 0.25 * math.cos(k * 2), 2.5 + k * 0.2), 0.06, 1)


def square_gold():
    common()
    L = liquid("gold-potion", "#f4c030", "#e8b020")
    SEAL, WAX = mat("wax", "#c42a2a"), mat("gold", "#d8a830")
    base(0.7)
    box(L, (0, 0, 0.65), (0.8, 0.8, 1.1))
    for sx in (-0.4, 0.4):
        for sy in (-0.4, 0.4):
            box(GLASS, (sx, sy, 0.65), (0.04, 0.04, 1.14))
    box(GLASS, (0, 0, 0.1), (0.84, 0.84, 0.04)); box(GLASS, (0, 0, 1.2), (0.84, 0.84, 0.04))
    cyl(GLASS, (0, 0, 1.4), 0.3, 0.36, 8, r2=0.2)
    cyl(GLASS, (0, 0, 1.68), 0.17, 0.25, 8)
    cyl(CORK, (0, 0, 1.85), 0.15, 0.2, 8, r2=0.18)
    cyl(WAX, (0, 0, 1.9), 0.2, 0.26, 8, r2=0.17)
    for k, ln in enumerate([0.22, 0.14, 0.3]):
        a = k * 2.1
        box(WAX, (math.cos(a) * 0.2, math.sin(a) * 0.2, 1.88 - ln / 2), (0.07, 0.07, ln))
    box(LABEL, (0, -0.42, 0.65), (0.5, 0.02, 0.44)); cyl(WAX, (0, -0.44, 0.65), 0.1, 0.02, 8, rot=(PI / 2, 0, 0))


def mushroom_brew():
    common()
    L = liquid("green-potion", "#58e060", "#48d850")
    CAP, SPOT, STEM = mat("cap", "#d83a3a"), mat("spot", "#fff2e0"), mat("stem", "#f4ecd8")
    base(0.8)
    ball(L, (0, 0, 0.75), 0.7, 2, squash=0.9)
    cyl(GLASS, (0, 0, 0.15), 0.42, 0.12, 12)
    cyl(GLASS, (0, 0, 1.55), 0.24, 0.5, 10, r2=0.2)
    cyl(CORK, (0, 0, 1.9), 0.2, 0.22, 8, r2=0.23)
    cyl(STEM, (0, 0, 2.15), 0.09, 0.3, 6)
    ball(CAP, (0, 0, 2.38), 0.26, 1, squash=0.6)
    for k in range(5):
        a = k * 1.3
        ball(SPOT, (math.cos(a) * 0.15, math.sin(a) * 0.15, 2.5), 0.04, 0)
    for k in range(7):
        a = k * 0.9
        ball(mat("sparkle", "#d8ffd0", "#c8ffc0"), (math.cos(a) * 0.5, math.sin(a) * 0.5, 2.0 + k * 0.15), 0.04, 0)


if __name__ == "__main__":
    for n, fn in [("potion-purple-flask", round_flask), ("potion-cyan-vial", tall_vial), ("potion-pink-erlenmeyer", erlenmeyer), ("potion-gold-bottle", square_gold), ("potion-green-brew", mushroom_brew)]:
        make(n, fn, out_dir())
