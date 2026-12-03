"""Flybit Composer - "Phoenix Rising", a signature animated 3D figure.

A phoenix seen from the front: wings raised in a V, a crest of flame, a long fan
of tail feathers and a drift of embers. It is drawn as lines in space, filled
with drones three metres apart, and stored in the library with its fire colours
(paint groups) and its motion: it climbs slowly while the wings beat, the tail
sways and the embers circle.

Run it with a Python that has numpy (the one that runs the composer, or Blender's):

    python tools/phoenix.py                       1000 drones, sized for the house limits, into the library
    python tools/phoenix.py 1000 --out a/folder   somewhere else (for a test)
    python tools/phoenix.py 600                   another fleet size
    python tools/phoenix.py 1000 --big            the first, large phoenix (see below)

It makes one of two figures.

The one for the house limits ("Phoenix Rising 120 m" with the limits as they are now): the
figure is as tall as fits between 15 m and 4 m under the show's altitude limit, leaning like
every picture of the show. That makes it dense: where two drones would be closer than 1.45 x
the safety distance (the spacing of every shape the composer makes, so the flights to and
from it keep the safety distance too), they step apart toward and away from the audience,
where it shows least. The wing beat is as wide as the horizontal speed limit allows. The
limits are read from the composer's settings (config.json, else the house defaults in
server.py); --distance, --speed, --climb, --accel and --top replace them.

    python tools/phoenix.py 1000 --tight          drones only 1.07 x the safety distance apart: sharper feathers,
                                                  but the flights to and from it must be planned by Raghava,
                                                  and it should not be the last shape before the return home
    python tools/phoenix.py 1000 --apart 2.2      or any distance between the two

--big makes the first phoenix ("Phoenix Rising"): 2.8 m between neighbours, 232 m tall,
wing tips at almost 9 m/s. It needs a show with "Max altitude" 300 m and a horizontal
speed limit of 10 m/s.
"""
import json
import math
import os
import sys

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "fx"))
import effects_library as FX  # noqa: E402

SOURCE = "Signature 3D"
NAME = "Phoenix Rising"
SPACING = 2.8          # metres between neighbours in the standing figure
BOTTOM = 50.0          # altitude of the lowest drone at the start
LEAN = 18.0            # degrees the figure leans toward the audience, so it reads from below
BEAT = 16.0            # seconds for one wing beat
BEATS = 4              # the motion lasts this many beats
RISE = 24.0            # metres the phoenix climbs during the motion
SWING = 0.23           # the wing tips swing this far forward and back (radians)
CREST = 4.0            # seconds for one flicker of the crest
G = 1.0                # what moves by a number of metres moves by this much of it (a smaller figure moves less)
BIG_SCALE = 1.063      # the scale of the big figure with 1000 drones: the motion's metres are written for it
FLOOR = 15.0           # altitude of the lowest drone of the figure for the house limits
HEADROOM = 4.0         # and its highest drone stays this far under the altitude limit
TAU = 2 * math.pi
rng = np.random.default_rng(7)


# ---------------------------------------------------------------- drawing (u right, v up, w toward the audience)
def smooth(points, per=20):
    P, out, n = [np.asarray(p, float) for p in points], [], len(points)
    get = lambda i: P[max(0, min(n - 1, i))]  # noqa: E731
    for i in range(n - 1):
        p0, p1, p2, p3 = get(i - 1), get(i), get(i + 1), get(i + 2)
        for s in range(per):
            u = s / per
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (-p0 + 3 * p1 - 3 * p2 + p3) * u ** 3))
    out.append(P[-1])
    return np.array(out)


def between(a, b, start=0.5):
    """A shorter feather between two feathers: it fills the gap where they spread apart."""
    k = int(len(a) * start)
    return (a[k:] + b[k:]) / 2.0


def mirror(curve):
    return curve * np.array([-1.0, 1.0, 1.0])


SHOULDER = np.array([7.0, 15.0, 0.0])
TAIL_ROOT = np.array([0.0, -17.0, 0.0])
CREST_ROOT = np.array([0.0, 39.0, 0.0])


