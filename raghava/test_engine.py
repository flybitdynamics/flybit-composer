"""Tests of the Raghava engine: planner (plan.py), positions (engine.py), lights (lights.py), build (build.py).

    python raghava/test_engine.py            (any Python 3 with numpy; Blender is not needed)

What is tested:
    1. curves        the curve evaluation against closed forms, and the smooth pull against the smooth clock
    2. plan          shows of many sizes, launch modes and frame rates: the classic takeoff, return and landing
                     (straight up and down, the fixed speeds, the frame counts), whole-second starts, valid pairings,
                     every drone on its place while a formation holds, speed limits on the flights, the planner's
                     closest approach against the positions the engine produces, and the same plan twice
    3. lights        colour ramps, blend modes and fades against plain formulas written out here
       closest       the flight check's search for the closest drones against measuring every pair
    4. build         complete builds without Blender: report, preview, .skyc read back
    5. golden        shows that Blender built (raghava/golden/): the engine has to arrive at the same timeline,
                     the same places to the centimetre and the same colours
"""
import glob
import hashlib
import importlib.util
import json
import math
import os
import shutil
import sys
import tempfile
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(ROOT, "blender"))
import build as raghava_build  # noqa: E402
import lights as raghava_lights  # noqa: E402
import plan as raghava_plan  # noqa: E402
from engine import BEZIER, Curve  # noqa: E402
from raghava_bridge import Raghava  # noqa: E402

FX_LIBRARY = os.path.join(ROOT, "fx", "effects_library.py")
LIMITS = {"min_distance": 1.8, "max_velocity_xy": 2.5, "max_velocity_z": 2.5, "max_acceleration": 2.5, "max_altitude": 120.0, "min_nav_altitude": 2.5}
CHECKS = [0]
ACCEL = [0.0]     # the highest acceleration found on a flight, as a share of the limit


def ok(condition, message):
    CHECKS[0] += 1
    if not condition:
        raise AssertionError(message)


def fx_registry():
    spec = importlib.util.spec_from_file_location("flybit_fx_for_tests", FX_LIBRARY)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.registry_as_json()


# ---------------------------------------------------------------- shapes for the tests
def ring(n, radius, z):
    return [[radius * math.cos(2 * math.pi * i / n), radius * math.sin(2 * math.pi * i / n), z] for i in range(n)]


