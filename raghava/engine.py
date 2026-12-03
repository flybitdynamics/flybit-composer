"""Raghava engine - Flybit Composer.

Works out where every drone of a show is on every frame, without Blender.

HOW A SHOW MOVES.  A drone follows a list of targets, one per part of the show
(the place on the launch pad, the place in the hover layer after takeoff, its
place in each formation, its place above the pad, its place on the ground). Each
target has a number between 0 and 1 that changes over time, its "pull":

    position = start
    for every target, in order:   position = position + pull * (target - position)

While the pull of a target is 0 the drone ignores it, while it is 1 the drone
sits on it, and while it rises from 0 to 1 the drone flies a straight line from
wherever it was to that target. A pull that has reached 1 stays 1, so the drone
is handed from target to target. A target may itself move (an animated shape).

The pull of a target over time is a curve through a few points in time. Between
two points it is a cubic Bezier piece in (time, value), which is how Blender
stores animation curves; the smooth start and stop of a flight (no jerk at
either end) is drawn with five such points.

This module evaluates those curves and that list. `positions()` gives the place
of every drone on any frames asked for. The motion data it works from is either
written by the Blender build (`dump` in blender/build_show.py: the constraints
and curves exactly as Blender holds them), or made by the composer's own
planner (raghava/plan.py) with no Blender at all.

Only numpy is needed.
"""

import numpy as np

CONSTANT, LINEAR, BEZIER = 0, 1, 2
INTERPOLATION = {"CONSTANT": CONSTANT, "LINEAR": LINEAR, "BEZIER": BEZIER}


# ---------------------------------------------------------------- curves
def _solve_bezier_time(x0, x1, x2, x3, x):
    """For every x the parameter t in [0, 1] with  bezier(x0, x1, x2, x3)(t) = x.
    The x of an animation curve never runs backwards, so there is exactly one t."""
    c0 = x0 - x
    c1 = 3.0 * (x1 - x0)
    c2 = 3.0 * (x0 - 2.0 * x1 + x2)
    c3 = x3 - x0 + 3.0 * (x1 - x2)
    lo = np.zeros_like(x, dtype=np.float64)
    hi = np.ones_like(x, dtype=np.float64)
    t = np.where(x3 > x0, (x - x0) / np.where(x3 > x0, x3 - x0, 1.0), 0.0).clip(0.0, 1.0)
    for _ in range(60):
        f = ((c3 * t + c2) * t + c1) * t + c0
        lo = np.where(f < 0, t, lo)                      # x(t) rises with t: too small -> the answer lies above
        hi = np.where(f > 0, t, hi)
        d = (3.0 * c3 * t + 2.0 * c2) * t + c1
        step = np.where(np.abs(d) > 1e-14, f / np.where(np.abs(d) > 1e-14, d, 1.0), 0.0)
        nt = t - step                                    # Newton, kept inside the bracket by bisection
        t = np.where((nt > lo) & (nt < hi), nt, 0.5 * (lo + hi))
    return t