def wing_curves():
    """The right wing (u > 0): the arm, the long flight feathers and a row of short covering feathers."""
    arm = smooth([SHOULDER, (14, 26, 1.5), (24, 40, 2.5), (35, 54, 2.0), (44, 66, 1.0), (50, 75, 0.0)], 30)
    cum = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(arm, axis=0), axis=1))])
    at = lambda s: np.array([np.interp(s * cum[-1], cum, arm[:, k]) for k in range(3)])  # noqa: E731
    flight, covert = [], []
    m = 20
    for j in range(m):
        s = 0.06 + 0.94 * j / (m - 1)
        root = at(s)
        ang = math.radians(-80 + 152 * s ** 1.1)                  # hanging down by the body, reaching up and out at the tip
        long = 24 + 20 * math.sin(math.pi * min(1.0, s ** 0.75)) ** 0.9 + 9 * s
        d = np.array([math.cos(ang), math.sin(ang), 0.0])
        side = np.array([-d[1], d[0], 0.0])
        bend = 0.12 * long * (1 - 0.6 * s)
        root = root + d * 2.6
        flight.append(smooth([root, root + d * long * 0.35 + side * bend * 0.5, root + d * long * 0.7 + side * bend * 0.9,
                              root + d * long + side * bend * 0.6 + np.array([0, 0, -1.5])], 14))
        if j < m - 1:
            s2 = s + 0.47 / (m - 1)
            r2 = at(s2)
            a2 = math.radians(-80 + 152 * s2 ** 1.1) - 0.12
            d2 = np.array([math.cos(a2), math.sin(a2), 0.0])
            covert.append(smooth([r2 + d2 * 2.0 + np.array([0, 0, 3.6]), r2 + d2 * long * 0.22 + np.array([0, 0, 4.4]), r2 + d2 * long * 0.42 + np.array([0, 0, 3.6])], 10))
    wisps = []
    flight += [between(flight[j], flight[j + 1], 0.68) for j in range(len(flight) - 1)]
    return arm, flight, covert, wisps


def body_curves():
    out = []
    prof = [(34, 3.2), (30, 4.6), (24, 6.8), (16, 9.2), (8, 9.6), (0, 8.4), (-8, 6.2), (-14, 3.8), (-18, 1.2)]      # (height, half width)
    for side in (-1, 1):
        out.append(smooth([(side * w, v, 0.0) for v, w in prof], 12))
        out.append(smooth([(side * w * 0.5, v, 4.2 * (1 - 0.25)) for v, w in prof[1:-1]], 12))      # the chest stands out toward the audience
    out.append(smooth([(0.0, v, 5.6 * max(0.0, math.sin(math.pi * (34 - v) / 52.0)) ** 0.8) for v, _w in prof], 12))
    return out


def head_curves():
    ring = np.array([(6.6 * math.cos(a), 38.0 + 6.6 * math.sin(a), 1.5) for a in np.linspace(0, TAU, 60)])
    beak = [smooth([(-2.6, 37.0, 5.0), (0.0, 29.0, 10.0), (2.6, 37.0, 5.0)], 8)]
    return [ring] + beak


def crest_curves():
    """Three tongues of flame on the head, each drawn as a closed leaf."""
    out = []
    for lean, h, wide in ((-13, 20, 3.4), (0, 30, 4.2), (13, 20, 3.4)):
        base = CREST_ROOT + (lean * 0.35, 6.5, 0)
        tip = base + (lean, h, 0)
        d = (tip - base) / np.linalg.norm(tip - base)
        n = np.array([-d[1], d[0], 0.0])
        mid1, mid2 = base + (tip - base) * 0.3, base + (tip - base) * 0.68
        sway = 1.6 * (1 if lean >= 0 else -1)
        out.append(smooth([base, mid1 + n * wide, mid2 + n * (wide * 0.7 + sway), tip, mid2 - n * (wide * 0.7 - sway), mid1 - n * wide, base], 9))
    return out


