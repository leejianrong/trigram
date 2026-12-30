"""Food set: ramen bowl, nigiri plate, dumpling basket. blender -b --python scripts/worlds/food.py -- props"""
import math, os, random, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kit import *

PI = math.pi


def ramen():
    rng = random.Random(3)
    WHITE, RED, BROTH, NOODLE = mat("porcelain", "#f4f1ea"), mat("band", "#c4372c"), mat("broth", "#d98a3a"), mat("noodle", "#f0cf72")
    EGG, YOLK, NORI, PORK, CAKE, PINK = mat("egg", "#f7f3e8"), mat("yolk", "#f2a22a"), mat("nori", "#1f3a2e"), mat("pork", "#b8765a"), mat("cake", "#fff6ee"), mat("swirl", "#f08aa6")
    ONION, WOOD, CORN = mat("onion", "#5cc16a"), mat("chopstick", "#b98a5a"), mat("corn", "#f6d23a")
    cyl(WHITE, (0, 0, 0.06), 0.34, 0.12, 14)
    cyl(WHITE, (0, 0, 0.45), 0.4, 0.72, 16, r2=0.95)
    cyl(RED, (0, 0, 0.5), 0.84, 0.1, 16, r2=0.87)
    cyl(RED, (0, 0, 0.74), 0.92, 0.06, 16, r2=0.94)
    cyl(BROTH, (0, 0, 0.78), 0.9, 0.04, 16)
    for k in range(26):  # noodles: short bent segments piled up
        a = rng.uniform(0, 2 * PI); d = rng.uniform(0.05, 0.6)
        box(NOODLE, (math.cos(a) * d, math.sin(a) * d, 0.82 + rng.uniform(0, 0.06)), (0.34, 0.035, 0.035), (0, 0, rng.uniform(0, PI)))
    for (x, y, r) in [(-0.35, -0.15, 0.0), (-0.25, 0.2, 0.5)]:  # chashu
        cyl(PORK, (x, y, 0.84), 0.26, 0.05, 10)
        cyl(mat("pork-edge", "#e0b29a"), (x, y, 0.865), 0.2, 0.02, 10)
    for dy in (-0.17, 0.17):  # halved egg
        ball(EGG, (0.3, dy, 0.88), 0.2, 1, squash=0.7); ball(YOLK, (0.3, dy - 0.0, 0.97), 0.1, 1, squash=0.7)
    box(NORI, (0.0, 0.45, 1.05), (0.5, 0.02, 0.5), (0.0, 0.0, 0.0))
    for k in range(2):
        cyl(CAKE, (-0.05 + k * 0.18, -0.38, 0.86 + k * 0.01), 0.14, 0.04, 10, rot=(0.2, 0, 0)); cyl(PINK, (-0.05 + k * 0.18, -0.38, 0.9 + k * 0.01), 0.07, 0.01, 6, rot=(0.2, 0, 0))
    for k in range(14):
        a = rng.uniform(0, 2 * PI); d = rng.uniform(0.15, 0.55)
        cyl(ONION, (math.cos(a) * d, math.sin(a) * d, 0.9), 0.04, 0.03, 6)
    for k in range(4):
        cyl(CORN, (0.52 + 0.0 + k * 0.03, 0.2 + k * 0.05, 0.88), 0.03, 0.03, 5)
    for sy in (-0.06, 0.06):  # chopsticks across the rim
        box(WOOD, (0.55, 0.0 + sy * 2, 1.0), (1.3, 0.035, 0.035), (0, -0.08, 0.5 + sy))


