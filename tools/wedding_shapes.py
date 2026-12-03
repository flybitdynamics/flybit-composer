"""Flybit Composer - the "Wedding 3D" shape collection.

Ten simple three-dimensional wedding figures, drawn as lines in space and
filled with drones the same distance apart. Each one is stored in the library
with its colours (paint groups) and a slow full turn, so the audience sees
that it is three-dimensional.

    python tools/wedding_shapes.py            200 drones, 3.05 m apart
    python tools/wedding_shapes.py 300        another fleet size
    python tools/wedding_shapes.py 200 --preview out.png   picture only, nothing stored

Existing files of the collection are replaced; nothing else is touched.
"""
import json
import math
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "fx"))
import effects_library as FX  # noqa: E402

SOURCE = "Wedding 3D"
SPACING = 3.0           # metres between neighbours: the flights in and out keep the 2 m safety distance
CENTRE = 88.0           # stage altitude
TURN_SPEED = 4.5        # m/s of the outermost drone while the figure turns
TAU = 2 * math.pi


# ---------------------------------------------------------------- drawing
def circle(r, z=0.0, n=160, start=0.0):
    return [(r * math.cos(start + TAU * i / n), r * math.sin(start + TAU * i / n), z) for i in range(n + 1)]


def line(a, b, n=40):
    return [tuple(a[k] + (b[k] - a[k]) * i / n for k in range(3)) for i in range(n + 1)]


def smooth(points, per=24, closed=False):
    """A smooth curve through the given points (Catmull-Rom)."""
    P, out, n = list(points), [], len(points)
    get = (lambda i: P[i % n]) if closed else (lambda i: P[max(0, min(n - 1, i))])
    for i in range(n if closed else n - 1):
        p0, p1, p2, p3 = get(i - 1), get(i), get(i + 1), get(i + 2)
        for s in range(per):
            u = s / per
            u2, u3 = u * u, u * u * u
            out.append(tuple(0.5 * ((2 * p1[k]) + (-p0[k] + p2[k]) * u + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * u2
                                    + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * u3) for k in range(len(p1))))
    out.append(tuple(P[0] if closed else P[-1]))
    return out


def rx(pts, deg):
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    return [(p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c) for p in pts]


def ry(pts, deg):
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    return [(p[0] * c + p[2] * s, p[1], -p[0] * s + p[2] * c) for p in pts]


def rz(pts, deg):
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    return [(p[0] * c - p[1] * s, p[0] * s + p[1] * c, p[2]) for p in pts]


def move(pts, d):
    return [(p[0] + d[0], p[1] + d[1], p[2] + d[2]) for p in pts]


def grow(pts, f):
    return [(p[0] * f, p[1] * f, p[2] * f) for p in pts]


def heart(scale=1.0, n=200):
    """A heart facing the audience (in the y-z plane), about 1.9 wide."""
    out = []
    for i in range(n + 1):
        t = TAU * i / n
        out.append((0.0, scale * 16 * math.sin(t) ** 3 / 17, scale * (13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t)) / 17))
    return out


def lathe(profile, k, start=0.0):
    """Meridians of a turned form: profile is a list of (radius, height)."""
    return [[(r * math.cos(start + TAU * j / k), r * math.sin(start + TAU * j / k), z) for r, z in profile] for j in range(k)]


def look(effect, colors, blend="NORMAL", **params):
    return {"effect": effect, "params": {**FX.default_params(effect), **params}, "colors": colors,
            "fade_in": 1.5, "fade_out": 1.5, "enabled": True, "blend": blend}


def shimmer(colors, density=0.7, speed=0.6, floor=0.45):
    return [look("twinkle", colors, density=density, speed=speed, floor=floor, sharpness=2.0)]