def tail_curves():
    feathers, eyes, fan = [], [], {}
    spread = (0, 7, 14, 21, 28, 35)
    longs = (76, 74, 68, 60, 50, 40)
    for k, (deg, long) in enumerate(zip(spread, longs)):
        for side in ((1,) if deg == 0 else (-1, 1)):
            a = math.radians(deg) * side
            d = np.array([math.sin(a), -math.cos(a), 0.0])
            n = np.array([-d[1], d[0], 0.0]) * side                  # outward
            flare = 0.10 * long * (deg / 35.0)
            f = smooth([TAIL_ROOT + d * (2.5 + (7.0 if k % 2 else 0.0)), TAIL_ROOT + d * long * 0.33 - n * flare * 0.25, TAIL_ROOT + d * long * 0.66 + n * flare * 0.2,
                        TAIL_ROOT + d * long * 0.92 + n * flare], 14)
            feathers.append(f)
            fan[deg * side] = f
            if k < 4:                                                # the long feathers end in an eye
                c = TAIL_ROOT + d * (long * 0.92 + 4.4) + n * flare
                eyes.append(np.array([c + (3.0 * math.cos(t) * n + 4.4 * math.sin(t) * d) for t in np.linspace(-math.pi / 2, 1.5 * math.pi, 26)]))
    order = sorted(fan)
    feathers += [between(fan[order[j]], fan[order[j + 1]], 0.72)[:-8] for j in range(len(order) - 1)]
    return feathers, eyes


def figure():
    curves = []           # (group, points)
    arm, flight, covert, wisps = wing_curves()
    for side, name in ((1, "Right wing"), (-1, "Left wing")):
        flip = (lambda c: c) if side == 1 else mirror
        # the arm and the short feathers over it burn brightest: the leading edge of the wing
        curves.append(("Wing fire", flip(arm)))
        curves += [("Wing fire", flip(c)) for c in covert]
        curves += [(name, flip(c)) for c in flight]
    curves += [("Body", c) for c in body_curves()]
    curves += [("Head", c) for c in head_curves()]
    curves += [("Crest", c) for c in crest_curves()]
    feathers, eyes = tail_curves()
    curves += [("Tail", c) for c in feathers]
    curves += [("Tail eyes", c) for c in eyes]
    anchors = [("Head", (-2.6, 39.6, 4.6)), ("Head", (2.6, 39.6, 4.6))]      # the eyes
    return curves, anchors


LOOKS = {}


def look(effect, colors, blend="NORMAL", **params):
    return {"effect": effect, "params": {**FX.default_params(effect), **params}, "colors": colors,
            "fade_in": 2.0, "fade_out": 2.0, "enabled": True, "blend": blend}


def looks():
    fire = ["#fff1b8", "#ffc233", "#ff7a00", "#e3211c", "#a3124f"]            # root of the wing to its tips
    pulse = 1.0 / BEAT                                                        # a wave of light with every wing beat
    return {
        "Embers": [look("sparkle", ["#000000", "#8a3200", "#ff9d3c"], speed=0.6, density=0.3, floor=0.1)],
        "Tail": [look("gradient", ["#ffb22e", "#ff5a1f", "#d81b60", "#8e24aa"], direction="t2b"),
                 look("gradient_flow", ["#000000", "#ff9a3c", "#000000", "#000000"], "SCREEN", direction="t2b", speed=0.16, repeats=1.6)],
        "Tail eyes": [look("twinkle", ["#8e24aa", "#ff6ec7", "#ffe3f6"], speed=0.6, density=0.8, floor=0.45, sharpness=2.0)],
        "Left wing": [look("gradient", fire, direction="r2l"),
                      look("flames", ["#000000", "#ff8a1c"], "SCREEN", speed=0.55, scale=0.3, sharpness=2.6),
                      look("wave", ["#000000", "#000000", "#000000", "#c98a2a"], "SCREEN", direction="r2l", speed=pulse, waves=0.8, sharpness=4.0)],
        "Right wing": [look("gradient", fire, direction="l2r"),
                       look("flames", ["#000000", "#ff8a1c"], "SCREEN", speed=0.55, scale=0.3, sharpness=2.6),
                       look("wave", ["#000000", "#000000", "#000000", "#c98a2a"], "SCREEN", direction="l2r", speed=pulse, waves=0.8, sharpness=4.0)],
        "Wing fire": [look("flames", ["#ff9a1c", "#ffd24a", "#fff8d6"], speed=0.8, scale=0.3, sharpness=1.3)],
        "Body": [look("gradient", ["#ffd24a", "#ff8a1c", "#d4380d", "#7a1fa2", "#4b1a8c"], direction="t2b"),
                 look("breathe", ["#000000", "#ff7a1c"], "SCREEN", speed=1.0 / BEAT * 2, floor=0.0)],
        "Head": [look("gradient", ["#fff8dc", "#ffc233"], direction="t2b")],
        "Crest": [look("flames", ["#ff7a00", "#ffd84a", "#ffffff"], speed=1.0, scale=0.35, sharpness=1.4)],
    }