def nigiri():
    PLATE, RICE, SALMON, TUNA, TAMAGO = mat("slate", "#2c2f3a"), mat("rice", "#faf8f2"), mat("salmon", "#f2784a"), mat("tuna", "#c42a3a"), mat("tamago", "#f4cc4a")
    FAT, NORI, SHRIMP, AVO = mat("fat", "#fff3e8"), mat("nori", "#1f3a2e"), mat("shrimp", "#f6a08a"), mat("avocado", "#7cc060")
    WASABI, GINGER, DISH, SOY, WOOD = mat("wasabi", "#7fc34a"), mat("ginger", "#f4a6b4"), mat("dish", "#e8e4dc"), mat("soy", "#2a1810"), mat("chopstick", "#b98a5a")
    box(PLATE, (0, 0, 0.05), (2.6, 1.3, 0.1))
    box(PLATE, (0, 0, 0.12), (2.5, 1.2, 0.06))
    tops = [(SALMON, FAT), (TUNA, None), (TAMAGO, NORI), (SHRIMP, FAT), (AVO, None)]
    for i, (top, extra) in enumerate(tops):
        x = -1.0 + i * 0.5
        box(RICE, (x, -0.1, 0.3), (0.36, 0.7, 0.26))
        box(top, (x, -0.1, 0.49), (0.4, 0.78, 0.14))
        if extra is FAT:
            for s in (-0.14, 0.0, 0.14):
                box(FAT, (x + s, -0.1, 0.565), (0.04, 0.78, 0.02), (0, 0, 0.0))
        if extra is NORI:
            box(NORI, (x, -0.1, 0.5), (0.43, 0.12, 0.16))
    cyl(DISH, (0.2, 0.42, 0.18), 0.2, 0.08, 10, r2=0.26); cyl(SOY, (0.2, 0.42, 0.225), 0.2, 0.02, 10)
    ball(WASABI, (-0.9, 0.42, 0.22), 0.14, 1, squash=0.8)
    for k in range(5):
        box(GINGER, (-0.55 + k * 0.05, 0.4 + 0.0, 0.2 + k * 0.01), (0.2, 0.15, 0.025), (0, 0, k * 0.5))
    for sy in (0.0, 0.1):
        box(WOOD, (0.95, 0.38 + sy, 0.18), (1.1, 0.03, 0.03), (0, 0, 0.12 - sy))


def dumplings():
    BAM, BAM2, DOUGH, DARK, LEAF, SAUCE, DISH = mat("bamboo", "#d8b068"), mat("bamboo-dark", "#a8843e"), mat("dough", "#f8efe0"), mat("dip", "#3a1a10"), mat("leaf", "#4aa860"), mat("chili", "#d83a2a"), mat("dish", "#e8e4dc")
    cyl(BAM, (0, 0, 0.3), 1.0, 0.6, 18)
    cyl(BAM2, (0, 0, 0.18), 1.02, 0.06, 18); cyl(BAM2, (0, 0, 0.42), 1.02, 0.06, 18); cyl(BAM2, (0, 0, 0.58), 1.03, 0.07, 18)
    cyl(LEAF, (0, 0, 0.62), 0.9, 0.03, 16)
    for k in range(5):
        a = k * 2 * PI / 5 + 0.3; r = 0.42 if k < 4 else 0.0
        x, y = (math.cos(a) * 0.45, math.sin(a) * 0.45) if k < 4 else (0, 0)
        ball(DOUGH, (x, y, 0.76), 0.28, 1, squash=0.7)
        box(DOUGH, (x, y, 0.93), (0.3, 0.04, 0.05), (0, 0, a))
    cyl(DISH, (1.5, 0.0, 0.07), 0.3, 0.14, 12, r2=0.38); cyl(DARK, (1.5, 0.0, 0.14), 0.32, 0.02, 12); ball(SAUCE, (1.5, 0.05, 0.16), 0.05, 0)
    for sy in (-0.05, 0.05):
        box(mat("chopstick", "#b98a5a"), (1.15, 0.0 + sy, 0.12), (1.0, 0.03, 0.03), (0, 0, 0.1))


if __name__ == "__main__":
    for n, fn in [("food-ramen", ramen), ("food-nigiri", nigiri), ("food-dumplings", dumplings)]:
        make(n, fn, out_dir())