# ---------------------------------------------------------------- the ten figures
# 200 drones three metres apart are 600 m of line: every figure is drawn densely enough to hold that in about 50 m.
def rings():
    t = 0.13                                               # half the thickness of a band

    def band(tilt, centre):
        out = []
        for dr, dx in ((t, t), (t, -t), (-t, t), (-t, -t)):
            c = move(ry(circle(1.0 + dr), 90), (dx, 0, 0))            # a circle facing the audience
            out.append(move(ry(c, tilt), centre))
        return out
    a, b = band(22, (0, -0.52, 0)), band(-52, (0, 0.52, 0))
    top = (1.13 * math.sin(math.radians(22)), -0.52, 1.13 * math.cos(math.radians(22)))
    gem = [(top[0] + 0.24 * math.cos(TAU * i / 6), top[1] + 0.24 * math.sin(TAU * i / 6), top[2] + 0.36) for i in range(6)] + [(top[0], top[1], top[2] + 0.2), (top[0], top[1], top[2] + 0.56)]
    return {"name": "Wedding Rings", "curves": [("Gold ring", c) for c in a] + [("Rose gold ring", c) for c in b], "anchors": [("Diamond", p) for p in gem],
            "looks": {"Gold ring": shimmer(["#a86a00", "#ffc233", "#fff3c4"]), "Rose gold ring": shimmer(["#a8433a", "#ff8f7a", "#ffe1d6"]),
                      "Diamond": [look("sparkle", ["#7fd6ff", "#ffffff"], density=0.35, speed=1.4, floor=0.55)]}}


def heart3d():
    depth, curves = 0.75, []
    for x, group in ((0, "Heart"), (-0.25, "Rose layer"), (0.25, "Rose layer"), (-0.5, "Pink layer"), (0.5, "Pink layer"), (-0.68, "Blush layer"), (0.68, "Blush layer")):
        f = math.sqrt(1 - (x / depth) ** 2)
        curves.append((group, move(heart(f), (x, 0, 0.1 * (1 - f)))))
    return {"name": "Heart of Love", "curves": curves,
            "looks": {"Heart": [look("heartbeat", ["#5a0010", "#ff1238"], speed=0.7, floor=0.45)], "Rose layer": [look("solid", ["#ff2a6a"])],
                      "Pink layer": [look("solid", ["#ff6fa3"])], "Blush layer": shimmer(["#ff9fc0", "#ffe3ec", "#ffffff"], floor=0.6)}}


def diamond():
    def ring(r, z, off):
        return [(r * math.cos(TAU * (i + off) / 8), r * math.sin(TAU * (i + off) / 8), z) for i in range(8)]
    table, girdle, lower, culet = ring(0.56, 0.44, 0), ring(1.0, 0.0, 0.5), ring(0.52, -0.62, 0), (0, 0, -1.25)
    curves = []
    for i in range(8):
        curves += [("Table", line(table[i], table[(i + 1) % 8])), ("Girdle", line(girdle[i], girdle[(i + 1) % 8])), ("Pavilion", line(lower[i], lower[(i + 1) % 8]))]
        curves += [("Crown", line(table[i], girdle[i])), ("Crown", line(table[i], girdle[(i - 1) % 8]))]
        curves += [("Pavilion", line(girdle[i], lower[i])), ("Pavilion", line(girdle[i], lower[(i + 1) % 8]))]
        if i % 2 == 0:
            curves.append(("Pavilion", line(lower[i], culet)))
    return {"name": "Diamond", "curves": curves, "anchors": [("Pavilion", culet)],
            "looks": {"Table": [look("sparkle", ["#bfeaff", "#ffffff"], density=0.3, speed=1.2, floor=0.6)], "Girdle": [look("solid", ["#ffffff"])],
                      "Crown": shimmer(["#3aa0ff", "#9fe3ff", "#ffffff"], floor=0.5), "Pavilion": [look("gradient", ["#8a5cff", "#38c6ff", "#d9f6ff"], direction="b2t")]}}


def cake():
    curves, z = [], 0.0
    for r, group in ((1.0, "Bottom tier"), (0.69, "Middle tier"), (0.4, "Top tier")):
        curves += [(group, circle(r, z)), (group, circle(r, z + 0.26)), ("Icing", circle(r, z + 0.52))]
        z += 0.52
    topper = move(heart(0.3), (0, 0, z + 0.4))
    return {"name": "Wedding Cake", "curves": curves + [("Heart topper", topper)],
            "looks": {"Bottom tier": [look("solid", ["#ff5f9e"])], "Middle tier": [look("solid", ["#ffa9cc"])], "Top tier": [look("solid", ["#c39bff"])],
                      "Icing": shimmer(["#ffd98a", "#fff4d6", "#ffffff"], floor=0.6), "Heart topper": [look("heartbeat", ["#7a0018", "#ff1a3c"], speed=0.7, floor=0.5)]}}