# ---------------------------------------------------------------- drones on the lines
def resample(pts, step):
    seg = np.linalg.norm(np.diff(pts, axis=0), axis=1)
    cum = np.concatenate([[0], np.cumsum(seg)])
    at = np.arange(0, cum[-1] + 1e-9, step)
    return np.stack([np.interp(at, cum, pts[:, k]) for k in range(3)], axis=1)


def gaps(pos):
    """Distance from every point to its nearest neighbour."""
    out = np.empty(len(pos))
    for lo in range(0, len(pos), 400):
        d = np.linalg.norm(pos[lo:lo + 400, None, :] - pos[None, :, :], axis=2)
        d[np.arange(d.shape[0]), np.arange(lo, lo + d.shape[0])] = 1e9
        out[lo:lo + 400] = d.min(axis=1)
    return out


def place(curves, anchors, count):
    """Chooses `count` places on the lines, as evenly apart as they go."""
    total = sum(float(np.linalg.norm(np.diff(c, axis=0), axis=1).sum()) for _g, c in curves)
    step = total / (count * 9.0)
    cand, tags = [], []
    for g, c in curves:
        r = resample(np.asarray(c, float), step)
        cand.append(r)
        tags += [g] * len(r)
    fixed = list(range(sum(len(c) for c in cand), sum(len(c) for c in cand) + len(anchors)))
    cand.append(np.array([p for _g, p in anchors], float).reshape(-1, 3))
    tags += [g for g, _p in anchors]
    cand = np.concatenate(cand)
    tags = np.array(tags)
    chosen = list(fixed) or [0]
    far = np.min(np.linalg.norm(cand[:, None, :] - cand[chosen][None, :, :], axis=2), axis=1)
    while len(chosen) < count:                                   # each new drone goes where the lines are emptiest
        k = int(far.argmax())
        chosen.append(k)
        far = np.minimum(far, np.linalg.norm(cand - cand[k], axis=1))
    chosen = np.array(chosen)
    keep = len(fixed)
    floor = float(gaps(cand[chosen]).min()) * 0.985               # placing them this way already keeps them well apart
    for _round in range(12):                                     # then every drone moves to the middle of its own stretch,
        pos = cand[chosen].copy()                                # as long as that brings no two closer than they were
        owner = np.concatenate([np.linalg.norm(cand[lo:lo + 600, None, :] - pos[None, :, :], axis=2).argmin(axis=1) for lo in range(0, len(cand), 600)])
        moved = 0
        for j in range(keep, count):
            mine = np.flatnonzero((owner == j) & (tags == tags[chosen[j]]))
            if not len(mine):
                continue
            k = mine[np.linalg.norm(cand[mine] - cand[mine].mean(axis=0), axis=1).argmin()]
            if k == chosen[j]:
                continue
            away = np.linalg.norm(pos - cand[k], axis=1)
            away[j] = 1e9
            if away.min() >= floor:
                chosen[j], pos[j], moved = k, cand[k], moved + 1
        if not moved:
            break
    reach = 16
    for _sweep in range(60):                                     # the closest pairs step apart along their lines
        pos = cand[chosen]
        near = gaps(pos)
        changed = False
        for i in np.argsort(near)[:90]:
            if i < keep:
                continue
            others = np.delete(pos, i, axis=0)
            best, where = float(np.linalg.norm(others - pos[i], axis=1).min()), None
            for k in range(max(0, chosen[i] - reach), min(len(cand), chosen[i] + reach + 1)):
                if tags[k] != tags[chosen[i]] or np.linalg.norm(cand[k] - cand[chosen[i]]) > step * reach * 1.3:
                    continue
                g = float(np.linalg.norm(others - cand[k], axis=1).min())
                if g > best + 1e-9:
                    best, where = g, k
            if where is not None:
                chosen[i] = where
                pos[i] = cand[where]
                changed = True
        if not changed:
            break
    return cand[chosen], tags[chosen], total


def embers(pos, count):
    """Sparks drifting beside the tail, clear of everything that moves."""
    out = []
    tries = 0
    lo_v = pos[:, 1].min()
    while len(out) < count and tries < 200000:
        tries += 1
        side = 1 if len(out) % 2 else -1
        p = np.array([side * rng.uniform(30, 86), rng.uniform(lo_v + 2, -4), rng.uniform(-6, 6)])
        if np.linalg.norm(pos - p, axis=1).min() < 14.5:
            continue
        if out and np.linalg.norm(np.array(out) - p, axis=1).min() < 12.5:
            continue
        out.append(p)
    return np.array(out).reshape(-1, 3)


