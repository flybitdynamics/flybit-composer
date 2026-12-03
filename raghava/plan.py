"""Raghava planner - Flybit Composer.

Turns a show (the composer's spec: fleet, launch pad, limits, the scenes with
their shapes and timing) into the motion of every drone, without Blender:

    1. the launch pad
    2. takeoff: the fleet lifts straight up into hover layers
    3. every scene: the flight into it (pairing of drones and places by the
       Raghava transition planner, opened up where formations are too tight),
       then the hold, with the shape's own animation if it has one
    4. return to home: back above the pad, in layers (with landing "open": into the
       takeoff's own layers, opened up first where that is needed to keep the distance)
    5. landing: straight down, layer after layer

The result is a storyboard (what happens when) and a `Motion` for the Raghava
engine (raghava/engine.py), which then says where every drone is on every frame.

Takeoff, return and landing follow the rules of the classic Skybrush operators
step by step - the same layers, the same speeds, the same frame counts - so a
show planned here flies as the same show built in Blender does. The tests
compare the two (raghava/test_engine.py).

Numbers that Blender keeps as 32-bit floats (coordinates of markers, speeds and
distances typed into an operator) are rounded the same way here, because frame
counts are rounded up from them: 21 m at 1.05 m/s is 480.00002 frames, not 480.
"""

import math
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "blender"))
from engine import BEZIER, Motion  # noqa: E402

PEAK_V = 1.875                                  # the smooth flight (minimum jerk): peak speed and
PEAK_A = 10.0 * math.sqrt(3.0) / 3.0            # peak acceleration, per 1/T and 1/T^2
SEGMENTS = 4                                    # pieces the smooth pull of a target is drawn with

# The length of a flight is worked out for the smooth clock. The curve that is flown is drawn through
# five points of that clock (as Skybrush Studio draws it), and measured on the samples the paths are
# written with (four a second) its acceleration peaks up to 19.9% above the clock's own peak
# (worked out for flights of 1 to 120 s at 24, 25, 30, 50 and 60 frames a second). So a flight is
# sized for the acceleration limit divided by 1.2: what is flown then stays inside the limit. Only
# flights whose length the acceleration decides get longer (by up to a tenth, before the length is
# rounded up to whole seconds); a flight whose length a speed limit decides stays as it is. The
# Blender build gives Skybrush Studio the same number (blender/build_show.py).
ACCEL_MARGIN = 1.2


def planning_acceleration(limit):
    """The acceleration the length of a flight is sized for, from the show's acceleration limit."""
    return float(limit) / ACCEL_MARGIN


def planning_limits(limits):
    """The show's limits as the transition planner gets them: the acceleration is the one flights are sized for."""
    out = dict(limits)
    out["max_acceleration"] = planning_acceleration(limits["max_acceleration"])
    return out


def f32(v):
    return float(np.float32(v))


def points32(points):
    return np.asarray(points, dtype=np.float32).astype(np.float64).reshape(-1, 3)


# ---------------------------------------------------------------- small pieces
def launch_pad(count, rows, columns, spacing):
    """The places on the ground: column after column, each from the audience's right to its left."""
    out = []
    for c in range(columns):
        for r in range(rows):
            out.append(((c - (columns - 1) / 2.0) * spacing, (r - (rows - 1) / 2.0) * spacing, 0.0))
    return points32(out[:count])


def nearest(points):
    p = np.asarray(points, dtype=np.float64)
    best = np.inf
    for lo in range(0, len(p), 512):
        d = ((p[lo:lo + 512, None, :] - p[None, :, :]) ** 2).sum(axis=2)
        d[np.arange(d.shape[0]), np.arange(lo, lo + d.shape[0])] = np.inf
        best = min(best, float(d.min()))
    return math.sqrt(best) if len(p) > 1 else math.inf


def layers(points, min_distance):
    """Splits drones that stand closer than min_distance into groups that keep it: each drone
    goes into the first group in which it is far enough from everyone already there."""
    p = np.asarray(points, dtype=np.float64)
    groups, members = [0] * len(p), []
    limit = min_distance * min_distance
    for i in range(len(p)):
        for g, mine in enumerate(members):
            d = p[mine] - p[i]
            if ((d * d).sum(axis=-1) >= limit).all():
                mine.append(i)
                groups[i] = g
                break
        else:
            groups[i] = len(members)
            members.append([i])
    return groups