def kalash():
    profile = smooth([(0.42, -1.0), (0.38, -0.9), (0.8, -0.62), (1.0, -0.25), (0.82, 0.12), (0.47, 0.38), (0.45, 0.5), (0.66, 0.62)], 20)
    curves = [("Kalash", m) for m in lathe(profile, 8)]
    curves += [("Kalash", circle(0.42, -1.0)), ("Sacred band", circle(1.0, -0.25)), ("Kalash", circle(0.46, 0.44)), ("Rim", circle(0.66, 0.62))]
    nut = circle(0.36)
    curves += [("Coconut", move(ry(nut, 90), (0, 0, 1.0))), ("Coconut", move(rz(ry(nut, 90), 90), (0, 0, 1.0)))]
    for j in range(5):
        leaf = smooth([(0.52, 0, 0.66), (0.8, 0, 0.92), (1.02, 0, 1.0), (1.2, 0, 0.92)], 16)
        curves.append(("Mango leaves", rz(leaf, 36 + 72 * j)))
    return {"name": "Kalash", "curves": curves, "anchors": [("Coconut", (0, 0, 1.5))],
            "looks": {"Kalash": [look("gradient", ["#b86a00", "#ffb300", "#ffe27a"], direction="b2t")], "Sacred band": [look("solid", ["#ff1f2d"])],
                      "Rim": shimmer(["#ffcf4d", "#fff6cf"], floor=0.6), "Coconut": [look("solid", ["#ff8a1f"])], "Mango leaves": [look("solid", ["#22d35e"])]}}