# ---------------------------------------------------------------- motion
def animate(P, tags, dt=0.25):
    """Poses of the figure (u, v, w) through the motion. P is the standing figure."""
    seconds = BEAT * BEATS
    n = len(P)
    wing = np.isin(tags, ("Left wing", "Right wing", "Wing fire"))
    side = np.where(P[:, 0] >= 0, 1.0, -1.0)
    r = np.abs(P[:, 0]) - SHOULDER[0] * F                          # how far out on the wing
    r = np.where(wing, np.maximum(r, 0.0), 0.0)
    R = r.max()
    q = r / R
    tail = np.isin(tags, ("Tail", "Tail eyes"))
    rel = P - TAIL_ROOT * F
    d = np.where(tail, np.linalg.norm(rel[:, :2], axis=1), 0.0)
    D = max(d.max(), 1e-6)
    fan = np.arctan2(rel[:, 0], -rel[:, 1])                       # which feather of the tail
    crest = tags == "Crest"
    h = np.where(crest, np.clip((P[:, 1] - (CREST_ROOT[1] + 6.5) * F) / (30 * F), 0, 1.0), 0.0)
    ember = tags == "Embers"
    if "phase" not in DRAWN:                                       # drawn once: the motion is worked out more than once
        DRAWN["phase"] = rng.uniform(0, TAU, n)
        DRAWN["size"] = rng.uniform(0.6, 1.0, n)
    phase, size = DRAWN["phase"], DRAWN["size"]
    w = TAU / BEAT
    A = SWING                                                      # the tips swing this far forward and back (radians)
    B = 0.045                                                      # and this far down and up
    frames = []
    for k in range(int(round(seconds / dt)) + 1):
        t = k * dt
        u = t / seconds
        ease = u * u * (3 - 2 * u)
        gate = min(1.0, t / 5.0, (seconds - t) / 5.0)              # the motion swells in and settles at the end
        gate = gate * gate * (3 - 2 * gate)
        Q = P.copy()
        # wings: the stroke runs out along the wing, the tips arrive last
        beat = np.sin(w * t - 1.1 * q)
        th = gate * (A * q ** 1.2 * beat + 0.10 * q)
        Q[:, 0] = np.where(wing, side * (SHOULDER[0] * F + r * np.cos(th)), Q[:, 0])
        Q[:, 2] += np.where(wing, r * np.sin(th), 0.0)
        Q[:, 1] -= np.where(wing, gate * B * r * beat, 0.0)
        # the body answers the wings
        Q[:, 1] += np.where(~wing & ~ember, gate * 0.9 * G * math.sin(w * t + 0.6), 0.0)
        # tail: a slow wave running down every feather
        sway = gate * 5.2 * G * (d / D) ** 1.5 * np.sin(TAU * t / 11.0 - 1.7 * d / D + 2.2 * fan)
        Q[:, 0] += np.where(tail, sway, 0.0)
        Q[:, 2] += np.where(tail, gate * 4.0 * G * (d / D) ** 1.3 * np.sin(TAU * t / 9.0 - 1.3 * d / D + 1.4 * fan + 1.0), 0.0)
        # crest: flames that never stand still
        Q[:, 0] += np.where(crest, gate * 1.8 * G * h * math.sin(TAU * t / CREST), 0.0)
        # embers: slow rings
        Q[:, 0] += np.where(ember, gate * 4.5 * G * size * np.sin(TAU * t / 18.0 + phase), 0.0)
        Q[:, 2] += np.where(ember, gate * 4.5 * G * size * np.cos(TAU * t / 18.0 + phase), 0.0)
        Q[:, 1] += np.where(ember, gate * 2.2 * G * np.sin(TAU * t / 13.0 + phase * 1.7), 0.0)
        Q[:, 1] += RISE * ease
        frames.append(Q)
    return np.array(frames), seconds


F = 1.0       # scale of the figure, set once the drones are placed
LOW = 0.0
DRAWN = {}