class Curve:
    """An animation curve: points in time with a value, and how to go from one to the next."""

    def __init__(self, keys):
        """keys: [n, 7] rows of  time, value, left handle (time, value), right handle (time, value), interpolation."""
        k = np.asarray(keys, dtype=np.float64).reshape(-1, 7)
        self.x, self.y = k[:, 0], k[:, 1]
        self.lx, self.ly, self.rx, self.ry = k[:, 2], k[:, 3], k[:, 4], k[:, 5]
        self.mode = k[:, 6].astype(np.int64)

    def __call__(self, frames):
        f = np.asarray(frames, dtype=np.float64)
        n = len(self.x)
        if n == 0:
            return np.zeros_like(f)
        out = np.empty_like(f)
        before, after = f <= self.x[0], f >= self.x[-1]
        out[before] = self.y[0]                         # held before the first and after the last point
        out[after] = self.y[-1]
        mid = ~(before | after)
        if not mid.any() or n == 1:
            return out
        fm = f[mid]
        i = np.clip(np.searchsorted(self.x, fm, side="right") - 1, 0, n - 2)
        mode = self.mode[i]
        x0, y0, x3, y3 = self.x[i], self.y[i], self.x[i + 1], self.y[i + 1]
        val = np.where(mode == CONSTANT, y0, 0.0)
        lin = mode == LINEAR
        if lin.any():
            val = np.where(lin, y0 + (y3 - y0) * (fm - x0) / np.where(x3 > x0, x3 - x0, 1.0), val)
        bez = mode == BEZIER
        if bez.any():
            x1, y1, x2, y2 = self.rx[i], self.ry[i], self.lx[i + 1], self.ly[i + 1]
            # handles that reach past each other in time are shortened, as Blender does
            h1x, h1y, h2x, h2y = x0 - x1, y0 - y1, x3 - x2, y3 - y2
            length, l1, l2 = x3 - x0, np.abs(h1x), np.abs(h2x)
            over = (l1 + l2 > length) & (l1 + l2 > 0)
            fac = np.where(over, length / np.where(l1 + l2 > 0, l1 + l2, 1.0), 1.0)
            x1, y1 = x0 - fac * h1x, y0 - fac * h1y
            x2, y2 = x3 - fac * h2x, y3 - fac * h2y
            t = _solve_bezier_time(x0, x1, x2, x3, fm)
            s = 1.0 - t
            curve = s * s * s * y0 + 3.0 * s * s * t * y1 + 3.0 * s * t * t * y2 + t * t * t * y3
            flat = (np.abs(y0 - y3) < 1.2e-7) & (np.abs(y1 - y2) < 1.2e-7) & (np.abs(y2 - y3) < 1.2e-7)
            val = np.where(bez, np.where(flat, y0, curve), val)
        out[mid] = val
        return out


def evaluate_together(curves, frames):
    """[frames, curves] the values of curves that have their points at the same times and their
    handles at the same times (the three coordinates of the markers of one animated shape, say).
    The time-consuming part of a curve - finding where on a Bezier piece a frame lies - depends
    on those times only, so it is done once for all of them. Every number is worked out by the
    same operations, in the same order, as Curve.__call__ does it for one curve."""
    first = curves[0]
    x, n = first.x, len(first.x)
    f = np.asarray(frames, dtype=np.float64)
    Y = np.stack([c.y for c in curves])                       # [curves, points]
    out = np.empty((len(f), len(curves)), dtype=np.float64)
    if n == 0:
        out[:] = 0.0
        return out
    before, after = f <= x[0], f >= x[-1]
    out[before] = Y[:, 0]
    out[after] = Y[:, -1]
    mid = ~(before | after)
    if not mid.any() or n == 1:
        return out
    LY, RY = np.stack([c.ly for c in curves]), np.stack([c.ry for c in curves])
    fm = f[mid]
    i = np.clip(np.searchsorted(x, fm, side="right") - 1, 0, n - 2)
    mode = first.mode[i]
    x0, x3 = x[i], x[i + 1]
    y0, y3 = Y[:, i].T, Y[:, i + 1].T                         # [frames, curves]
    val = np.where((mode == CONSTANT)[:, None], y0, 0.0)
    lin = mode == LINEAR
    if lin.any():
        val = np.where(lin[:, None], y0 + (y3 - y0) * (fm - x0)[:, None] / np.where(x3 > x0, x3 - x0, 1.0)[:, None], val)
    bez = mode == BEZIER
    if bez.any():
        x1, y1, x2, y2 = first.rx[i], RY[:, i].T, first.lx[i + 1], LY[:, i + 1].T
        h1x, h1y, h2x, h2y = x0 - x1, y0 - y1, x3 - x2, y3 - y2
        length, l1, l2 = x3 - x0, np.abs(h1x), np.abs(h2x)
        over = (l1 + l2 > length) & (l1 + l2 > 0)
        fac = np.where(over, length / np.where(l1 + l2 > 0, l1 + l2, 1.0), 1.0)
        x1, y1 = x0 - fac * h1x, y0 - fac[:, None] * h1y
        x2, y2 = x3 - fac * h2x, y3 - fac[:, None] * h2y
        t = _solve_bezier_time(x0, x1, x2, x3, fm)
        s = 1.0 - t
        curve = (s * s * s)[:, None] * y0 + (3.0 * s * s * t)[:, None] * y1 + (3.0 * s * t * t)[:, None] * y2 + (t * t * t)[:, None] * y3
        flat = (np.abs(y0 - y3) < 1.2e-7) & (np.abs(y1 - y2) < 1.2e-7) & (np.abs(y2 - y3) < 1.2e-7)
        val = np.where(bez[:, None], np.where(flat, y0, curve), val)
    out[mid] = val
    return out