def mandap():
    c = [(1, 1), (-1, 1), (-1, -1), (1, -1)]
    curves = []
    for i in range(4):
        a, b = c[i], c[(i + 1) % 4]
        curves.append(("Platform", line((a[0], a[1], 0), (b[0], b[1], 0))))
        curves.append(("Platform", line((a[0] * 1.28, a[1] * 1.28, -0.2), (b[0] * 1.28, b[1] * 1.28, -0.2))))
        curves.append(("Pillars", line((a[0], a[1], 0), (a[0], a[1], 1.6))))
        curves.append(("Canopy", line((a[0], a[1], 1.6), (b[0], b[1], 1.6))))
        curves.append(("Canopy", line((a[0] * 0.56, a[1] * 0.56, 1.9), (b[0] * 0.56, b[1] * 0.56, 1.9))))
        mid = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
        for p, q in ((a, mid), (mid, b)):          # two swags of flowers on every side
            curves.append(("Marigold garlands", smooth([(p[0], p[1], 1.6), ((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, 1.2), (q[0], q[1], 1.6)], 20)))
        curves.append(("Canopy", smooth([(a[0], a[1], 1.6), (a[0] * 0.56, a[1] * 0.56, 1.9), (a[0] * 0.2, a[1] * 0.2, 2.3), (0, 0, 2.7)], 20)))
    fire = [(0, 0, 0.2), (0.2, 0, 0.36), (-0.2, 0, 0.36), (0, 0.2, 0.42), (0, -0.2, 0.42), (0, 0, 0.66)]
    return {"name": "Mandap", "curves": [(g, rz(p, 25)) for g, p in curves], "anchors": [("Sacred fire", p) for p in fire] + [("Canopy", (0, 0, 2.7))],
            "looks": {"Platform": [look("solid", ["#ffe9c2"])], "Pillars": [look("gradient", ["#c87a00", "#ffc83a", "#fff0b0"], direction="b2t")],
                      "Marigold garlands": shimmer(["#ff7a00", "#ffb000", "#ffe14d"], floor=0.6), "Canopy": [look("gradient", ["#ff2d6f", "#ff0f3c", "#ffd166"], direction="b2t")],
                      "Sacred fire": [look("firefly", ["#ff3b00", "#ffb300", "#fff2a8"], speed=1.6, floor=0.4)]}}


def lotus():
    def petal(r0, r1, rise, bow, half, turn, lift=0.0, rib=True):
        left, right, mid = [], [], []
        for i in range(41):
            s = i / 40
            r, z, w = r0 + (r1 - r0) * math.sin(s * math.pi / 2) ** bow, lift + rise * s ** 1.6, half * math.sin(math.pi * s) ** 0.8
            left.append((r, w, z))
            right.append((r, -w, z))
            if 0.12 <= s <= 0.8:
                mid.append((r, 0, z))
        return [rz(p, turn) for p in ([left, right, mid] if rib else [left, right])]
    curves = []
    for j in range(6):
        curves += [("Outer petals", p) for p in petal(0.3, 1.3, 0.6, 1.0, 0.32, 60 * j)]
        curves += [("Middle petals", p) for p in petal(0.26, 0.95, 1.2, 1.3, 0.27, 60 * j + 30, 0.12)]
    for j in range(5):
        curves.append(("Inner petals", rz(smooth([(0.12, 0, 0.4), (0.32, 0, 0.8), (0.38, 0, 1.25), (0.24, 0, 1.6)], 14), 72 * j + 12)))
    return {"name": "Lotus", "curves": curves, "anchors": [("Golden heart", (0, 0, 0.62)), ("Golden heart", (0, 0, 1.0))],
            "looks": {"Outer petals": [look("gradient_radial", ["#ff86c0", "#ff2d92", "#c4006e"])], "Middle petals": [look("gradient_radial", ["#ffd0e6", "#ff7dbb", "#ff3d9a"])],
                      "Inner petals": [look("gradient", ["#ff8fc6", "#ffe3f1", "#ffffff"], direction="b2t")], "Golden heart": shimmer(["#ffb300", "#fff0a0"], floor=0.6)}}


def bells():
    profile = smooth([(0.74, 0.0), (0.6, 0.08), (0.48, 0.3), (0.41, 0.6), (0.33, 0.86)], 20)

    def bell(lean, side):
        parts = [("Bells", m) for m in lathe(profile, 6)] + [("Bell rims", circle(0.74, 0.0)), ("Bells", circle(0.48, 0.3)), ("Bells", circle(0.41, 0.6)), ("Bells", circle(0.33, 0.86))]
        dots = [("Clappers", (0, 0, -0.16)), ("Clappers", (0, 0, 0.12)), ("Bells", (0, 0, 1.02))]
        place = lambda pts: move(rx(move(pts, (0, 0, -1.0)), lean), (0, side * 0.4, 1.0))      # noqa: E731 - hangs from its top
        return [(g, place(p)) for g, p in parts], [(g, place([p])[0]) for g, p in dots]
    left, ldots = bell(-26, -1)
    right, rdots = bell(26, 1)
    bow = []
    for side in (-1, 1):
        bow.append(("Bow", smooth([(0, 0, 1.2), (0, side * 0.34, 1.5), (0, side * 0.7, 1.46), (0, side * 0.66, 1.16), (0, side * 0.3, 1.1)], 14, closed=True)))
    return {"name": "Wedding Bells", "curves": left + right + bow, "anchors": ldots + rdots,
            "looks": {"Bells": [look("gradient", ["#b87400", "#ffbf2e", "#ffe89a"], direction="t2b")], "Bell rims": shimmer(["#ffd45c", "#ffffff"], floor=0.65),
                      "Clappers": [look("solid", ["#ffffff"])], "Bow": [look("solid", ["#ff2f7d"])]}}


def rose():
    spiral, turns = [], 2.7
    for i in range(401):
        u = i / 400
        a = TAU * turns * u
        spiral.append(((0.08 + 0.62 * u) * math.cos(a), (0.08 + 0.62 * u) * math.sin(a), 1.12 - 0.3 * u * u))
    curves = [("Rose bloom", spiral)]
    for j in range(7):
        curves.append(("Outer petals", rz(smooth([(0.14, 0, 0.0), (0.6, 0, 0.06), (0.96, 0, 0.3), (1.02, 0, 0.6), (0.9, 0, 0.9)], 16), 360 / 7 * j + 20)))
    curves += [("Outer petals", circle(0.9, 0.9)), ("Outer petals", circle(1.02, 0.56)), ("Outer petals", circle(0.82, 0.2))]
    curves.append(("Stem", smooth([(0, 0, 0.0), (0, 0.06, -0.4), (0, -0.05, -0.8), (0, 0, -1.15)], 16)))
    for side, z in ((1, -0.5), (-1, -0.85)):
        curves.append(("Leaves", smooth([(0, 0, z), (0, side * 0.3, z + 0.26), (0, side * 0.72, z + 0.3), (0, side * 0.42, z + 0.02)], 14, closed=True)))
    return {"name": "Rose", "curves": curves,
            "looks": {"Rose bloom": [look("gradient_radial", ["#ffd0dc", "#ff4a7a", "#e8002e"])], "Outer petals": [look("gradient", ["#8f0020", "#ff1f4b"], direction="b2t")],
                      "Stem": [look("solid", ["#18b84a"])], "Leaves": [look("solid", ["#4dff7a"])]}}


def crown():
    curves = [("Band", circle(1.0, 0.0)), ("Band", circle(1.0, 0.23)), ("Band", circle(1.0, 0.46))]
    rim = []
    for i in range(321):
        a = TAU * i / 320
        up = 0.5 + 0.5 * math.cos(8 * a)
        rim.append(((1.02 + 0.12 * up) * math.cos(a), (1.02 + 0.12 * up) * math.sin(a), 0.72 + 0.36 * up))
    curves.append(("Points", rim))
    tips = [(1.14 * math.cos(TAU * i / 8), 1.14 * math.sin(TAU * i / 8), 1.08) for i in range(8)]
    for i in range(0, 8, 2):
        t = tips[i]
        curves.append(("Arches", smooth([t, (t[0] * 0.84, t[1] * 0.84, 1.42), (t[0] * 0.45, t[1] * 0.45, 1.68), (0, 0, 1.76)], 18)))
    anchors = [("Rubies" if i % 2 == 0 else "Sapphires", t) for i, t in enumerate(tips)] + [("Orb", (0, 0, 1.76)), ("Orb", (0, 0, 2.0))]
    return {"name": "Royal Crown", "curves": curves, "anchors": anchors,
            "looks": {"Band": shimmer(["#b87400", "#ffc233", "#fff3c4"]), "Points": [look("gradient", ["#ffb300", "#ffe27a"], direction="b2t")],
                      "Arches": [look("solid", ["#ffd45c"])], "Rubies": [look("breathe", ["#7a0016", "#ff1238"], speed=0.4, floor=0.5)],
                      "Sapphires": [look("breathe", ["#001a7a", "#2b6bff"], speed=0.4, floor=0.5)], "Orb": [look("solid", ["#ffffff"])]}}


FIGURES = [rings, heart3d, diamond, cake, kalash, mandap, lotus, bells, rose, crown]


# ---------------------------------------------------------------- drones on the lines
def length(pts):
    return sum(math.dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1))


