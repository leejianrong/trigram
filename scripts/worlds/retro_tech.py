"""Retro tech set: handheld console, cassette, CRT television, rotary phone. blender -b --python scripts/worlds/retro_tech.py -- props"""
import math, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kit import *

PI = math.pi


def handheld():
    BODY, DARK, SCREEN, GLASS = mat("body", "#cfcac0"), mat("dark", "#2b2d3a"), mat("lcd", "#9bbc0f", "#8fb30a"), mat("bezel", "#5a5d70")
    PINK, BTN, STRIPE = mat("magenta", "#a8325a"), mat("btn", "#2a2a35"), mat("grille", "#9a968c")
    box(BODY, (0, 0, 0.8), (1.0, 0.18, 1.6))
    box(BODY, (0, 0.0, 0.1), (1.0, 0.18, 0.2))
    box(GLASS, (0, -0.095, 1.12), (0.86, 0.02, 0.62)); box(SCREEN, (0, -0.108, 1.14), (0.52, 0.02, 0.44))
    ball(PINK, (-0.31, -0.1, 1.38), 0.025, 0); ball(mat("led", "#ff5a4a", "#ff3a2a"), (-0.38, -0.1, 1.24), 0.018, 0)
    box(DARK, (-0.26, -0.1, 0.5), (0.3, 0.04, 0.09)); box(DARK, (-0.26, -0.1, 0.5), (0.09, 0.04, 0.3))
    cyl(PINK, (0.18, -0.1, 0.38), 0.075, 0.05, 10, rot=(PI / 2, 0, 0)); cyl(PINK, (0.35, -0.1, 0.54), 0.075, 0.05, 10, rot=(PI / 2, 0, 0))
    for sx in (-0.12, 0.12):
        box(BTN, (sx, -0.1, 0.2), (0.17, 0.03, 0.045), (0, -0.4, 0))
    for k in range(5):
        box(STRIPE, (0.32, -0.095, 0.08 + k * 0.05), (0.26, 0.012, 0.015), (0, 0.5, 0))


def cassette():
    SHELL, LABEL, TAPE, REEL = mat("shell", "#3a3f58"), mat("label", "#f2e6c8"), mat("tape", "#3b2418"), mat("reel", "#e8e8e8")
    RED, SCREW, WIN = mat("stripe", "#e4572e"), mat("screw", "#9a9aa8"), mat("window", "#161622")
    box(SHELL, (0, 0, 0.55), (1.6, 0.14, 1.0))
    box(LABEL, (0, -0.075, 0.74), (1.4, 0.015, 0.5)); box(RED, (0, -0.085, 0.86), (1.4, 0.015, 0.1)); box(RED, (0, -0.085, 0.78), (1.4, 0.015, 0.04))
    box(WIN, (0, -0.078, 0.5), (0.8, 0.014, 0.2))
    for sx in (-1, 1):
        cyl(TAPE, (sx * 0.28, -0.09, 0.5), 0.17, 0.02, 12, rot=(PI / 2, 0, 0)); cyl(REEL, (sx * 0.28, -0.1, 0.5), 0.085, 0.025, 6, rot=(PI / 2, 0, 0))
    box(SHELL, (0, -0.075, 0.2), (1.0, 0.015, 0.22)); box(WIN, (0, -0.085, 0.17), (0.52, 0.01, 0.05))
    for sx in (-0.38, 0.38):
        cyl(SCREW, (sx, -0.085, 0.2), 0.025, 0.012, 6, rot=(PI / 2, 0, 0))
    for sx in (-0.72, 0.72):
        for sz in (0.1, 1.0):
            cyl(SCREW, (sx, -0.078, sz), 0.022, 0.01, 6, rot=(PI / 2, 0, 0))
    box(SHELL, (0, 0, 0.03), (1.0, 0.14, 0.06))


def crt():
    CASE, SIDE, SCREEN, BEZEL = mat("case", "#6a5a48"), mat("wood", "#8a5a3a"), mat("screen", "#5fb8c8", "#58a8b8"), mat("bezel", "#1e1e26")
    KNOB, METAL, GRILLE = mat("knob", "#d8d0c0"), mat("metal", "#a0a4b0"), mat("grille", "#2e2a26")
    box(CASE, (0, 0, 0.75), (1.7, 1.25, 1.2))
    for (dy, sx, sz, dep) in [(0.75, 1.45, 1.0, 0.3), (1.0, 1.1, 0.8, 0.25), (1.22, 0.7, 0.55, 0.22)]:
        box(CASE, (0, dy, 0.75), (sx, dep, sz))
    box(BEZEL, (-0.18, -0.64, 0.8), (1.1, 0.06, 0.92)); box(SCREEN, (-0.18, -0.68, 0.8), (0.92, 0.03, 0.76))
    cyl(KNOB, (0.62, -0.64, 1.06), 0.075, 0.07, 8, rot=(PI / 2, 0, 0)); cyl(KNOB, (0.62, -0.64, 0.82), 0.075, 0.07, 8, rot=(PI / 2, 0, 0))
    for k in range(6):
        box(GRILLE, (0.62, -0.63, 0.5 - k * 0.04), (0.2, 0.02, 0.018))
    box(SIDE, (0, 0, 0.1), (1.6, 1.15, 0.2))
    for sx in (-0.75, 0.75):
        for sy in (-0.45, 0.45):
            cyl(BEZEL, (sx, sy, 0.02), 0.05, 0.1, 6)
    cyl(METAL, (0, 0.2, 1.38), 0.12, 0.1, 8)
    for s in (-1, 1):
        cyl(METAL, (s * 0.38, 0.2, 1.85), 0.015, 0.95, 5, rot=(0, s * 0.62, 0))


def phone():
    RED, DARK, DIAL, HOLE = mat("red", "#c42a2a"), mat("dark", "#22222c"), mat("dial", "#e8e4d8"), mat("hole", "#1a1a22")
    CORD = mat("cord", "#161620")
    box(RED, (0, 0, 0.2), (1.5, 1.2, 0.4)); box(RED, (0, -0.05, 0.42), (1.2, 0.95, 0.1))
    cyl(DARK, (0, -0.1, 0.5), 0.45, 0.06, 14); cyl(DIAL, (0, -0.1, 0.54), 0.4, 0.03, 14)
    for k in range(10):
        a = math.radians(40 + k * 28)
        cyl(HOLE, (math.cos(a) * 0.28, -0.1 + math.sin(a) * 0.28, 0.57), 0.06, 0.02, 8)
    cyl(DARK, (0, -0.1, 0.58), 0.1, 0.03, 8)
    for sx in (-0.5, 0.5):
        box(DARK, (sx, 0.18, 0.55), (0.12, 0.3, 0.22))
    box(RED, (0, 0.18, 0.74), (1.65, 0.24, 0.13))
    for sx in (-0.78, 0.78):
        cyl(RED, (sx, 0.18, 0.66), 0.17, 0.22, 8, r2=0.13)
    box(CORD, (0.0, 0.62, 0.12), (0.5, 0.06, 0.06))
    ball(CORD, (0.28, 0.62, 0.12), 0.05, 0)

if __name__ == "__main__":
    out = out_dir()
    for n, fn in [("retro-handheld", handheld), ("retro-cassette", cassette), ("retro-crt-tv", crt), ("retro-rotary-phone", phone)]:
        make(n, fn, out)