def wall(n, spacing, z):
    cols = int(math.ceil(math.sqrt(n * 2)))
    return [[0.0, (i % cols - (cols - 1) / 2) * spacing, z + (i // cols) * spacing] for i in range(n)]


def cloud(n, spacing, z, rng):
    side = int(math.ceil(n ** (1 / 3)))
    pts = [[(a - side / 2) * spacing, (b - side / 2) * spacing, z + c * spacing] for a in range(side) for b in range(side) for c in range(side)]
    rng.shuffle(pts)
    return [[x + rng.uniform(-0.2, 0.2), y + rng.uniform(-0.2, 0.2), zz] for x, y, zz in pts[:n]]


def make_spec(n, shapes, fps=24, mode="layers", limits=None, holds=None, out_dir=None, looks=True, **more):
    limits = dict(LIMITS, **(limits or {}))
    columns = int(math.ceil(math.sqrt(n)))
    rows = int(math.ceil(n / columns))
    takeoff = {"altitude": 6.0, "grid_spacing": 1.0, "velocity": 1.05, "rows": rows, "columns": columns, "mode": mode}
    if mode == "direct":
        takeoff.update(grid_spacing=3.0, spacing=round(limits["min_distance"] * 1.45, 2))
    safe = round(limits["min_distance"] * 1.45, 2)
    layer = lambda eff, colors, **p: {"effect": eff, "params": p, "colors": colors, "fade_in": 1.0, "fade_out": 1.0, "blend": "NORMAL", "enabled": True}  # noqa: E731
    scenes = []
    for k, pts in enumerate(shapes):
        scenes.append({"name": "Shape %d" % (k + 1), "points": [[round(float(c), 3) for c in p] for p in pts], "anim": None,
                       "light_points": [[round(float(c), 3) for c in p] for p in pts], "hold": float((holds or [4.0] * len(shapes))[k]),
                       "extra_transition": 0.0, "travel": None,
                       "layers": [layer("gradient", ["#102040", "#40c0ff", "#ffffff"]), dict(layer("twinkle", ["#000000", "#ffffff"]), blend="SCREEN")] if looks else [],
                       "reveal": None, "transition": layer("sparkle", ["#201000", "#ffb000"]) if looks and k else None, "groups": []})
    spec = {"name": "test", "file_base": "show", "out_dir": out_dir or "", "drone_count": n, "fps": fps, "limits": limits, "takeoff": takeoff,
            "landing": {"velocity": 1.18, "velocity_z": 2.0, "spacing": safe, "layer_height": max(safe, 3.0)}, "crossfade": 1.5, "planner": "raghava",
            "engine": "raghava", "raghava_exe": os.path.join(HERE, "raghava.exe"), "audio": [], "music_react": None, "preview_fps": 4, "scenes": scenes,
            "takeoff_layers": [layer("breathe", ["#000000", "#ffe0b0"])] if looks else [], "landing_layers": [layer("solid", ["#ffffff"])] if looks else [],
            "export": {}, "fence": None, "fx_library": FX_LIBRARY, "fx_registry": fx_registry()}
    spec.update(more)
    return spec


def planner_for(spec):
    L = spec["limits"]
    return Raghava(spec["raghava_exe"], raghava_plan.planning_limits(L), floor=L.get("min_nav_altitude", 2.5), ceiling=L["max_altitude"])


# ---------------------------------------------------------------- 1. curves
def test_curves():
    # a Bezier piece with its handles on the straight line is that straight line
    keys = np.array([[10, 1.0, 7, 0.4, 13, 1.6, BEZIER], [22, 3.4, 19, 2.8, 25, 4.0, BEZIER]], dtype=np.float64)
    f = np.linspace(10, 22, 49)
    ok(np.abs(Curve(keys)(f) - (1.0 + (f - 10) * 0.2)).max() < 1e-9, "a straight Bezier piece is not straight")
    # held before the first and after the last point
    ok(Curve(keys)(np.array([-5.0, 10.0, 22.0, 99.0])).tolist() == [1.0, 1.0, 3.4, 3.4], "the curve is not held outside its points")
    # a cubic in time: handles a third of the way make the curve that cubic exactly (y = t^3 on [0, 1])
    keys = np.array([[0, 0.0, -1 / 3, 0.0, 1 / 3, 0.0, BEZIER], [1, 1.0, 2 / 3, 0.0, 4 / 3, 2.0, BEZIER]], dtype=np.float64)
    f = np.linspace(0, 1, 101)
    ok(np.abs(Curve(keys)(f) - f ** 3).max() < 1e-9, "a cubic in time is not reproduced")
    # the pull of a target: 0 before the drone leaves, 1 once it has arrived, never outside 0..1, never going back,
    # and close to the smooth clock (10 t^3 - 15 t^4 + 6 t^5) all the way
    worst = rough = 0.0
    for leave, arrive in ((1, 2), (1, 3), (5, 9), (10, 40), (10, 42), (7, 251), (100, 1300), (3, 4003)):
        curve = Curve(raghava_plan.pull_keys(1, leave, arrive))
        f = np.arange(1, arrive + 30, dtype=np.float64)
        w = curve(f)
        ok(np.abs(w[f <= leave]).max() < 1e-12 and np.abs(w[f >= arrive] - 1.0).max() < 1e-12, "pull %d-%d does not rest at its ends" % (leave, arrive))
        ok(w.min() >= -1e-12 and w.max() <= 1 + 1e-12, "pull %d-%d leaves 0..1" % (leave, arrive))
        ok(np.all(np.diff(w) >= -1e-12), "pull %d-%d goes back" % (leave, arrive))
        tau = np.clip((f - leave) / (arrive - leave), 0, 1)
        gap = float(np.abs(w - np.array([raghava_plan.smooth(t) for t in tau])).max())
        if (arrive - leave) % 4 == 0 and arrive - leave >= 8:
            worst = max(worst, gap)             # the points of the curve fall on whole frames: it is the smooth clock itself
        else:
            rough = max(rough, gap)             # they are moved to the nearest frame, as the Blender build moves them
    ok(worst < 0.004, "the pull is %.4f away from the smooth clock" % worst)
    ok(rough < 0.5 * 1.875 / 3 + 0.004, "a short pull is %.4f away from the smooth clock" % rough)
    return "smooth pull within %.4f of the smooth clock (%.4f where its points are moved to whole frames)" % (worst, rough)


# ---------------------------------------------------------------- 2. plan
def check_plan(spec, label):
    fps, n, L = spec["fps"], spec["drone_count"], spec["limits"]
    rag = planner_for(spec)
    board, motion, notes = raghava_plan.plan(spec, rag)
    names = [e.name for e in board]
    ok(names[0] == "Takeoff grid" and names[-2:] == ["Return to home", "Landing"], "%s: storyboard %s" % (label, names))
    for a, b in zip(board, board[1:]):
        ok(b.frame_start > a.frame_end, "%s: %s starts before %s has ended" % (label, b.name, a.name))
    for e in board:
        ok(sorted(e.mapping) == list(range(n)), "%s: the pairing of %s is not one drone per place" % (label, e.name))
        if getattr(e, "scene", None) is not None:
            ok((e.frame_start - 1) % fps == 0, "%s: %s does not start on a whole second" % (label, e.name))
            ok(e.duration == max(1, int(round(spec["scenes"][e.scene]["hold"] * fps))), "%s: hold of %s" % (label, e.name))
    off = raghava_build.own_check(board, motion)
    ok(off < 1e-6, "%s: drones are %.2e m off their places while a formation holds" % (label, off))

    frames = np.arange(1, board[-1].frame_end + 1)
    pos = motion.positions(frames)
    ok(np.isfinite(pos).all(), "%s: a position is not a number" % label)
    pad = board[0].points
    by = {e.name: e for e in board}
    f32 = raghava_plan.f32
    # ---- the classic takeoff: straight up, everyone arrives on the same frame, the fixed average speed
    if spec["takeoff"]["mode"] == "layers":
        t = by["Takeoff"]
        rising = pos[:t.frame_start]
        ok(np.abs(rising[:, :, :2] - pad[None, :, :2]).max() < 1e-9, "%s: a drone moves sideways during takeoff" % label)
        ok(np.all(np.diff(rising[:, :, 2], axis=0) >= -1e-9), "%s: a drone sinks during takeoff" % label)
        top = float(t.points[:, 2].max())
        ok(t.frame_start == 1 + int(math.ceil(top / f32(spec["takeoff"]["velocity"]) * fps)), "%s: takeoff takes %d frames for %.1f m" % (label, t.frame_start - 1, top))
        ok(np.abs(pos[t.frame_start - 1] - t.points).max() < 1e-9, "%s: takeoff does not end in the hover layers" % label)
        low = float(t.points[:, 2].min())
        ok(abs(low - f32(spec["takeoff"]["altitude"])) < 1e-6, "%s: the lowest hover layer is at %.2f m" % (label, low))
        climb = np.diff(rising[:, :, 2], axis=0).max() * fps
        ok(climb <= 1.875 * 1.05 * 1.03, "%s: takeoff climbs at up to %.2f m/s" % (label, climb))
    # ---- the classic return and landing
    rth, land = by["Return to home"], by["Landing"]
    before = board[-3]
    here = before.places_at_end()[np.asarray(before.mapping)]
    home = rth.points[np.asarray(rth.mapping)]
    # the classic rule sizes the return before it pairs drones and places: by the distance of every drone to the place with its own number
    far = float(np.sqrt(((here - rth.points) ** 2).sum(axis=1)).max())
    ok(rth.frame_start == before.frame_end + int(math.ceil(far / f32(spec["landing"]["velocity"]) * fps)), "%s: the return takes %d frames for %.1f m" % (
        label, rth.frame_start - before.frame_end, far))
    ok(np.abs(np.sort(rth.points[:, :2], axis=0) - np.sort(pad[:, :2], axis=0)).max() < 1e-9, "%s: the return does not end above the pad" % label)
    down = pos[rth.frame_start - 1:]
    ok(np.abs(down[:, :, :2] - home[None, :, :2]).max() < 1e-9, "%s: a drone moves sideways while landing" % label)
    ok(np.all(np.diff(down[:, :, 2], axis=0) <= 1e-9), "%s: a drone rises while landing" % label)
    ok(np.abs(pos[-1, :, 2]).max() < 1e-9, "%s: the show does not end on the ground" % label)
    ok(np.abs(np.sort(pos[-1, :, :2], axis=0) - np.sort(pad[:, :2], axis=0)).max() < 1e-9, "%s: the drones do not land on the pad" % label)
    sink = -np.diff(down[:, :, 2], axis=0).min() * fps
    ok(sink <= 1.875 * 1.0 * 1.03, "%s: landing sinks at up to %.2f m/s" % (label, sink))
    # ---- the flights between formations: inside the speed limits, and as close as the planner said, not closer
    v = np.diff(pos, axis=0) * fps
    first_scene = next(e for e in board if getattr(e, "scene", None) is not None)
    span = slice(first_scene.frame_start, before.frame_end - 1) if spec["takeoff"]["mode"] == "layers" else slice(0, before.frame_end - 1)
    vxy = float(np.sqrt(v[span, :, 0] ** 2 + v[span, :, 1] ** 2).max()) if span.stop > span.start else 0.0
    vz = float(np.abs(v[span, :, 2]).max()) if span.stop > span.start else 0.0
    ok(vxy <= L["max_velocity_xy"] * 1.02 and vz <= L["max_velocity_z"] * 1.02, "%s: flights reach %.2f m/s sideways, %.2f m/s up or down" % (label, vxy, vz))
    acc = np.diff(pos[span.start:span.stop + 1], n=2, axis=0) * fps * fps
    peak = float(np.sqrt((acc ** 2).sum(axis=2)).max()) if len(acc) else 0.0
    # The curve that is flown is drawn through five points of the smooth clock, as Skybrush Studio draws it,
    # and peaks up to a fifth above the clock's own acceleration; so flights are sized for the limit
    # divided by 1.2 (plan.ACCEL_MARGIN). Measured the way the flight check measures - on samples a quarter
    # second apart, here starting on every frame in turn - a flight has to stay inside the limit. From
    # frame to frame a flight of a second or two can be a little above it.
    every = max(1, fps // 4)
    sampled = 0.0
    for phase in range(every):
        part = pos[span.start + phase:span.stop + 1:every]
        if len(part) >= 3:
            sampled = max(sampled, float(np.sqrt(((np.diff(part, n=2, axis=0) * (fps / every) ** 2) ** 2).sum(axis=2)).max()))
    ACCEL[0] = max(ACCEL[0], sampled / L["max_acceleration"])
    ok(sampled <= L["max_acceleration"] * 1.001, "%s: flights accelerate at up to %.3f m/s2, measured four times a second" % (label, sampled))
    ok(peak <= L["max_acceleration"] * 1.2, "%s: flights accelerate at up to %.2f m/s2 from frame to frame" % (label, peak))
    if n > 1:
        for note in notes:
            entry = by.get(note["name"]) or by[[k for k in by if k.endswith(note["name"])][0]]
            k = board.index(entry)
            lo = board[k - (3 if note["opened"] else 1)].frame_end
            part = pos[lo - 1:entry.frame_start]
            closest = np.inf
            for p in part:
                d = np.sqrt(((p[:, None, :] - p[None, :, :]) ** 2).sum(axis=2))
                d[np.arange(n), np.arange(n)] = np.inf
                closest = min(closest, float(d.min()))
            ok(closest >= note["clearance"] - 0.02, "%s: flight into %s comes within %.3f m, the planner said %.3f m" % (label, note["name"], closest, note["clearance"]))
    # ---- the same plan twice
    board2, motion2, _ = raghava_plan.plan(spec, planner_for(spec))
    ok([(e.name, e.frame_start, e.duration, list(e.mapping)) for e in board] == [(e.name, e.frame_start, e.duration, list(e.mapping)) for e in board2],
       "%s: planning twice gives two storyboards" % label)
    ok(np.array_equal(motion.positions(frames[::7]), motion2.positions(frames[::7])), "%s: planning twice gives two motions" % label)
    return board[-1].frame_end


def check_return(spec, label):
    """A return into the takeoff's own hover layers (landing "open"): the same layers as after lift-off, the
    safety distance and the limits kept on the whole way down, the landing straight onto the pad."""
    fps, n, L = spec["fps"], spec["drone_count"], spec["limits"]
    board, motion, _notes = raghava_plan.plan(spec, planner_for(spec))
    names = [e.name for e in board]
    by = {e.name: e for e in board}
    opened = "Return to home (gathers)" in by
    ok(names[-2:] == ["Return to home", "Landing"] and (not opened or names[-4:-2] == ["Return to home (opens)", "Return to home (gathers)"]), "%s: storyboard %s" % (label, names))
    for a, b in zip(board, board[1:]):
        ok(b.frame_start > a.frame_end, "%s: %s starts before %s has ended" % (label, b.name, a.name))
    for e in board:
        ok(sorted(e.mapping) == list(range(n)), "%s: the pairing of %s is not one drone per place" % (label, e.name))
    ok(raghava_build.own_check(board, motion) < 1e-6, "%s: drones are off their places while a formation holds" % label)
    t, rth = by["Takeoff"], by["Return to home"]
    f32 = raghava_plan.f32
    lift = t.points - np.array([0.0, 0.0, f32(spec["takeoff"]["altitude"])])
    back = rth.points - np.array([0.0, 0.0, f32(spec["landing"].get("altitude", 10.0))])
    ok(np.abs(lift - back).max() < 1e-5, "%s: the hover layers of the return are not those of the takeoff" % label)
    last = board[-5] if opened else board[-3]
    frames = np.arange(last.frame_end, board[-1].frame_end + 1)
    pos = motion.positions(frames)
    closest = np.inf
    for p in pos[::max(1, fps // 8)]:
        d = np.sqrt(((p[:, None, :] - p[None, :, :]) ** 2).sum(axis=2))
        d[np.arange(n), np.arange(n)] = np.inf
        landed = p[:, 2] < 0.3                      # on the pad the drones stand as close as the pad is laid out
        d[landed, :] = np.inf
        d[:, landed] = np.inf
        closest = min(closest, float(d.min()))
    ok(closest >= L["min_distance"] - 0.02, "%s: drones come within %.3f m on the way home (limit %.2f m)" % (label, closest, L["min_distance"]))
    if opened:
        way = pos[:rth.frame_start - last.frame_end + 1]
        v = np.diff(way, axis=0) * fps
        vxy, vz = float(np.sqrt(v[:, :, 0] ** 2 + v[:, :, 1] ** 2).max()), float(np.abs(v[:, :, 2]).max())
        ok(vxy <= L["max_velocity_xy"] * 1.02 and vz <= L["max_velocity_z"] * 1.02, "%s: the return reaches %.2f m/s sideways, %.2f m/s up or down" % (label, vxy, vz))
        every, sampled = max(1, fps // 4), 0.0
        for phase in range(every):
            part = way[phase::every]
            if len(part) >= 3:
                sampled = max(sampled, float(np.sqrt(((np.diff(part, n=2, axis=0) * (fps / every) ** 2) ** 2).sum(axis=2)).max()))
        ok(sampled <= L["max_acceleration"] * 1.001, "%s: the return accelerates at up to %.3f m/s2" % (label, sampled))
    down = pos[rth.frame_start - last.frame_end:]
    home = rth.points[np.asarray(rth.mapping)]
    ok(np.abs(down[:, :, :2] - home[None, :, :2]).max() < 1e-9, "%s: a drone moves sideways while landing" % label)
    ok(np.all(np.diff(down[:, :, 2], axis=0) <= 1e-9), "%s: a drone rises while landing" % label)
    pad = board[0].points
    ok(np.abs(pos[-1, :, 2]).max() < 1e-9 and np.abs(np.sort(pos[-1, :, :2], axis=0) - np.sort(pad[:, :2], axis=0)).max() < 1e-9, "%s: the drones do not land on the pad" % label)
    ok(-np.diff(down[:, :, 2], axis=0).min() * fps <= 1.875 * 1.0 * 1.03, "%s: landing sinks too fast" % label)
    board2, _m, _ = raghava_plan.plan(spec, planner_for(spec))
    ok([(e.name, e.frame_start, e.duration, list(e.mapping)) for e in board] == [(e.name, e.frame_start, e.duration, list(e.mapping)) for e in board2], "%s: planning twice gives two storyboards" % label)
    return opened


def test_plan():
    rng = __import__("random").Random(7)
    cases = 0
    for n in (1, 2, 3, 7, 24, 60, 150):
        for fps in (24, 25, 30):
            shapes = [ring(n, max(2.0, n * 0.45), 40.0), wall(n, 2.6, 30.0), cloud(n, 3.0, 35.0, rng)]
            check_plan(make_spec(n, shapes, fps=fps), "%d drones at %d fps" % (n, fps))
            cases += 1
    for n in (4, 16, 49):
        check_plan(make_spec(n, [ring(n, max(3.0, n * 0.5), 30.0), wall(n, 2.7, 25.0)], mode="direct"), "%d drones, launch from the floor" % n)
        cases += 1
    # tight formations: the planner has to open them
    n = 64
    tight = [[(i % 8) * 1.85, (i // 8) * 1.85, 40.0] for i in range(n)]
    turned = [[(i // 8) * 1.85, 14.0 - (i % 8) * 1.85, 40.0 + (i % 3) * 1.9] for i in range(n)]
    check_plan(make_spec(n, [tight, turned, ring(n, 30.0, 50.0)], limits={"max_altitude": 150.0}), "tight formations")
    # the old limits, a faster fleet
    check_plan(make_spec(40, [ring(40, 16.0, 60.0), wall(40, 3.0, 40.0)], limits={"min_distance": 2.0, "max_velocity_xy": 10.0, "max_velocity_z": 2.2, "max_acceleration": 4.0, "max_altitude": 150.0}), "fast limits")
    # the acceleration limit decides the length of every flight (fast speed limits, a low acceleration limit):
    # what is flown has to stay inside it all the same
    for accel, fps in ((1.0, 24), (1.0, 25), (1.5, 30), (2.5, 50), (0.7, 24)):
        shapes = [ring(30, 12.0, 40.0), wall(30, 2.8, 30.0), ring(30, 20.0, 60.0), ring(30, 21.5, 61.0), wall(30, 2.8, 31.0)]
        check_plan(make_spec(30, shapes, fps=fps, limits={"max_velocity_xy": 20.0, "max_velocity_z": 20.0, "max_acceleration": accel, "max_altitude": 150.0}),
                   "acceleration of %.1f decides at %d fps" % (accel, fps))
        cases += 1
    # hover layers as a regular pattern of the pad: a distance just under k pitches gives k x k layers
    for need, pitch, k in ((1.4, 1.0, 2), (1.8, 1.0, 2), (2.0, 1.0, 2), (1.8, 1.5, 2), (2.61, 1.0, 3), (1.8, 0.8, 3), (1.8, 0.7, 3), (1.8, 2.0, 1)):
        for n in (25, 100, 137, 300, 1000):
            columns = int(math.ceil(math.sqrt(n)))
            rows = int(math.ceil(n / columns))
            pad = raghava_plan.launch_pad(n, rows, columns, raghava_plan.f32(pitch))
            step = need if need <= pitch else round(math.ceil(need / pitch - 1e-9) * pitch - 0.001, 4)      # server.grid_step
            hover, groups = raghava_plan.hover_layers(pad, 6.0, 5.0, raghava_plan.f32(step))
            cell = [(int(round(p[0] / pitch + (columns - 1) / 2.0)) % k, int(round(p[1] / pitch + (rows - 1) / 2.0)) % k) for p in pad.tolist()]
            ok(max(groups) + 1 == min(k * k, len(set(cell))) and len(set(zip(cell, groups))) == max(groups) + 1,
               "%d drones, %.2f m on a %.1f m pad: %d layers that are not the regular %d x %d pattern" % (n, need, pitch, max(groups) + 1, k, k))
            for g in set(groups):
                mine = hover[np.asarray(groups) == g]
                ok(len(mine) < 2 or raghava_plan.nearest(mine) >= need - 1e-6, "%d drones, %.2f m on a %.1f m pad: a layer holds drones closer than that" % (n, need, pitch))
    for n, need in ((100, 1.4), (200, 1.4), (300, 1.8)):
        spec = make_spec(n, [wall(n, 3.0, 35.0), ring(n, max(4.0, n * 0.45), 45.0)], limits={"min_distance": need, "max_altitude": 200.0})
        spec["takeoff"]["spacing"] = 1.999
        spec["landing"].update(spacing=1.999, layer_height=5.0, open=True)
        check_return(spec, "regular layers, %d drones, %.1f m" % (n, need))
        cases += 1
    # the return into the takeoff's own hover layers: it opens up where it has to
    opened = 0
    for n, fps in ((16, 24), (49, 25), (100, 24), (100, 30), (144, 24), (400, 24)):
        for k, last in enumerate((ring(n, max(4.0, n * 0.45), 45.0), wall(n, 2.7, 30.0), cloud(n, 3.2, 40.0, rng))):
            spec = make_spec(n, [wall(n, 3.0, 35.0), last], fps=fps, limits={"max_altitude": 150.0})
            spec["landing"].update(spacing=float(spec["limits"]["min_distance"]), layer_height=5.0, open=True)
            opened += bool(check_return(spec, "return of %d drones at %d fps, last shape %d" % (n, fps, k + 1)))
            cases += 1
    ok(opened >= 6, "only %d of the returns had to open: the test does not test what it is for" % opened)
    # a flight of a given length, and extra travel time
    spec = make_spec(30, [ring(30, 12.0, 40.0), wall(30, 2.8, 30.0), ring(30, 20.0, 60.0)])
    spec["scenes"][1]["travel"] = 31.0
    spec["scenes"][2]["extra_transition"] = 4.0
    board, _motion, _ = raghava_plan.plan(spec, planner_for(spec))
    by = {e.name: e for e in board}
    ok(by["02 Shape 2"].frame_start - by["01 Shape 1"].frame_end == 31 * 24, "a flight of a given length is not that long")
    plain = make_spec(30, [ring(30, 12.0, 40.0), wall(30, 2.8, 30.0), ring(30, 20.0, 60.0)])
    plain["scenes"][1]["travel"] = 31.0
    board0, _m, _ = raghava_plan.plan(plain, planner_for(plain))
    gap = lambda b: {e.name: e for e in b}["03 Shape 3"].frame_start - {e.name: e for e in b}["02 Shape 2"].frame_end      # noqa: E731
    ok(gap(board) - gap(board0) == 4 * 24, "extra travel time is not added to the flight")
    return "%d shows planned and flown; highest acceleration on a flight %.0f%% of the limit (measured four times a second)" % (cases + 4, 100 * ACCEL[0])


# ---------------------------------------------------------------- 3. lights
def test_lights():
    rng = np.random.default_rng(3)
    # a ramp against a plain loop
    stops = [(0.0, [1.0, 0.0, 0.2], 1.0), (0.3, [0.0, 0.8, 0.0], 0.5), (1.0, [0.1, 0.0, 1.0], 1.0)]
    ramp = raghava_lights.Ramp(stops)
    lin = raghava_lights.srgb_to_linear
    x = np.concatenate([rng.random(500).astype(np.float32), np.array([0.0, 0.3, 1.0, -1.0, 2.0], dtype=np.float32)])
    got = ramp(x)
    worst = 0.0
    for xi, row in zip(x.tolist(), got.tolist()):
        xi = min(max(xi, 0.0), 1.0)
        for (p0, c0, a0), (p1, c1, a1) in zip(stops, stops[1:]):
            if p0 <= xi <= p1:
                f = (xi - p0) / (p1 - p0)
                want = [lin(c0[k]) * (1 - f) + lin(c1[k]) * f for k in range(3)] + [a0 * (1 - f) + a1 * f]
                break
        worst = max(worst, max(abs(a - b) for a, b in zip(row, want)))
    ok(worst < 2e-6, "the colour ramp is off by %.2e" % worst)
    # the blend modes against their formulas
    for mode in raghava_lights.BLEND_MODES:
        src = rng.random((400, 4)).astype(np.float32)
        back = rng.random((400, 4)).astype(np.float32)
        back[:200, 3] = 1.0
        src[::7, 3] = 0.0
        src[3::7, 3] = 1.0
        want = back.astype(np.float64).copy()
        for i in range(len(src)):
            s, b = src[i].astype(np.float64), back[i].astype(np.float64)
            if s[3] <= 0:
                continue
            if mode == "NORMAL" and s[3] >= 1:
                want[i] = s
                continue
            a_over = 1.0 if b[3] >= 1 else 1 - (1 - s[3]) * (1 - b[3])
            a = s[3] if b[3] >= 1 else s[3] / a_over
            mixed = {"NORMAL": s[:3], "MULTIPLY": s[:3] * b[:3], "SCREEN": 1 - (1 - b[:3]) * (1 - s[:3]), "LIGHTEN": np.maximum(b[:3], s[:3])}[mode]
            want[i, :3] = a * mixed + (1 - a) * b[:3]
            want[i, 3] = a_over
        work = back.copy()
        raghava_lights.lay_over(src.copy(), work, mode)
        ok(np.abs(work - want).max() < 3e-6, "blend mode %s is off by %.2e" % (mode, np.abs(work - want).max()))
    # one plain white effect with fades over a black show: the brightness follows the fades frame by frame
    planned = [{"name": "white", "start": 10, "duration": 40, "fade_in": 8, "fade_out": 10, "stops": [(0.0, [1.0, 1.0, 1.0], 1.0), (1.0, [1.0, 1.0, 1.0], 1.0)],
                "blend": "NORMAL", "fn": None}]
    frames = list(range(1, 70))
    out = raghava_lights.render(planned, {}, frames, np.zeros((len(frames), 3, 3)), lambda f: [0, 1, 2], 60, 24)
    for frame, row in zip(frames, out[:, 0, 0].tolist()):
        strength = 0.0
        if 10 <= frame < 50:
            strength = 1.0
            if frame - 10 + 1 < 8:
                strength *= (frame - 10 + 1) / 8
            if 49 - frame < 10:
                strength *= (49 - frame) / 10
        ok(abs(row - round(255 * strength)) <= 1, "fade on frame %d: %d, expected %d" % (frame, row, round(255 * strength)))
    ok(np.all(out[:, :, 0] == out[:, :, 1]) and np.all(out[:, 0] == out[:, 2]), "a plain effect is not the same on every drone")
    return "ramp, 4 blend modes, fades"


# ---------------------------------------------------------------- 3b. the closest drones
def test_closest():
    """The flight check does not measure every pair of drones. Here it is held against the plain way,
    which does: the same closest distance, digit for digit, and the same pairs within a reach."""
    import checks as raghava_checks
    rng = np.random.default_rng(5)

    def plain(p):
        d = np.sqrt(((p[:, None, :] - p[None, :, :]) ** 2).sum(axis=2))
        d[np.arange(len(p)), np.arange(len(p))] = 1e9
        return float(d.min())

    sets = []
    for n in (2, 3, 7, 50, 333, 1200):
        sets.append(rng.random((n, 3)) * 80)                                                                    # a cloud
        sets.append(np.stack([np.full(n, 12.5), rng.random(n) * 90, rng.random(n) * 60], axis=1))                # a wall
        sets.append(np.stack([np.arange(n) % 9 * 2.0, np.arange(n) // 9 * 2.0, np.full(n, 30.0)], axis=1))       # a grid: many equal distances
        sets.append(np.repeat(rng.random((1, 3)) * 50, n, axis=0))                                               # all on one point
        sets.append(np.stack([np.zeros(n), np.zeros(n), np.arange(n) * 1.7], axis=1))                            # a column
        sets.append(np.round(rng.random((n, 3)) * 6, 0) * 3.0)                                                   # many on the same points
    for p in sets:
        p = p.astype(np.float32)
        ok(raghava_checks.closest_two(p) == plain(p), "closest of %d points: %r, the plain way gives %r" % (len(p), raghava_checks.closest_two(p), plain(p)))
        for reach in (0.0, 1.9, 4.4, 30.0, np.inf):
            r = np.float32(reach)
            r0 = p[:, None, :] - p[None, :, :]
            near = (r0 * r0).sum(axis=2) <= r * r
            near[np.arange(len(p)), np.arange(len(p))] = False
            want = {(min(i, j), max(i, j)) for i, j in zip(*(a.tolist() for a in np.nonzero(near)))}
            got, twice = set(), 0
            for i, j in raghava_checks.pairs_within(p, r, at_most=997):
                q = p[i] - p[j]
                inside = (q * q).sum(axis=1) <= r * r
                for x, y in zip(i[inside].tolist(), j[inside].tolist()):
                    twice += (min(x, y), max(x, y)) in got
                    got.add((min(x, y), max(x, y)))
            ok(got == want and not twice, "pairs of %d points within %s m: %d found, %d expected, %d twice" % (len(p), reach, len(got), len(want), twice))
    return "%d sets of points, from 2 to 1200, against measuring every pair" % len(sets)


# ---------------------------------------------------------------- 3c. acceleration
def test_acceleration():
    """The flight check's acceleration against motions whose acceleration is known."""
    import checks as raghava_checks
    fps, step = 24, 6
    frames = list(range(1, 24 * 40 + 1, step))
    t = (np.asarray(frames, dtype=np.float64) - 1) / fps
    limits = dict(LIMITS, max_acceleration=2.0, max_velocity_xy=1000.0, max_velocity_z=1000.0, max_altitude=1e6)
    board = [raghava_plan.Entry("Takeoff grid", "TAKEOFF", np.zeros((2, 3)), 1), raghava_plan.Entry("01 Test", "SHOW", np.zeros((2, 3)), 25, 24 * 40 - 25)]
    scenes = [{"name": "Test", "points": [[0, 0, 0], [0, 0, 0]], "anim": None, "travel": None}]

    def measure(first, second):
        pos = np.zeros((len(frames), 2, 3))
        pos[:, 0], pos[:, 1] = first, second
        report = {"warnings": []}
        c = raghava_checks.flight_check(report, {"fence": None}, pos.astype(np.float32), frames, fps, step, frames[-1], 4, limits, board, scenes, ["01 Test"], {"mode": "layers"})
        return c, report

    still = np.stack([np.full_like(t, 50.0), np.zeros_like(t), np.full_like(t, 30.0)], axis=1)
    # a drone that speeds up evenly along a slanted line: the same acceleration all the way
    for a in (0.5, 1.9, 2.05, 2.2, 6.0):
        way = 0.5 * a * t * t
        c, report = measure(np.stack([0.6 * way, 0.0 * way, 30.0 + 0.8 * way], axis=1), still)
        ok(abs(c["max_acceleration"] - a) <= 0.011 + 2e-4 * a * 40, "even acceleration %.2f measured as %.2f" % (a, c["max_acceleration"]))
        warned = [w for w in report["warnings"] if w.startswith("Acceleration peaks")]
        ok(bool(warned) == (c["max_acceleration"] > 2.0 * 1.05), "acceleration %.2f against a limit of 2.0: %s" % (a, warned or "no warning"))
        ok(len(report["series"]["acceleration"]) == len(report["series"]["t"]) and max(report["series"]["acceleration"]) == c["max_acceleration"], "the chart of the acceleration")
    # a drone on a circle at an even speed: v^2 / r towards the centre (a turn is acceleration too)
    radius, speed = 20.0, 5.0
    turn = np.stack([radius * np.cos(speed / radius * t), radius * np.sin(speed / radius * t), np.full_like(t, 40.0)], axis=1)
    c, report = measure(turn, still)
    ok(abs(c["max_acceleration"] - speed * speed / radius) < 0.02, "a turn of %.2f m/s2 measured as %.2f" % (speed * speed / radius, c["max_acceleration"]))
    # a drone that brakes hard once: found, with its moment
    way = np.where(t < 20.0, 3.0 * t, 60.0 + 3.0 * (t - 20.0) - 0.5 * 4.0 * np.clip(t - 20.0, 0, 0.75) ** 2 - 4.0 * 0.75 * np.clip(t - 20.75, 0, None))
    c, report = measure(np.stack([way, np.zeros_like(t), np.full_like(t, 30.0)], axis=1), still)
    ok(abs(c["max_acceleration"] - 4.0) < 0.05 and 20.0 <= c["max_acceleration_time"] <= 20.75, "braking at 4 m/s2 from 20 s: %.2f at %.1f s" % (c["max_acceleration"], c["max_acceleration_time"]))
    ok(any("Acceleration peaks at 4.0" in w and "in 01 Test" in w for w in report["warnings"]), "the warning names the place: %s" % report["warnings"])
    # nothing moves
    c, report = measure(still, still + np.array([3.0, 0.0, 0.0]))
    ok(c["max_acceleration"] == 0.0 and not report["warnings"], "two still drones: %s %s" % (c["max_acceleration"], report["warnings"]))
    return "even acceleration, a turn, hard braking, standing still"


# ---------------------------------------------------------------- 4. complete builds
def build_in(folder, spec):
    spec = dict(spec, out_dir=folder)
    path = os.path.join(folder, "show_spec.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(spec, f)
    return raghava_build.main(path)


def test_build():
    import io
    import contextlib
    import skyc as raghava_skyc
    folder = tempfile.mkdtemp(prefix="raghava-test-")
    try:
        done = 0
        for n, fps, mode in ((1, 24, "layers"), (12, 24, "layers"), (40, 30, "layers"), (9, 25, "direct")):
            spec = make_spec(n, [ring(n, max(3.0, n * 0.5), 35.0), wall(n, 2.7, 28.0)], fps=fps, mode=mode,
                             fence={"width": 200.0, "depth": 200.0, "height": 110.0, "centre": [0.0, 0.0]})
            with contextlib.redirect_stdout(io.StringIO()):
                report = build_in(folder, spec)
            label = "%d drones at %d fps (%s)" % (n, fps, mode)
            ok(report["ok"] and report["files"].get("skyc") and report["files"].get("preview"), "%s: the build did not finish" % label)
            c = report["check"]
            ok(report["skyc"]["check"]["ok"], "%s: the show file does not read back" % label)
            ok(report["engine"]["hold_error"] < 1e-6, "%s: hold error" % label)
            ok(c["fence"]["outside"] == 0, "%s: outside the flight area" % label)
            ok(n == 1 or c["min_distance"] >= spec["limits"]["min_distance"] / 1.05, "%s: drones come within %s m" % (label, c["min_distance"]))
            ok(not [w for w in report["warnings"] if "speed" in w.lower()], "%s: %s" % (label, report["warnings"]))
            # the file once more, by hand: the same number of drones, a path and a light program each, the right length
            import zipfile
            z = zipfile.ZipFile(os.path.join(folder, "show.skyc"))
            show = json.loads(z.read("show.json"))
            ok(len(show["swarm"]["drones"]) == n, "%s: drones in the file" % label)
            ok(show["settings"]["validation"]["minDistance"] == spec["limits"]["min_distance"], "%s: limits in the file" % label)
            ok(list(show["meta"]["segments"]) == ["takeoff", "show", "landing"], "%s: parts of the show in the file" % label)
            t = json.loads(z.read("drones/Drone 1/trajectory.json"))
            ok(abs(t["points"][-1][0] - c["duration"]) < 0.05 and t["points"][0][0] == 0.0, "%s: the path is not as long as the show" % label)
            ok(t["points"][0][1][2] == 0.0 and t["points"][-1][1][2] == 0.0, "%s: the path does not start and end on the ground" % label)
            import base64
            _keys, ticks = raghava_skyc.decode_lights(base64.b64decode(json.loads(z.read("drones/Drone 1/lights.json"))["data"]))
            ok(abs(ticks / 50.0 - c["duration"]) < 0.05, "%s: the light program is not as long as the show" % label)
            preview = json.load(open(os.path.join(folder, "show_preview.json"), encoding="utf-8"))
            ok(len(preview["positions"]) == preview["frames"] * n * 3 == len(preview["colors"]), "%s: preview size" % label)
            ok(max(preview["colors"]) > 0, "%s: the show is dark" % label)
            z.close()
            done += 1
        # a plan without lights or files
        spec = make_spec(20, [ring(20, 9.0, 35.0)], export={"plan_only": True})
        with contextlib.redirect_stdout(io.StringIO()):
            report = build_in(folder, spec)
        ok(report["ok"] and "skyc" not in report["files"] and report["check"]["duration"] > 0, "plan only")
        # a pad that is too dense for a launch from the floor is refused
        spec = make_spec(9, [ring(9, 5.0, 30.0)], mode="direct")
        spec["takeoff"]["grid_spacing"] = 1.0
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                build_in(folder, spec)
            ok(False, "a dense pad was accepted for a launch from the floor")
        except RuntimeError:
            ok(True, "")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    return "%d complete builds, read back from their show files" % done


# ---------------------------------------------------------------- 5. shows that Blender built
def test_golden():
    import io
    import contextlib
    cases = sorted(glob.glob(os.path.join(HERE, "golden", "*_spec.json")))
    if not cases:
        return "no golden shows in raghava/golden (skipped)"
    folder = tempfile.mkdtemp(prefix="raghava-golden-")
    told = []
    try:
        for path in cases:
            name = os.path.basename(path)[:-len("_spec.json")]
            spec = json.load(open(path, encoding="utf-8"))
            spec.update(raghava_exe=os.path.join(HERE, "raghava.exe"), fx_library=FX_LIBRARY, file_base="show")
            theirs = json.load(open(os.path.join(HERE, "golden", name + "_blender.json"), encoding="utf-8"))
            with contextlib.redirect_stdout(io.StringIO()):
                report = build_in(folder, spec)
            ok(report["timeline"] == theirs["timeline"], "%s: the timeline is not Blender's" % name)
            mine = json.load(open(os.path.join(folder, "show_preview.json"), encoding="utf-8"))
            ok((mine["count"], mine["frames"]) == (theirs["count"], theirs["frames"]), "%s: preview size" % name)
            gap = np.abs(np.asarray(mine["positions"]) - np.asarray(theirs["positions"]))
            ok(int(gap.max()) <= 1, "%s: a drone is %d cm from where Blender has it" % (name, int(gap.max())))
            tint = np.abs(np.asarray(mine["colors"]) - np.asarray(theirs["colors"]))
            library = hashlib.sha1(open(FX_LIBRARY, "rb").read().replace(b"\r\n", b"\n")).hexdigest()
            if library == theirs.get("fx_library_sha1"):        # the looks are the ones the golden show was made with
                ok(int(tint.max()) <= 1, "%s: a colour is %d of 255 from Blender's" % (name, int(tint.max())))
            else:
                tint = np.zeros(1) - 1
            for key in ("min_distance", "max_velocity_xy", "max_velocity_up", "max_velocity_down", "max_altitude", "duration"):
                ok(report["check"][key] == theirs["check"][key], "%s: %s is %s, Blender measured %s" % (name, key, report["check"][key], theirs["check"][key]))
            told.append("%s (%d drones, %.4f%% of places identical, colours %s)" % (name, mine["count"], 100 * float((gap == 0).mean()),
                                                                                  "not compared: the looks library has changed since" if tint.max() < 0 else "identical" if int(tint.max()) == 0 else "within 1"))
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    return "; ".join(told)


if __name__ == "__main__":
    failed = 0
    for test in (test_curves, test_plan, test_lights, test_closest, test_acceleration, test_build, test_golden):
        began = time.time()
        try:
            note = test()
            print("ok    %-14s %5.1f s  %s" % (test.__name__, time.time() - began, note))
        except AssertionError as ex:
            failed += 1
            print("FAIL  %-14s %s" % (test.__name__, ex))
    print("%d checks, %d tests failed" % (CHECKS[0], failed))
    sys.exit(1 if failed else 0)