def resample(pts, step):
    out, carry = [pts[0]], 0.0
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]
        d = math.dist(a, b)
        while carry + d >= step:
            u = (step - carry) / d
            a = tuple(a[k] + (b[k] - a[k]) * u for k in range(3))
            out.append(a)
            d = math.dist(a, b)
            carry = 0.0
        carry += d
    return out


def nearest_gap(points):
    best = 1e9
    for i in range(len(points)):
        for j in range(i):
            d = math.dist(points[i], points[j])
            if d < best:
                best = d
    return best


def place(figure, count):
    """Chooses `count` places on the lines of a figure, as evenly apart as they go."""
    total = sum(length(p) for _g, p in figure["curves"])
    step = total / (count * 9.0)
    cand, tags = [], []
    for g, pts in figure["curves"]:
        for p in resample(pts, step):
            cand.append(p)
            tags.append(g)
    fixed = []
    for g, p in figure.get("anchors", []):
        fixed.append(len(cand))
        cand.append(tuple(p))
        tags.append(g)
    chosen = list(fixed) or [0]
    far = [min(math.dist(c, cand[i]) for i in chosen) for c in cand]
    while len(chosen) < count:                               # each new drone goes where the lines are emptiest
        k = max(range(len(cand)), key=far.__getitem__)
        chosen.append(k)
        ck = cand[k]
        for i, c in enumerate(cand):
            d = math.dist(c, ck)
            if d < far[i]:
                far[i] = d
    keep = len(fixed)
    for _round in range(10):                                 # then every drone moves to the middle of its own stretch
        sums = [[0.0, 0.0, 0.0, 0] for _ in chosen]
        owner = []
        pos = [cand[i] for i in chosen]
        for c in cand:
            b, bd = 0, 1e9
            for j, p in enumerate(pos):
                d = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2
                if d < bd:
                    b, bd = j, d
            owner.append(b)
            s = sums[b]
            s[0] += c[0]; s[1] += c[1]; s[2] += c[2]; s[3] += 1
        best = [(1e9, None)] * len(chosen)
        for i, c in enumerate(cand):
            s = sums[owner[i]]
            d = (c[0] - s[0] / s[3]) ** 2 + (c[1] - s[1] / s[3]) ** 2 + (c[2] - s[2] / s[3]) ** 2
            if d < best[owner[i]][0]:
                best[owner[i]] = (d, i)
        moved = 0
        for j in range(keep, len(chosen)):
            if best[j][1] is not None and best[j][1] != chosen[j]:
                chosen[j] = best[j][1]
                moved += 1
        if not moved:
            break
    # the closest pairs step apart along their lines
    reach = int(9 * 1.6)
    for _sweep in range(40):
        pos = [cand[i] for i in chosen]
        near = [min(math.dist(p, q) for j, q in enumerate(pos) if j != i) for i, p in enumerate(pos)]
        worst, changed = min(near), False
        for i in sorted(range(keep, len(pos)), key=near.__getitem__)[:60]:
            others = pos[:i] + pos[i + 1:]
            better, where = min(math.dist(pos[i], q) for q in others), None
            for k in range(max(0, chosen[i] - reach), min(len(cand), chosen[i] + reach + 1)):
                if tags[k] != tags[chosen[i]] or math.dist(cand[k], cand[chosen[i]]) > step * reach * 1.2:
                    continue
                g = min(math.dist(cand[k], q) for q in others)
                if g > better + 1e-9:
                    better, where = g, k
            if where is not None:
                chosen[i], pos[i], changed = where, cand[where], True
        if not changed:
            break
    return [cand[i] for i in chosen], [tags[i] for i in chosen], total