def in_the_sky(P, tags, bottom):
    """The poses of the figure in the sky (x away from the audience, y to its left, z up) and how long the motion lasts."""
    global LOW
    frames, seconds = animate(P, tags)
    # The figure leans toward the audience (higher is nearer), so it reads from below. Only the
    # standing figure leans: what moves keeps moving along the world's own axes, so a wing
    # stroke stays a level stroke and does not turn into a dive.
    LOW = P[:, 1].min()
    c, s = math.cos(math.radians(LEAN)), math.sin(math.radians(LEAN))
    height = P[:, 1] - LOW
    leaned = np.stack([P[:, 0], LOW + height * c, P[:, 2] + height * s], axis=1)
    frames = leaned[None, :, :] + (frames - P[None, :, :])
    lift = bottom - frames[0][:, 1].min()
    return np.stack([-frames[..., 2], -frames[..., 0], frames[..., 1] + lift], axis=-1), seconds


def measure(W, dt=0.25):
    """Top speeds and acceleration of the poses, as the flight check measures them (four samples a second)."""
    vel = np.diff(W, axis=0) / dt
    acc = np.sqrt(((np.diff(vel, axis=0) / dt) ** 2).sum(axis=2)).max() if len(vel) > 1 else 0.0
    return {"xy": float(np.sqrt(vel[..., 0] ** 2 + vel[..., 1] ** 2).max()), "up": float(vel[..., 2].max()),
            "down": float(-vel[..., 2].min()), "acc": float(acc)}


