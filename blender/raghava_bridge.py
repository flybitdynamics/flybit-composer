"""Raghava transition planner inside the Blender build.

Skybrush Studio flies a transition as straight lines on one clock; what it needs
from a planner is the pairing: which drone goes to which place. This module
gives it that pairing from raghava.exe (see raghava/raghava.cpp for the
mathematics) in place of Skybrush Studio Server or the add-on's own matcher,
and keeps a record of every transition it planned: the proof of the pairing,
the exact closest approach, and whether the formations had to open up.

Takeoff, return to home and landing are not touched: they keep Skybrush's own
operators and matcher.
"""

import hashlib
import json
import os
import struct
import subprocess
import tempfile

import numpy as np


def _key(points):
    return hashlib.sha1(np.round(np.asarray(points, dtype=np.float64), 3).tobytes()).hexdigest()


def closest_together(a, g):
    """Exact closest approach of drones flying a[i] -> g[i] on one clock (numpy, any fleet size)."""
    a = np.asarray(a, dtype=np.float64)
    e = np.asarray(g, dtype=np.float64) - a
    n, best = len(a), np.inf
    for lo in range(0, n, 256):
        r0 = a[lo:lo + 256, None, :] - a[None, :, :]
        d = e[lo:lo + 256, None, :] - e[None, :, :]
        dd = (d * d).sum(axis=2)
        s = np.where(dd > 0, -(r0 * d).sum(axis=2) / np.where(dd > 0, dd, 1.0), 0.0).clip(0.0, 1.0)
        p = r0 + d * s[:, :, None]
        dist = (p * p).sum(axis=2)
        dist[np.arange(dist.shape[0]), np.arange(lo, lo + dist.shape[0])] = np.inf
        best = min(best, float(dist.min()))
    return float(np.sqrt(best)) if n > 1 else None


def pair_up(points, known):
    """For every point the index of the nearest known point, and the largest distance found."""
    points, known = np.asarray(points, dtype=np.float64), np.asarray(known, dtype=np.float64)
    near = np.empty(len(points), dtype=np.int64)
    off = 0.0
    for lo in range(0, len(points), 256):
        d = ((points[lo:lo + 256, None, :] - known[None, :, :]) ** 2).sum(axis=2)
        near[lo:lo + 256] = d.argmin(axis=1)
        off = max(off, float(d.min(axis=1).max()))
    return near, float(np.sqrt(off))