def build(maker, count, spacing=SPACING):
    figure = maker()
    pts, tags, total = place(figure, count)
    f = spacing / nearest_gap(pts)
    pts = [(p[0] * f, p[1] * f, p[2] * f) for p in pts]
    lo, hi = min(p[2] for p in pts), max(p[2] for p in pts)
    lift = CENTRE - (lo + hi) / 2
    if lo + lift < 45:
        lift = 45 - lo
    pts = [(p[0], p[1], p[2] + lift) for p in pts]
    order = sorted(range(count), key=lambda i: (list(figure["looks"]).index(tags[i]), pts[i][2], pts[i][1]))
    pts, tags = [pts[i] for i in order], [tags[i] for i in order]
    groups = [{"name": g, "indices": [i for i, t in enumerate(tags) if t == g], "layers": layers, "enabled": True} for g, layers in figure["looks"].items()]
    groups = [g for g in groups if g["indices"]]
    reach = max(math.hypot(p[0], p[1]) for p in pts)
    ramp = 0.15
    seconds = max(24, math.ceil(TAU * reach / (TURN_SPEED * (1 - ramp))))
    dt, frames = 0.25, []
    for q in range(int(seconds / dt) + 1):
        u = q * dt / seconds
        v = 1 / (1 - ramp)
        e = v * u * u / (2 * ramp) if u < ramp else (1 - v * (1 - u) ** 2 / (2 * ramp) if u > 1 - ramp else v * (u - ramp / 2))
        c, s = math.cos(TAU * e), math.sin(TAU * e)
        frames.append([[round(p[0] * c - p[1] * s, 3), round(p[0] * s + p[1] * c, 3), round(p[2], 3)] for p in pts])
    info = {"name": figure["name"], "gap": round(nearest_gap(frames[0]), 2), "efficiency": round(spacing / (total * f / count), 2),
            "width": round(2 * max(abs(p[1]) for p in pts), 1), "depth": round(2 * max(abs(p[0]) for p in pts), 1),
            "low": round(min(p[2] for p in pts), 1), "high": round(max(p[2] for p in pts), 1), "turn_seconds": seconds,
            "groups": {g["name"]: len(g["indices"]) for g in groups}}
    return {"name": figure["name"], "points": frames[0], "groups": groups, "animation": {"dt": dt, "duration": float(seconds), "frames": frames}}, info


def slug(name):
    plain = "-".join(name.lower().split())
    return plain if plain.startswith("wedding") else "wedding-" + plain


