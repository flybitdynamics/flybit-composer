"""Flybit Composer - making a shape safe without changing its design.

A shape is safe to hold when no two drones are closer than the minimum
distance. Three ways to get there are worked out, measured and offered:

  keep     only the crowded drones move apart; the shape keeps its size
  balanced the shape grows a little, then the crowded drones move apart
  enlarge  the whole shape grows; the design stays exactly the same

Every option reports how far drones moved, so the artist sees what changed.
Pure Python (the composer's server has no numpy).
"""

import math


def _closest(points, limit):
    """Closest pair distance, exact below `limit` (spatial hash)."""
    cell = max(limit, 1e-6)
    grid = {}
    for i, p in enumerate(points):
        grid.setdefault((int(p[0] // cell), int(p[1] // cell), int(p[2] // cell)), []).append(i)
    best = float("inf")
    for (cx, cy, cz), members in grid.items():
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for dz in (-1, 0, 1):
                    other = grid.get((cx + dx, cy + dy, cz + dz))
                    if not other:
                        continue
                    for i in members:
                        a = points[i]
                        for j in other:
                            if j > i:
                                d = math.dist(a, points[j])
                                if d < best:
                                    best = d
    return best


def closest_pair(points, hint=4.0):
    limit = hint
    for _ in range(8):
        d = _closest(points, limit)
        if d <= limit:
            return d
        limit *= 2
    return d


def centre_of(points):
    lo = [min(p[k] for p in points) for k in range(3)]
    hi = [max(p[k] for p in points) for k in range(3)]
    return [(lo[k] + hi[k]) / 2 for k in range(3)], lo, hi


def scaled(points, factor, centre):
    return [[centre[k] + (p[k] - centre[k]) * factor for k in range(3)] for p in points]


def plane_of(points):
    """Unit normal of the plane the shape lies in, or None when it is truly 3D.
    Used to keep a flat design flat while drones are moved apart."""
    n = len(points)
    c = [sum(p[k] for p in points) / n for k in range(3)]
    # covariance, then the direction of least spread by power iteration on (trace*I - C)
    cov = [[sum((p[a] - c[a]) * (p[b] - c[b]) for p in points) / n for b in range(3)] for a in range(3)]
    trace = cov[0][0] + cov[1][1] + cov[2][2]
    if trace < 1e-9:
        return None
    m = [[(trace if a == b else 0.0) - cov[a][b] for b in range(3)] for a in range(3)]
    v = [0.577, 0.577, 0.577]
    for _ in range(60):
        w = [sum(m[a][b] * v[b] for b in range(3)) for a in range(3)]
        length = math.sqrt(sum(x * x for x in w)) or 1.0
        v = [x / length for x in w]
    thickness = math.sqrt(max(0.0, sum(v[a] * cov[a][b] * v[b] for a in range(3) for b in range(3))))
    return v if thickness < 0.02 * math.sqrt(trace) + 0.05 else None


def spread_apart(points, target, rounds=900):
    """Moves apart only the drones that are closer than `target`, as little as
    needed: every pair that is too close is pushed along the line between the
    two, half each. Drones with enough room never move."""
    q = [list(p) for p in points]
    normal = plane_of(points)
    goal = target * 1.004
    for _ in range(rounds):
        grid = {}
        for i, p in enumerate(q):
            grid.setdefault((int(p[0] // goal), int(p[1] // goal), int(p[2] // goal)), []).append(i)
        touched = False
        for i, a in enumerate(q):
            cx, cy, cz = int(a[0] // goal), int(a[1] // goal), int(a[2] // goal)
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for dz in (-1, 0, 1):
                        for j in grid.get((cx + dx, cy + dy, cz + dz), ()):
                            if j <= i:
                                continue
                            b = q[j]
                            v = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
                            d = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
                            if d >= target:
                                continue
                            if d < 1e-6:           # two drones on one spot: any direction in the plane will do
                                v = [0.0, 1.0, 0.0] if not normal else [normal[1], -normal[0], 0.0]
                                d = math.sqrt(sum(x * x for x in v)) or 1.0
                                v = [x / d for x in v]
                                d = 0.0
                            else:
                                v = [x / d for x in v]
                            push = (goal - d) / 2
                            for k in range(3):
                                a[k] -= v[k] * push
                                b[k] += v[k] * push
                            touched = True
        if not touched:
            break
    return q


def _measure(before, after, target, mode, label, note, factor=1.0):
    moves = [math.dist(a, b) for a, b in zip(before, after)]
    _c, lo0, hi0 = centre_of(before)
    _c, lo1, hi1 = centre_of(after)
    size0 = max(hi0[1] - lo0[1], math.hypot(hi0[0] - lo0[0], hi0[2] - lo0[2]), 1e-6)
    size1 = max(hi1[1] - lo1[1], math.hypot(hi1[0] - lo1[0], hi1[2] - lo1[2]), 1e-6)
    return {
        "mode": mode, "label": label, "note": note, "scale": round(factor, 3),
        "points": [[round(v, 3) for v in p] for p in after],
        "min_spacing": round(closest_pair(after, target * 2), 2),
        "max_move": round(max(moves), 2), "mean_move": round(sum(moves) / len(moves), 2),
        "moved": sum(1 for m in moves if m > 0.05),
        "growth": round(size1 / size0, 3),
        "top": round(hi1[2], 1), "bottom": round(lo1[2], 1),
        "width": round(hi1[1] - lo1[1], 1),
    }


def options(points, target, animated=False, frames=None):
    """The ways to bring a shape up to `target` metres between drones, each
    measured, with the one that changes the design least recommended."""
    now = closest_pair(points, target * 2)
    for pose in frames or ():          # the tightest moment of the motion decides
        now = min(now, closest_pair(pose, target * 2))
    if now >= target - 0.005:
        return {"already_safe": True, "min_spacing": round(now, 2), "options": [], "recommended": None}
    centre, _lo, _hi = centre_of(points)
    factor = target * 1.004 / max(now, 0.05)
    out = []
    enlarged = scaled(points, factor, centre)
    out.append(_measure(points, enlarged, target, "enlarge", "Enlarge the whole shape",
                        "The design stays exactly the same; it is %d%% bigger in the sky." % round((factor - 1) * 100), factor))
    if not animated:
        keep = spread_apart(points, target)
        out.insert(0, _measure(points, keep, target, "keep", "Keep the size",
                               "Only the crowded drones move apart; everything else stays where it is."))
        half = math.sqrt(factor)
        mixed = spread_apart(scaled(points, half, centre), target)
        m = _measure(points, mixed, target, "balanced", "Balanced",
                     "The shape grows %d%%, then the crowded drones move apart a little." % round((half - 1) * 100), half)
        # how far drones moved against the merely enlarged shape tells how much the design itself changed
        base = scaled(points, half, centre)
        m["max_move"] = round(max(math.dist(a, b) for a, b in zip(base, mixed)), 2)
        m["moved"] = sum(1 for a, b in zip(base, mixed) if math.dist(a, b) > 0.05)
        out.insert(1, m)
    count = len(points)
    by = {o["mode"]: o for o in out}
    if "keep" in by and by["keep"]["moved"] <= 0.4 * count and by["keep"]["max_move"] <= 0.75 * target and by["keep"]["growth"] <= 1.12:
        pick = "keep"
    elif "balanced" in by and by["balanced"]["max_move"] <= 0.6 * target:
        pick = "balanced"
    else:
        pick = "enlarge"
    out = [o for o in out if o["min_spacing"] >= target - 0.02]       # never offer what did not reach the distance
    if pick not in [o["mode"] for o in out]:
        pick = out[-1]["mode"]
    return {"already_safe": False, "min_spacing": round(now, 2), "target": target, "centre": centre,
            "options": out, "recommended": pick, "count": count}