def hover_layers(above, base_altitude, layer_height, min_distance):
    """Places straight above the given ones, in as many layers as the safety distance needs."""
    above = np.asarray(above, dtype=np.float64)
    groups = layers(above, min_distance) if nearest(above) < min_distance else [0] * len(above)
    count = max(groups) + 1 if groups else 0
    return points32([(x, y, base_altitude + (count - g - 1) * layer_height) for (x, y, _z), g in zip(above, groups)]), groups


def calm_frames(moves, velocity, limits, fps):
    """Frames of a flight at the speed of the classic return, never quicker than the limits allow."""
    far = max(math.sqrt(float((m ** 2).sum())) for m in np.asarray(moves, dtype=np.float64))
    return int(math.ceil(max(far / velocity, shortest_flight(moves, limits)) * fps))


def shortest_flight(moves, limits):
    """Seconds a smooth flight needs so that no drone exceeds the speed and acceleration limits."""
    moves = np.asarray(moves, dtype=np.float64).reshape(-1, 3)
    if not len(moves):
        return 1.0
    far_xy = float(np.hypot(moves[:, 0], moves[:, 1]).max())
    far = max(math.hypot(*m) for m in moves.tolist())
    up = float(np.clip(moves[:, 2], 0, None).max())
    down = float(np.clip(-moves[:, 2], 0, None).max())
    seconds = 1.0
    if limits["xy"] > 0 and far_xy > 0:
        seconds = max(seconds, PEAK_V * far_xy / limits["xy"])
    if limits["up"] > 0 and up > 0:
        seconds = max(seconds, PEAK_V * up / limits["up"])
    if limits["down"] > 0 and down > 0:
        seconds = max(seconds, PEAK_V * down / limits["down"])
    if limits["accel"] > 0 and far > 0:
        seconds = max(seconds, math.sqrt(PEAK_A * far / limits["accel"]))
    return seconds


def smooth(tau):
    tau = min(max(tau, 0.0), 1.0)
    return ((6.0 * tau - 15.0) * tau + 10.0) * tau * tau * tau


def smooth_slope(tau):
    tau = min(max(tau, 0.0), 1.0)
    return 30.0 * tau * tau * (1.0 - tau) * (1.0 - tau)