# ---------------------------------------------------------------- the motion of a show
class Motion:
    """The motion data of a show.

    names        drone names
    start        [drones, 3] where each drone is before any target pulls it
    target       [drones, levels] index of the marker each drone follows at each level (-1: none)
    pull         [drones, levels] index of the curve of that pull
    curves       list of key arrays (see Curve)
    marker_at    [markers, 3] the place of every marker (for a moving one: where it is when not animated)
    marker_curve [markers, 3] index of the curve of its x, y, z, or -1 where it does not move
    """

    def __init__(self, names, start, target, pull, curves, marker_at, marker_curve, fps, first, last):
        self.names = list(names)
        self.start = np.asarray(start, dtype=np.float64)
        self.target = np.asarray(target, dtype=np.int64)
        self.pull = np.asarray(pull, dtype=np.int64)
        self.curves = [Curve(k) for k in curves]
        self.marker_at = np.asarray(marker_at, dtype=np.float64)
        self.marker_curve = np.asarray(marker_curve, dtype=np.int64)
        self.fps, self.first, self.last = float(fps), int(first), int(last)

    @classmethod
    def load(cls, path):
        z = np.load(path, allow_pickle=False)
        offsets = z["curve_offsets"]
        curves = [z["curve_keys"][offsets[i]:offsets[i + 1]] for i in range(len(offsets) - 1)]
        return cls([str(n) for n in z["names"]], z["start"], z["target"], z["pull"], curves, z["marker_at"], z["marker_curve"],
                   float(z["fps"]), int(z["first"]), int(z["last"]))

    def save(self, path):
        keys = [np.column_stack([c.x, c.y, c.lx, c.ly, c.rx, c.ry, c.mode.astype(np.float64)]) for c in self.curves]
        offsets = np.concatenate([[0], np.cumsum([len(k) for k in keys])]).astype(np.int64)
        np.savez_compressed(path, names=np.array(self.names), start=self.start, target=self.target, pull=self.pull,
                            curve_keys=np.concatenate(keys) if keys else np.zeros((0, 7)), curve_offsets=offsets,
                            marker_at=self.marker_at, marker_curve=self.marker_curve, fps=self.fps, first=self.first, last=self.last)

    def positions(self, frames, chunk=256):
        """[frames, drones, 3] where every drone is on each of the frames."""
        frames = np.asarray(frames, dtype=np.float64)
        n, levels = self.target.shape
        out = np.empty((len(frames), n, 3), dtype=np.float64)
        used = np.unique(self.pull[self.target >= 0])
        moving = np.unique(self.marker_curve[self.marker_curve >= 0])
        # the curves of moving markers, grouped by their points in time: each group is worked out in one go
        column = np.full(len(self.curves), -1, dtype=np.int64)
        column[moving] = np.arange(len(moving))
        groups = {}
        for c in moving:
            k = self.curves[c]
            groups.setdefault((k.x.tobytes(), k.lx.tobytes(), k.rx.tobytes(), k.mode.tobytes()), []).append(int(c))
        for lo in range(0, len(frames), chunk):
            f = frames[lo:lo + chunk]
            pulls = {int(c): self.curves[c](f) for c in used}
            moved = np.empty((len(f), len(moving)), dtype=np.float64)
            for members in groups.values():
                moved[:, column[members]] = evaluate_together([self.curves[c] for c in members], f)
            p = np.broadcast_to(self.start, (len(f), n, 3)).copy()
            for k in range(levels):
                tgt = self.target[:, k]
                on = np.flatnonzero(tgt >= 0)
                if not len(on):
                    continue
                m = tgt[on]
                where = np.broadcast_to(self.marker_at[m], (len(f), len(on), 3)).copy()
                mc = self.marker_curve[m]
                for axis in range(3):
                    col = mc[:, axis]
                    own = np.flatnonzero(col >= 0)
                    if len(own):
                        where[:, own, axis] = moved[:, column[col[own]]]
                pid = self.pull[on, k]
                w = np.empty((len(f), len(on)), dtype=np.float64)
                for c in np.unique(pid):
                    w[:, pid == c] = pulls[int(c)][:, None]
                p[:, on] += w[:, :, None] * (where - p[:, on])
            out[lo:lo + chunk] = p
        return out
