"""Succulent set: echeveria, barrel cactus, snake plant, jade plant. blender -b --python scripts/worlds/succulents.py -- props"""
import math, os, random, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kit import *

PI = math.pi
SOIL = lambda: mat("soil", "#3b2a22")


def pot(color_name, color, r=0.62, h=0.7, rim=True):
    M = mat(color_name, color)
    cyl(M, (0, 0, h / 2), r * 0.72, h, 14, r2=r)
    if rim:
        cyl(M, (0, 0, h + 0.03), r * 1.06, 0.08, 14)
    cyl(SOIL(), (0, 0, h + 0.04), r * 0.95, 0.04, 14)
    return h + 0.06


def leaf(m, tip, base, tilt, ang, length, width):
    """A tapering leaf from `base`, leaning out by `tilt` radians from vertical towards angle `ang`."""
    x, y, z = base
    end = (x + math.cos(ang) * math.sin(tilt) * length, y + math.sin(ang) * math.sin(tilt) * length, z + math.cos(tilt) * length)
    between(m, base, end, width, width * 0.3, 5)
    ball(tip, end, width * 0.22, 0)


def echeveria():
    top = pot("terracotta", "#c8683a")
    G1, G2, TIP = mat("leaf-a", "#7fc2a0"), mat("leaf-b", "#5fae8a"), mat("tip", "#e87a9a")
    for ring, (n, tilt, ln, wd, z) in enumerate([(9, 1.25, 0.62, 0.17, 0.0), (8, 0.95, 0.58, 0.16, 0.06), (6, 0.6, 0.5, 0.15, 0.1), (5, 0.3, 0.38, 0.12, 0.13)]):
        for k in range(n):
            leaf(G1 if ring % 2 else G2, TIP, (0, 0, top + z), tilt, k * 2 * PI / n + ring * 0.4, ln, wd)
    ball(G1, (0, 0, top + 0.3), 0.1, 1)


def barrel():
    top = pot("white-glaze", "#f1eee8", r=0.6, h=0.55)
    CAC, SPINE, FLOWER = mat("cactus", "#4aa06a"), mat("spine", "#f4e8b0"), mat("flower", "#ee5c9a")
    cyl(CAC, (0, 0, top + 0.4), 0.6, 0.8, 10, r2=0.62)   # 10 flat faces read as ribs
    ball(CAC, (0, 0, top + 0.8), 0.62, 2, squash=0.55)
    for k in range(10):
        a = (k + 0.5) * 2 * PI / 10
        for j in range(3):
            ball(SPINE, (math.cos(a) * 0.66, math.sin(a) * 0.66, top + 0.2 + j * 0.25), 0.03, 0)
    for k in range(6):
        a = k * 2 * PI / 6
        between(FLOWER, (math.cos(a) * 0.05, math.sin(a) * 0.05, top + 1.08), (math.cos(a) * 0.2, math.sin(a) * 0.2, top + 1.3), 0.04, 0.09, 4)
    ball(mat("stamen", "#ffd23f"), (0, 0, top + 1.2), 0.06, 0)


def snake():
    top = pot("teal-glaze", "#2e8f94", r=0.6, h=0.75)
    A, B = mat("blade", "#2f7a52"), mat("blade-light", "#58a866")
    rng = random.Random(5)
    for k in range(9):
        a = k * 2 * PI / 9 + rng.uniform(-0.2, 0.2)
        d = rng.uniform(0.05, 0.3)
        ln, tilt = rng.uniform(1.1, 2.0), rng.uniform(0.05, 0.28)
        p0 = (math.cos(a) * d, math.sin(a) * d, top)
        p1 = (p0[0] + math.cos(a) * math.sin(tilt) * ln, p0[1] + math.sin(a) * math.sin(tilt) * ln, top + math.cos(tilt) * ln)
        between(A if k % 2 else B, p0, p1, 0.16, 0.02, 4)


def jade():
    top = pot("slate-bowl", "#5d6b86", r=0.75, h=0.5)
    TRUNK, L1, L2 = mat("trunk", "#8a6a4a"), mat("jade-leaf", "#3f9a58"), mat("jade-leaf2", "#6cc27a")
    fork = (0, 0, top + 0.85)
    between(TRUNK, (0, 0, top), fork, 0.14, 0.1, 6)
    for k, (a, tilt, ln) in enumerate([(0.3, 0.7, 0.62), (2.4, 0.8, 0.6), (4.4, 0.75, 0.55)]):
        end = (fork[0] + math.cos(a) * math.sin(tilt) * ln, fork[1] + math.sin(a) * math.sin(tilt) * ln, fork[2] + math.cos(tilt) * ln)
        between(TRUNK, fork, end, 0.08, 0.05, 5)
        rng = random.Random(k)
        for j in range(8):  # leaf cluster hugging the branch tip
            ball(L1 if j % 2 else L2, (end[0] + rng.uniform(-0.17, 0.17), end[1] + rng.uniform(-0.17, 0.17), end[2] + rng.uniform(-0.05, 0.2)), rng.uniform(0.11, 0.16), 1, squash=0.7)
    for j in range(6):
        a = j * 2 * PI / 6
        ball(L1 if j % 2 else L2, (math.cos(a) * 0.14, math.sin(a) * 0.14, fork[2] + 0.12 + (j % 2) * 0.08), 0.13, 1, squash=0.7)


if __name__ == "__main__":
    for n, fn in [("succulent-echeveria", echeveria), ("succulent-barrel-cactus", barrel), ("succulent-snake-plant", snake), ("succulent-jade", jade)]:
        make(n, fn, out_dir())