def pull_keys(first_frame, leave, arrive):
    """The pull of a target over time: 0 until the drone leaves for it on frame `leave`, 1 from the
    frame it arrives on. In between the smooth clock, drawn through five points (fewer for a very
    short flight) with the slopes of the clock, exactly as the Blender build draws it."""
    keys = []
    if leave > first_frame:
        keys.append([first_frame, 0.0, None, None])
    t0 = max(leave, first_frame)
    keys.append([t0, 0.0, None, None])
    frame = max(arrive, t0 + 1)
    begin = len(keys) - 1
    if frame - t0 >= 3:
        span = frame - t0
        pieces = min(SEGMENTS, max(2, span // 2))
        last = t0
        for i in range(1, pieces + 1):
            sample = round(t0 + i / pieces * span)
            if sample <= last:
                continue
            keys.append([sample, smooth(i / pieces), None, None])
            last = sample
        keys[-1] = [frame, 1.0, None, None] if keys[-1][0] == frame else keys[-1]
        if keys[-1][0] != frame:
            keys.append([frame, 1.0, None, None])
        handle = max(span / (3.0 * (len(keys) - 1 - begin)), 0.5)
        for k in keys[begin:]:
            k[2], k[3] = handle, smooth_slope((k[0] - t0) / span) / span
    else:
        keys.append([frame, 1.0, None, None])
    out = []
    for i, (x, y, handle, slope) in enumerate(keys):
        if handle is None:                       # a point where the pull rests: flat, a third of the way to its neighbours
            left = (x - keys[i - 1][0]) / 3.0 if i else 1.0
            right = (keys[i + 1][0] - x) / 3.0 if i + 1 < len(keys) else 1.0
            out.append([x, y, x - left, y, x + right, y, BEZIER])
        else:
            out.append([x, y, x - handle, y - slope * handle, x + handle, y + slope * handle, BEZIER])
    return np.array(out, dtype=np.float64)


def pose_keys(frames, values):
    """The curve of one coordinate of a moving marker through its poses: a smooth curve through
    every pose (cubic, with the slope at each pose taken from its two neighbours and flattened
    at a turning point so that it never swings past a pose)."""
    x = np.asarray(frames, dtype=np.float64)
    y = np.asarray(values, dtype=np.float64)
    n = len(x)
    slope = np.zeros(n)
    if n > 2:
        d = np.diff(y) / np.diff(x)
        inner = (y[2:] - y[:-2]) / (x[2:] - x[:-2])
        turn = d[:-1] * d[1:] <= 0
        slope[1:-1] = np.where(turn, 0.0, inner)
    out = np.empty((n, 7))
    for i in range(n):
        left = (x[i] - x[i - 1]) / 3.0 if i else 1.0
        right = (x[i + 1] - x[i]) / 3.0 if i + 1 < n else 1.0
        out[i] = [x[i], y[i], x[i] - left, y[i] - slope[i] * left, x[i] + right, y[i] + slope[i] * right, BEZIER]
    return out


# ---------------------------------------------------------------- the plan
class Entry:
    """One part of the show on the storyboard: a formation the fleet is in from frame_start to frame_end."""

    def __init__(self, name, purpose, points, frame_start, duration=1, manual=False):
        self.name, self.purpose, self.manual = name, purpose, manual
        self.points = points32(points)
        self.frame_start, self.duration = int(frame_start), max(1, int(duration))
        self.mapping = None             # place of every drone in this formation
        self.pre = None                 # frames each drone leaves later than the first
        self.post = None                # frames each drone arrives earlier than the last
        self.poses = None               # (frames, [poses, places, 3]) of a shape that moves while it holds

    @property
    def frame_end(self):
        return self.frame_start + self.duration - 1

    def places_at_end(self):
        return self.points if self.poses is None else points32(self.poses[1][-1])


def mapping_at(board):
    """frame -> the place of every drone in the formation that counts on that frame: the one the
    fleet is in, or else the one it has just left."""
    def at(frame):
        before = None
        for e in board:
            if e.frame_start <= frame <= e.frame_end:
                return e.mapping
            if e.frame_end < frame:
                before = e
        return before.mapping if before is not None else None
    return at


def plan(spec, rag, log=None):
    """The storyboard of a show and the motion of its drones.

    spec: the composer's export spec (server.build_spec). rag: a transition planner
    (blender/raghava_bridge.Raghava; despite the folder it needs no Blender).
    Returns (entries, motion, notes) - notes are the records of the transition planner.
    """
    from raghava_bridge import closest_together
    fps = int(spec.get("fps", 24))
    count = int(spec["drone_count"])
    L, T, R = spec["limits"], spec["takeoff"], spec.get("landing", {})
    limits = {"xy": f32(L["max_velocity_xy"]), "up": f32(L["max_velocity_z"]), "down": f32(L["max_velocity_z"]), "accel": f32(planning_acceleration(L["max_acceleration"]))}
    scenes = spec["scenes"]
    first_frame = 1
    columns = int(T.get("columns") or math.ceil(math.sqrt(count)))
    rows = int(T.get("rows") or math.ceil(count / columns))
    pad = launch_pad(count, rows, columns, f32(T["grid_spacing"]))
    if len(pad) != count:
        raise ValueError("The launch pad has %d places for %d drones." % (len(pad), count))
    board = [Entry("Takeoff grid", "TAKEOFF", pad, first_frame)]
    board[0].mapping = list(range(count))
    identity = list(range(count))

    # ---- takeoff: straight up into hover layers, everyone arriving together
    if T.get("mode", "layers") == "layers":
        start = board[0].frame_end + int(float(T.get("delay", 0)) * fps)
        velocity = f32(T.get("velocity") or round(L["max_velocity_z"] / 1.9, 2))
        hover, _groups = hover_layers(pad, f32(T["altitude"]), f32(T.get("layer_height", 5.0)), f32(T.get("spacing") or L["min_distance"]))
        climb = [int(math.ceil((float(h[2] - p[2]) / velocity) * fps)) for p, h in zip(pad, hover)]
        longest = max(climb)
        entry = Entry("Takeoff", "TAKEOFF", hover, start + longest, manual=True)
        entry.mapping = identity[:]
        entry.pre = [longest - c for c in climb]
        board.append(entry)

    def append(name, points, moves):
        """A formation after the last one, as far behind it as the flight into it needs (to the next whole second)."""
        last_frame = board[-1].frame_end
        seconds = shortest_flight(moves, limits)
        new_start = math.ceil(last_frame + seconds * fps)
        entry = Entry(name, "SHOW", points, first_frame + math.ceil((new_start - first_frame) / fps) * fps)
        board.append(entry)
        return entry

    notes, number = [], 0
    for i, sc in enumerate(scenes):
        if sc.get("intro"):
            name = sc["name"]
        else:
            number += 1
            name = "%02d %s" % (number, sc["name"])
        extra = int(round(float(sc.get("extra_transition", 0)) * fps))
        before = board[-1]
        src = before.places_at_end()                     # in the order of the places of the formation before
        tgt = points32(sc["points"])
        timed = sc.get("travel") is not None and i > 0
        # the planner is given the places exactly as the Blender build gives them (the shape's own numbers,
        # not yet rounded to 32 bits): where two pairings are equally good, the last digit decides
        exact = [tuple(float(c) for c in p) for p in sc["points"]]
        res = rag.run([tuple(p) for p in src.tolist()], exact, never_open=timed)
        goal = np.asarray(res["goal"], dtype=np.int64)   # place in this formation of the drone on each place before
        helpers = 0
        flown_from, flown_to = src, tgt[goal]
        if res["open"]["used"]:
            wide_src = points32(rag.opened(src.tolist(), res["open"]["start"], res))
            wide_tgt = points32(rag.opened(exact, res["open"]["goal"], res))
            a = append("%s (opens)" % name, wide_src, wide_src - src)
            a.pair = ("same", None)
            b = append("%s (gathers)" % name, wide_tgt, wide_tgt[goal] - wide_src)
            b.pair = ("goal", goal)
            if extra:
                b.frame_start += extra
            helpers = 2
            flown_from, flown_to = wide_src, wide_tgt[goal]
            entry = append(name, tgt, tgt - wide_tgt)
            entry.pair = ("same", None)
        else:
            entry = append(name, tgt, tgt[goal] - src)
            entry.pair = ("goal", goal)
        note = rag.note(name, res, flown=closest_together(flown_from.tolist(), flown_to.tolist()))
        if timed:
            note["timed"], note["given_seconds"] = True, round(float(sc["travel"]), 2)
        notes.append(note)
        if timed and len(board) > 1:
            entry.frame_start = board[-2].frame_end + max(1, int(round(float(sc["travel"]) * fps))) + extra
        elif extra and not helpers:
            entry.frame_start += extra
        entry.duration = max(1, int(round(float(sc["hold"]) * fps)))
        entry.scene = i
        if sc.get("anim"):
            step = sc["anim"]["dt"] * fps
            frames, poses = [], []
            for k, pose in enumerate(sc["anim"]["frames"]):
                frame = entry.frame_start + int(round(k * step))
                if frame > entry.frame_end:
                    break
                frames.append(frame)
                poses.append(pose)
            entry.poses = (frames, points32(np.asarray(poses).reshape(-1, 3)).reshape(len(frames), -1, 3))

    # ---- who stands where: the pairing of every flight, carried from formation to formation
    for k in range(1, len(board)):
        entry, before = board[k], board[k - 1]
        if entry.manual:
            entry.mapping = identity[:]
            continue
        kind, goal = entry.pair
        entry.mapping = list(before.mapping) if kind == "same" else [int(goal[m]) for m in before.mapping]

    # ---- return to home: back above the pad, in layers
    last = board[-1]
    start = last.frame_end
    here = last.places_at_end()[last.mapping]            # where each drone is
    velocity = f32(R.get("velocity") or round(L["max_velocity_z"] / 1.7, 2))
    home, _groups = hover_layers(pad, f32(R.get("altitude", 10.0)), f32(R.get("layer_height", 5.0)), f32(R.get("spacing") or L["min_distance"]))
    # "open": the hover layers are the takeoff's own (as dense as the pad allows). The flight into them
    # may then open up first, like the flight into a shape: the fleet widens, flies, gathers above the pad.
    res = rag.run([tuple(p) for p in here.tolist()], [tuple(p) for p in home.tolist()], never_open=not R.get("open"))
    goal = [int(g) for g in res["goal"]]
    if res["open"]["used"]:
        wide_here = points32(rag.opened(here.tolist(), res["open"]["start"], res))
        wide_home = points32(rag.opened(home.tolist(), res["open"]["goal"], res))
        a = append("Return to home (opens)", wide_here, wide_here - here)
        a.mapping = identity[:]
        b = append("Return to home (gathers)", wide_home, wide_home[goal] - wide_here)
        b.mapping = goal[:]
        # the long flight home keeps the pace of the classic return where that is the slower one
        b.frame_start = max(b.frame_start, a.frame_end + calm_frames(wide_home[goal] - wide_here, velocity, limits, fps))
        # the last, short flight straight into the layers
        rth = Entry("Return to home", "LANDING", home, b.frame_end + calm_frames(home - wide_home, velocity, limits, fps))
    else:
        longest = max(math.sqrt(float(((s - t) ** 2).sum())) for s, t in zip(here, home))
        rth = Entry("Return to home", "LANDING", home, start + int(math.ceil((longest / velocity) * fps)))
    rth.mapping = goal
    board.append(rth)

    # ---- landing: straight down; drones that stand too close land one group after the other
    start = rth.frame_end
    above = home[rth.mapping]
    land_velocity = f32(R.get("land_velocity", 1.0))
    spacing = f32(R.get("spacing") or L["min_distance"])
    down = [(x, y, 0.0) for x, y, _z in above.tolist()]
    if nearest(down) < spacing:
        groups = layers(above, spacing)
        seconds = [max(0.0, float(p[2]) / land_velocity) for p in above]
        longest_of = [0.0] * (max(groups) + 1)
        for d, g in enumerate(groups):
            longest_of[g] = max(longest_of[g], seconds[d])
        starts = [0.0] * len(longest_of)
        for g in range(1, len(longest_of)):
            starts[g] = starts[g - 1] + longest_of[g - 1] + 5.0          # the motors of a group spin down before the next one comes
        waits = [starts[g] for g in groups]
    else:
        waits = [0.0] * count
        seconds = [float(p[2]) / land_velocity for p in above]
    waits = [int(math.ceil(w * fps)) for w in waits]
    falls = [int(math.ceil(s * fps)) for s in seconds]
    longest = max(w + f for w, f in zip(waits, falls))
    landing = Entry("Landing", "LANDING", down, start + longest, manual=True)
    landing.mapping = identity[:]
    landing.pre = waits
    landing.post = [longest - w - f for w, f in zip(waits, falls)]
    board.append(landing)

    # ---- the motion: every drone's targets and the pull of each
    curves, known = [], {}

    def curve(keys):
        tag = keys.tobytes()
        if tag not in known:
            known[tag] = len(curves)
            curves.append(keys)
        return known[tag]

    target = np.zeros((count, len(board)), dtype=np.int64)
    pull = np.zeros((count, len(board)), dtype=np.int64)
    marker_at = np.zeros((count * len(board), 3))
    marker_curve = np.full((count * len(board), 3), -1, dtype=np.int64)
    always = curve(np.array([[0.0, 1.0, -1.0, 1.0, 1.0, 1.0, 0]], dtype=np.float64))
    for k, entry in enumerate(board):
        base = k * count
        marker_at[base:base + count] = entry.points
        if entry.poses is not None:
            frames, poses = entry.poses
            if len(frames) > 1:
                for m in range(count):
                    for axis in range(3):
                        marker_curve[base + m, axis] = curve(pose_keys(frames, poses[:, m, axis]))
        target[:, k] = base + np.asarray(entry.mapping)
        if k == 0:
            pull[:, k] = always
            continue
        left = board[k - 1].frame_end
        for d in range(count):
            leave = left + (entry.pre[d] if entry.pre else 0)
            arrive = entry.frame_start - (entry.post[d] if entry.post else 0)
            if leave >= arrive:
                raise ValueError("There is not enough time for the flight into %s." % entry.name)
            pull[d, k] = curve(pull_keys(first_frame, leave, arrive))
    names = ["Drone %d" % (i + 1) for i in range(count)]
    motion = Motion(names, pad, target, pull, curves, marker_at, marker_curve, fps, first_frame, board[-1].frame_end)
    return board, motion, notes