def step_apart(W, apart, rounds=4000):
    """Where two drones are closer than `apart` in any pose, they step apart along x (toward and away from the
    audience: it is not seen from the front). Every drone keeps its step through the whole motion, so the
    motion itself does not change. Returns the step of every drone and how many pairs could not be parted."""
    sys.path.insert(0, os.path.join(ROOT, "raghava"))
    from checks import pairs_within
    import random
    n = W.shape[1]
    keys, lows, highs = [], [], []
    for pose in W:
        front = pose.astype(np.float32)
        front[:, 0] = 0.0                                          # the figure as the audience sees it
        for i, j in pairs_within(front, apart):
            i, j = np.minimum(i, j), np.maximum(i, j)
            d = pose[i] - pose[j]
            room = apart * apart - d[:, 1] ** 2 - d[:, 2] ** 2
            k = np.flatnonzero(room > 0)
            if not len(k):
                continue
            h = np.sqrt(room[k])
            # in this pose the two keep `apart` if (step of i - step of j) is not between these two numbers
            keys.append(i[k] * n + j[k])
            lows.append(-d[k, 0] - h)
            highs.append(-d[k, 0] + h)
    if not keys:
        return np.zeros(n), 0
    keys, lows, highs = np.concatenate(keys), np.concatenate(lows), np.concatenate(highs)
    pair, which = np.unique(keys, return_inverse=True)
    lo, hi = np.full(len(pair), np.inf), np.full(len(pair), -np.inf)
    np.minimum.at(lo, which, lows)                                 # through the whole motion
    np.maximum.at(hi, which, highs)
    I, J, LO, HI = (pair // n).tolist(), (pair % n).tolist(), (lo - 0.004).tolist(), (hi + 0.004).tolist()
    step = [0.0] * n
    order = list(range(len(pair)))
    dice = random.Random(7)
    bad = 0
    for round_ in range(rounds):
        bad = 0
        dice.shuffle(order)
        for q in order:
            i, j = I[q], J[q]
            r = step[i] - step[j]
            if LO[q] < r < HI[q]:
                bad += 1
                near = LO[q] if r - LO[q] <= HI[q] - r else HI[q]
                if round_ > 200 and dice.random() < 0.08:          # a knot of drones that keeps pushing back and forth: try the other side
                    near = HI[q] if near == LO[q] else LO[q]
                move = (near - r) / 2
                step[i] += move
                step[j] -= move
        if not bad:
            break
    # then every drone comes back as near to its own place as the others allow, a few times over:
    # the figure stays as thin as it can be, so its lines stay lines from where the audience stands
    mine = [[] for _ in range(n)]
    for q in range(len(I)):
        mine[I[q]].append((J[q], LO[q], HI[q]))
        mine[J[q]].append((I[q], -HI[q], -LO[q]))
    for _again in range(80):
        moved = 0.0
        for i in sorted(range(n), key=lambda k: -abs(step[k])):
            if not mine[i]:
                continue
            shut = sorted((step[j] + a, step[j] + b) for j, a, b in mine[i])          # where this drone may not be
            best, edge, inside = None, -1e18, False
            for a, b in shut + [(1e18, 1e18)]:
                if a > edge:                                                    # free from `edge` to `a`
                    here = min(max(0.0, edge), a)
                    if best is None or abs(here) < abs(best):
                        best = here
                inside = inside or a + 1e-6 < step[i] < b - 1e-6
                edge = max(edge, b)
            if best is not None and (inside or abs(best) < abs(step[i]) - 1e-6):
                moved = max(moved, abs(step[i] - best))
                step[i] = best
        if moved < 0.01:
            break
    bad = sum(1 for q in range(len(I)) if LO[q] + 1e-6 < step[I[q]] - step[J[q]] < HI[q] - 1e-6)
    return np.array(step), bad


def house_limits():
    """The limits a show starts with: the composer's settings (config.json), else the house defaults in server.py."""
    found = {}
    try:
        src = open(os.path.join(ROOT, "server.py"), encoding="utf-8").read()
        block = src[src.index('"limits": {', src.index("DEFAULT_CONFIG")):]
        for line in block[:block.index("}")].splitlines():
            line = line.split("#")[0].strip().rstrip(",")
            if line.startswith('"') and ":" in line:
                key, value = line.split(":", 1)
                try:
                    found[key.strip().strip('"')] = float(value)
                except ValueError:
                    pass
        path = os.path.join(ROOT, "config.json")
        if os.path.isfile(path):
            found.update((json.load(open(path, encoding="utf-8")).get("profile") or {}).get("limits") or {})
    except (OSError, ValueError):
        pass
    L = {"min_distance": 1.8, "max_velocity_xy": 2.5, "max_velocity_z": 2.5, "max_acceleration": 2.5, "max_altitude": 120.0}
    L.update({k: float(v) for k, v in found.items() if k in L})
    for flag, key in (("--distance", "min_distance"), ("--speed", "max_velocity_xy"), ("--climb", "max_velocity_z"),
                      ("--accel", "max_acceleration"), ("--top", "max_altitude")):
        if flag in sys.argv:
            L[key] = float(sys.argv[sys.argv.index(flag) + 1])
    return L


def main():
    global F, LEAN, BEAT, BEATS, RISE, SWING, CREST, G
    flags = ("--out", "--apart", "--distance", "--speed", "--climb", "--accel", "--top")
    args = [a for k, a in enumerate(sys.argv[1:], 1) if not a.startswith("--") and sys.argv[k - 1] not in flags]
    count = int(args[0]) if args else 1000
    big = "--big" in sys.argv
    out_dir = os.path.join(ROOT, "library", "shapes", str(count))
    if "--out" in sys.argv:
        out_dir = sys.argv[sys.argv.index("--out") + 1]
    n_embers = max(8, int(count * 0.04))
    curves, anchors = figure()
    pts, tags, total = place(curves, anchors, count - n_embers)
    sparks = embers(pts, n_embers)
    if len(sparks) < n_embers:
        raise SystemExit("Only %d embers found a free place." % len(sparks))
    pts = np.concatenate([pts, sparks])
    tags = np.concatenate([tags, np.array(["Embers"] * len(sparks))])
    L, name, slug, step = None, NAME, "phoenix-rising", None
    if big:
        # the size follows from the fleet: neighbours end up SPACING apart in the leaning figure
        c, s = math.cos(math.radians(LEAN)), math.sin(math.radians(LEAN))
        low = pts[:, 1].min()
        F = SPACING / gaps(np.stack([pts[:, 0], low + (pts[:, 1] - low) * c, pts[:, 2] + (pts[:, 1] - low) * s], axis=1)).min()
        bottom = BOTTOM
    else:
        # the size follows from the sky there is: from FLOOR up to HEADROOM under the altitude limit
        L = house_limits()
        LEAN, BEAT, BEATS, RISE, CREST, bottom = 30.0, 20.0, 3, 8.0, 6.0, FLOOR
        top = L["max_altitude"] - HEADROOM
        F = (top - bottom - RISE) / ((pts[:, 1].max() - pts[:, 1].min()) * math.cos(math.radians(LEAN)))
        name = "%s %d m" % (NAME, round(L["max_altitude"]))
        slug = "phoenix-rising-%dm" % round(L["max_altitude"])
    P = pts * F
    order = np.lexsort((P[:, 0], P[:, 1], [list(looks()).index(t) for t in tags]))
    P, tags, pts = P[order], tags[order], pts[order]

    if big:
        W, seconds = in_the_sky(P, tags, bottom)
    else:
        for _attempt in range(10):
            # as tall as the sky allows, the wing beat as wide as the speed limit allows
            G = F / BIG_SCALE
            W, seconds = in_the_sky(pts * F, tags, bottom)
            m = measure(W)
            high = float(W[..., 2].max())
            over = max(m["xy"] / (L["max_velocity_xy"] * 0.9), m["up"] / (L["max_velocity_z"] * 0.9), m["down"] / (L["max_velocity_z"] * 0.9),
                       math.sqrt(m["acc"] / (L["max_acceleration"] * 0.8)))
            if high > top + 0.05:
                F *= (top - bottom) / (high - bottom) * 0.998
            elif over > 1.0 or (over < 0.96 and SWING < 0.3):
                SWING = min(0.3, SWING / over * 0.985)
            else:
                break
        if over > 1.0 or high > top + 0.05:
            raise SystemExit("The motion does not fit the limits: %s, highest %.1f m." % (json.dumps(m), high))
        P = pts * F
        # 1.45 x the safety distance between any two drones, like every shape the composer makes: then the flights
        # to and from the figure keep the safety distance too, whoever plans them, and so does the return home
        apart = round(L["min_distance"] * (1.07 if "--tight" in sys.argv else 1.45), 2)
        if "--apart" in sys.argv:
            apart = float(sys.argv[sys.argv.index("--apart") + 1])
        step, knots = step_apart(W, apart)
        if knots:
            print("%d pairs could not be parted" % knots)
        W[..., 0] += step[None, :]

    # what the composer will check
    worst, at = 1e9, 0
    for k in range(0, len(W), 2 if big else 1):
        g = gaps(W[k])
        if g.min() < worst:
            worst, at = float(g.min()), k
    g = gaps(W[at])
    close = np.flatnonzero(g < worst + 0.25)
    print("closest in motion at %.1f s:" % (at * 0.25), sorted({str(tags[i]) for i in close}), len(close), "drones")
    vel = np.diff(W, axis=0) / 0.25
    vxy = float(np.sqrt(vel[..., 0] ** 2 + vel[..., 1] ** 2).max())
    info = {
        "drones": count, "scale": round(F, 3), "line_metres": round(total * F), "seconds": seconds,
        "width": round(float(W[0][:, 1].max() - W[0][:, 1].min()), 1), "height": round(float(W[0][:, 2].max() - W[0][:, 2].min()), 1),
        "lowest": round(float(W[..., 2].min()), 1), "highest": round(float(W[..., 2].max()), 1),
        "depth": round(float(W[..., 0].max() - W[..., 0].min()), 1),
        "closest_standing": round(float(gaps(W[0]).min()), 2), "closest_in_motion": round(worst, 2),
        "speed_xy": round(vxy, 2), "speed_up": round(float(vel[..., 2].max()), 2), "speed_down": round(float(-vel[..., 2].min()), 2),
        "groups": {g: int((tags == g).sum()) for g in looks()},
    }
    if not big:
        info.update(acceleration=round(measure(W)["acc"], 2), wing_swing=round(SWING, 3), limits=L,
                    stepped_apart=int((np.abs(step) > 0.05).sum()), furthest_step=round(float(np.abs(step).max()), 2))
    print(json.dumps(info, indent=1))
    if not big and worst < L["min_distance"]:
        raise SystemExit("The figure does not fit: %.2f m between two drones, %.2f m is needed. Fewer drones or a higher altitude limit." % (worst, L["min_distance"]))

    groups = [{"name": g, "indices": [int(i) for i in np.flatnonzero(tags == g)], "layers": layers, "enabled": True} for g, layers in looks().items()]
    groups = [g for g in groups if g["indices"]]
    shape = {
        "id": "%d/%s" % (count, slug), "name": name, "drone_count": count, "source": SOURCE, "hold_seconds": seconds,
        "points": np.round(W[0], 3).tolist(), "groups": groups,
        "animation": {"dt": 0.25, "duration": seconds, "frames": np.round(W, 3).tolist()},
    }
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, slug + ".json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(shape, f)
    print("written", path, round(os.path.getsize(path) / 1e6, 1), "MB")


if __name__ == "__main__":
    main()