def colour_of(group, p, lo, hi, c, r):
    layer = group["layers"][0]
    cols = [tuple(int(h[i:i + 2], 16) for i in (1, 3, 5)) for h in layer["colors"]]
    e, v = layer["effect"], 1.0
    if e == "gradient":
        v = (p[2] - lo) / max(hi - lo, 1e-6)
        if layer["params"]["direction"] == "t2b":
            v = 1 - v
    elif e == "gradient_radial":
        v = min(1.0, math.dist(p, c) / r)
    elif e in ("twinkle", "firefly", "sparkle", "breathe", "heartbeat"):
        v = 0.8
    x = v * (len(cols) - 1)
    i = min(len(cols) - 2, int(x)) if len(cols) > 1 else 0
    if len(cols) == 1:
        return cols[0]
    return tuple(int(cols[i][k] + (cols[i + 1][k] - cols[i][k]) * (x - i)) for k in range(3))


def preview(shapes, path):
    """What the audience sees, 150 m away, at three moments of the turn."""
    from PIL import Image, ImageDraw, ImageFilter
    W, H, cols = 380, 380, 3
    sheet = Image.new("RGB", (W * cols, H * len(shapes)), (5, 7, 16))
    for row, shape in enumerate(shapes):
        clip = shape["animation"]["frames"]
        P0 = clip[0]
        lo, hi = min(p[2] for p in P0), max(p[2] for p in P0)
        c = [(min(p[k] for p in P0) + max(p[k] for p in P0)) / 2 for k in range(3)]
        r = max(math.dist(p, c) for p in P0)
        for col, part in enumerate((0.0, 0.2, 0.36)):
            pose = clip[int(part * (len(clip) - 1))]
            tile = Image.new("RGB", (W, H), (5, 7, 16))
            glow = Image.new("RGB", (W, H), (0, 0, 0))
            d, g = ImageDraw.Draw(tile), ImageDraw.Draw(glow)
            eye = (-150.0, 0.0, 1.7)
            fwd = (150.0, 0.0, CENTRE - 1.7)
            n = math.hypot(*fwd)
            fwd = tuple(v / n for v in fwd)
            up = (-fwd[2] * fwd[0] / math.hypot(fwd[0], fwd[1]), 0.0, math.hypot(fwd[0], fwd[1]))
            for gi in shape["groups"]:
                for i in gi["indices"]:
                    p, p0 = pose[i], P0[i]
                    v = (p[0] - eye[0], p[1] - eye[1], p[2] - eye[2])
                    z = sum(v[k] * fwd[k] for k in range(3))
                    sx, sy = W / 2 + (-v[1]) / z * 720, H / 2 - sum(v[k] * up[k] for k in range(3)) / z * 720
                    colr = colour_of(gi, p0, lo, hi, c, r)
                    g.ellipse((sx - 4, sy - 4, sx + 4, sy + 4), fill=colr)
                    d.ellipse((sx - 2, sy - 2, sx + 2, sy + 2), fill=colr)
            glow = glow.filter(ImageFilter.GaussianBlur(5))
            from PIL import ImageChops
            tile = ImageChops.add(tile, glow)
            ImageDraw.Draw(tile).text((8, 6), shape["name"] if col == 0 else "", fill=(200, 200, 210))
            sheet.paste(tile, (col * W, row * H))
    sheet.save(path)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    count = int(args[0]) if args else 200
    only = [a for a in args[1:]]
    picture = sys.argv[sys.argv.index("--preview") + 1] if "--preview" in sys.argv else None
    if picture:
        only = [a for a in only if a != picture]
    folder = os.path.join(ROOT, "library", "shapes", str(count))
    made = []
    for maker in FIGURES:
        if only and maker.__name__ not in only:
            continue
        shape, info = build(maker, count)
        print(json.dumps(info))
        made.append(shape)
        if not picture:
            os.makedirs(folder, exist_ok=True)
            name = slug(shape["name"])
            record = {"id": "%d/%s" % (count, name), "name": shape["name"], "drone_count": count, "source": SOURCE,
                      "hold_seconds": shape["animation"]["duration"], "points": shape["points"], "groups": shape["groups"], "animation": shape["animation"]}
            with open(os.path.join(folder, name + ".json"), "w", encoding="utf-8") as f:
                json.dump(record, f)
    if picture:
        preview(made, picture)


if __name__ == "__main__":
    main()