class Raghava:
    def __init__(self, exe, limits, floor=3.0, ceiling=150.0):
        if not os.path.isfile(exe):
            raise RuntimeError("The Raghava planner is not there (%s). Build it with raghava/build.bat." % exe)
        self.exe = exe
        self.limits = limits
        self.floor, self.ceiling = float(floor), float(ceiling)
        self.cache = {}
        self.forced = []           # pairings that are already decided: (places, where the drones stand, where each of them goes)
        self.places = []           # the places of the formations built so far, as exact numbers
        self.plans = []            # one record per transition planned
        self.fallback = None       # Skybrush's own matcher, for formations that do not use the whole fleet

    # -------------------------------------------------------------- the planner
    def run(self, source, target, fixed=0.0, never_open=False, reuse=False):
        """Plans source -> target. `goal[i]` of the answer is the place of the drone that stands on source[i]."""
        source = [tuple(float(v) for v in p) for p in source]
        target = [tuple(float(v) for v in p) for p in target]
        order = sorted(range(len(source)), key=lambda i: source[i])       # the answer does not depend on the order the drones are listed in
        tag = (_key([source[i] for i in order]), _key(target), round(float(fixed), 3), bool(never_open))
        other = tag[:3] + (not tag[3],)
        if reuse and tag not in self.cache and other in self.cache:
            tag = other                 # the pairing is the same whether or not the formations may open
        if tag not in self.cache:
            L = self.limits
            tmp = tempfile.mkdtemp(prefix="raghava-")
            req, ans = os.path.join(tmp, "q.bin"), os.path.join(tmp, "a.json")
            try:
                with open(req, "wb") as f:
                    f.write(struct.pack("<8sii10d", b"RGHV2", len(source), 1 if never_open else 0, float(L["min_distance"]),
                                        float(L["max_velocity_xy"]), float(L.get("max_velocity_z_up") or L["max_velocity_z"]), float(L["max_velocity_z"]),
                                        float(L["max_acceleration"]), float(fixed or 0.0), self.floor, self.ceiling, 2.0, 2500.0))
                    f.write(np.asarray([source[i] for i in order], dtype="<f8").tobytes())
                    f.write(np.asarray(target, dtype="<f8").tobytes())
                done = subprocess.run([self.exe, req, ans], capture_output=True, timeout=3600)
                if done.returncode != 0 or not os.path.isfile(ans):
                    raise RuntimeError("The Raghava planner stopped: %s" % (done.stderr.decode("utf-8", "replace").strip() or "no answer"))
                with open(ans, encoding="utf-8") as f:
                    self.cache[tag] = json.load(f)
            finally:
                for path in (req, ans):
                    if os.path.isfile(path):
                        os.remove(path)
                os.rmdir(tmp)
        res = dict(self.cache[tag])
        goal = [0] * len(source)
        for rank, i in enumerate(order):
            goal[i] = res["goal"][rank]
        res["goal"] = goal
        return res

    def opened(self, points, centre, res):
        k, kz = res["open"]["sideways"], res["open"]["up"]
        return [(centre[0] + (p[0] - centre[0]) * k, centre[1] + (p[1] - centre[1]) * k, centre[2] + (p[2] - centre[2]) * kz) for p in points]

    def force(self, come_from, goes_to):
        """The drone standing on come_from[k] flies to goes_to[k]: a pairing that is already decided.
        Both are positions, so it does not matter in which order Blender lists drones or markers."""
        self.forced.append((np.asarray(come_from, dtype=np.float64), np.asarray(goes_to, dtype=np.float64)))

    def remember(self, points):
        """The places of a formation, as they were given to Blender (32-bit floats)."""
        self.places.append(np.asarray(points, dtype=np.float32).astype(np.float64).reshape(-1, 3))

    def exact(self, source):
        """Drones standing on a formation are read from Blender a hair off their places. Where two
        pairings are equally good that hair would decide; so the drones are put back on the places
        themselves before the planner sees them."""
        for known in reversed(self.places):
            if len(known) != len(source):
                continue
            near, off = pair_up(source, known)
            if off <= 0.02 and len(set(near.tolist())) == len(known):
                return [tuple(known[k].tolist()) for k in near]
        return source

    def decided(self, source, target):
        """The decided pairing for exactly these drones and these places, or None."""
        n = len(source)
        for where, to in reversed(self.forced):
            if len(where) != n:
                continue
            place_of, off_t = pair_up(to, target)              # which of Blender's places each decided goal is
            if off_t > 0.02 or len(set(place_of.tolist())) != n:
                continue
            mine, off_s = pair_up(source, where)               # which decided start each of Blender's drones stands on
            if off_s > 0.02 or len(set(mine.tolist())) != n:
                continue
            return [int(place_of[k]) for k in mine]
        return None

    # -------------------------------------------------------------- what Skybrush calls
    def match(self, source, target):
        """Drop-in for Skybrush's point matcher: (for every target the index of its drone, clearance)."""
        n = len(source)
        if n != len(target) or n == 0:
            return self.fallback(source, target)
        goal = self.decided(source, target)
        if goal is None:
            goal = self.run(self.exact(source), target, never_open=True, reuse=True)["goal"]
        back = [None] * n
        for drone, place in enumerate(goal):
            back[place] = drone
        return back, None

    def note(self, name, res, move="flight", source=None, flown=None):
        record = {
            "name": name, "move": move, "drones": res["n"], "method": res["method"],
            "clearance": round(res["clearance"], 3), "as_it_is": round(res["plain"]["clearance"], 3),
            "guaranteed": round(res["guaranteed"], 3), "wanted": round(res["wanted"], 3), "enough": bool(res["enough"]),
            "separation": [round(res["separation_start"], 3), round(res["separation_goal"], 3)],
            "opened": [round(res["open"]["sideways"], 3), round(res["open"]["up"], 3)] if res["open"]["used"] else None,
            "seconds": round(res["travel_seconds"], 2), "proof": res["proof"], "ms": round(res["ms"]["total"], 1),
        }
        if flown is not None:
            record["rechecked"] = round(flown, 3)       # the same number worked out again in Blender, from the places as built
        self.plans.append(record)
        return record


def install(rag):
    """Skybrush's storyboard operators ask Raghava for the pairing. Returns a function that undoes it."""
    from sbstudio.plugin.operators import append_formation_to_storyboard as append_op
    from sbstudio.plugin.operators import recalculate_transitions as recalc_op
    rag.fallback = recalc_op.match_points_locally
    before = [(append_op, append_op.match_points_locally), (recalc_op, recalc_op.match_points_locally)]
    for module, _old in before:
        module.match_points_locally = rag.match

    def undo():
        for module, old in before:
            module.match_points_locally = old
    return undo
