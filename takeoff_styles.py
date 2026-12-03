"""Takeoff formations for Flybit Composer ("sky forms").

A takeoff style is a short list of *formations* (stages) the fleet flies into
right after lift-off: a cylinder, a pyramid, a blooming lotus, a rolling wave...
This module only produces the formation points. Every movement - the lift-off,
the flight into each stage and on to the first shape - is planned by Skybrush
Studio inside Blender, exactly like any other formation of the show.

Two promises hold for every style and every fleet size:

* exactly ``count`` points per stage, and
* no two points of a stage closer than ``spacing`` metres (measured, and the
  stage is scaled up if the measurement falls short).

Why spacing matters beyond the hold itself: Skybrush moves all drones of a
synchronized transition along straight lines with the same timing, matched so
that the summed squared travel is minimal. For such a transition two drones
can never come closer than a*b/sqrt(a*a + b*b), where a and b are the closest
spacings of the two formations. With both at 3 m that is 2.12 m, so a 2 m
safety distance is respected between the stages of a style.

Coordinates follow the Flybit shows: X is depth (audience looks along +X),
Y is left/right, Z is up. Forms are centred over the takeoff grid.
"""

import math

TAU = 2.0 * math.pi


# --------------------------------------------------------------------------
# paths: where drones may sit. A style is a list of paths; drones are shared
# out between the paths and spread evenly along each one.
# --------------------------------------------------------------------------

class Path:
    """kind: 'closed' loop, 'open' (both ends used), 'half' (start used, end
    left free for the next path) or 'point'."""

    def __init__(self, kind, length, cap, at):
        self.kind, self.length, self.cap, self.at = kind, length, max(0, int(cap)), at

    def points(self, n):
        if n <= 0:
            return []
        if self.kind == "point" or self.length <= 1e-9:
            return [self.at(0.0)] if self.kind == "point" else [self.at(0.5)][:n]
        if self.kind == "open":
            return [self.at(0.5)] if n == 1 else [self.at(i / (n - 1.0)) for i in range(n)]
        return [self.at(i / float(n)) for i in range(n)]


def _chord_cap(radius, spacing):
    """How many points fit on a full circle with chords >= spacing."""
    if 2.0 * radius < spacing:
        return 1
    return max(1, int(math.pi / math.asin(min(1.0, spacing / (2.0 * radius))) + 1e-9))


def circle(radius, z, spacing, phase=0.0, frame=None):
    """Horizontal ring (or a ring in another frame: frame(u, v, w) -> xyz)."""
    def at(t, r=radius, z=z, phase=phase):
        a = phase + TAU * t
        p = (r * math.cos(a), r * math.sin(a), z)
        return frame(*p) if frame else p
    cap = _chord_cap(radius, spacing)
    if cap == 1:
        return Path("point", 0.0, 1, lambda t: (frame(0.0, 0.0, z) if frame else (0.0, 0.0, z)))
    return Path("closed", TAU * radius, cap, at)


def segment(a, b, spacing, kind="open"):
    length = math.dist(a, b)
    def at(t, a=a, b=b):
        return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)
    cap = int(length / spacing + 1e-9) + (1 if kind == "open" else 0)
    return Path(kind, length, cap, at)


def polyline(pts, spacing, closed=False, slack=1.04):
    """Arc-length parametrised polyline through pts (3D)."""
    pts = list(pts) + ([pts[0]] if closed else [])
    seg = [math.dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1)]
    total = sum(seg)
    cum = [0.0]
    for s in seg:
        cum.append(cum[-1] + s)

    def at(t, pts=pts, cum=cum, total=total):
        target = max(0.0, min(1.0, t)) * total
        lo, hi = 0, len(cum) - 1
        while hi - lo > 1:
            mid = (lo + hi) // 2
            if cum[mid] <= target:
                lo = mid
            else:
                hi = mid
        span = cum[lo + 1] - cum[lo]
        f = (target - cum[lo]) / span if span > 1e-12 else 0.0
        a, b = pts[lo], pts[lo + 1]
        return (a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f)

    cap = int(total / (spacing * slack) + 1e-9) + (0 if closed else 1)
    return Path("closed" if closed else "open", total, cap, at)


def point(p):
    return Path("point", 0.0, 1, lambda t, p=p: p)


def polygon_ring(radius, z, sides, spacing, phase=0.0):
    """Regular polygon with a drone on every corner."""
    side = 2.0 * radius * math.sin(math.pi / sides)
    if side < spacing:
        return [circle(radius, z, spacing, phase)]
    corners = [(radius * math.cos(phase + TAU * i / sides), radius * math.sin(phase + TAU * i / sides), z)
               for i in range(sides)]
    return [segment(corners[i], corners[(i + 1) % sides], spacing, "half") for i in range(sides)]


# --------------------------------------------------------------------------
# sharing drones out and checking the result
# --------------------------------------------------------------------------

def _allocate(paths, n):
    caps = [p.cap for p in paths]
    total = sum(caps)
    if total < n:
        return None
    excess = total - n
    take = [c - (excess * c) // total for c in caps]
    left = sum(take) - n
    order = sorted(range(len(paths)), key=lambda i: -caps[i])
    i = 0
    while left > 0:
        k = order[i % len(order)]
        if take[k] > (1 if caps[k] > 1 else 0) or i >= 4 * len(order):
            if take[k] > 0:
                take[k] -= 1
                left -= 1
        i += 1
    return take


def closest_pair(points, cell):
    """Smallest distance between two points, exact below ``cell`` (points
    farther apart than that are not compared). O(n) with a spatial hash."""
    grid = {}
    inv = 1.0 / cell
    for i, p in enumerate(points):
        grid.setdefault((int(math.floor(p[0] * inv)), int(math.floor(p[1] * inv)), int(math.floor(p[2] * inv))), []).append(i)
    best = cell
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


def _fill(builder, n, spacing, room):
    """Smallest size of the form that holds n drones, then the points."""
    lo, hi = spacing * 0.5, spacing * 2.0
    for _ in range(40):
        if sum(p.cap for p in builder(hi, spacing, room)) >= n:
            break
        lo, hi = hi, hi * 1.6
    for _ in range(26):
        mid = (lo + hi) / 2.0
        if sum(p.cap for p in builder(mid, spacing, room)) >= n:
            hi = mid
        else:
            lo = mid
    paths = builder(hi, spacing, room)
    take = _allocate(paths, n)
    pts = []
    for path, k in zip(paths, take):
        pts.extend(path.points(k))
    return pts


def stage_place(pts, flat, centre, tilt_deg, top, floor=12.0):
    """Puts a shape where the Flybit shows fly their pictures: centred over
    the pad at the show altitude and, for flat designs, leaning toward the
    audience by the show tilt (the reference show: 30 degrees, centre 88 m).
    Shapes too tall for that are lowered as far as the floor allows."""
    lo = [min(p[k] for p in pts) for k in range(3)]
    hi = [max(p[k] for p in pts) for k in range(3)]
    cx, cy, cz = [(lo[k] + hi[k]) / 2.0 for k in range(3)]
    ca, sa = math.cos(math.radians(tilt_deg)), math.sin(math.radians(tilt_deg))
    out = []
    for p in pts:
        x, y, z = p[0] - cx, p[1] - cy, p[2] - cz
        if flat and tilt_deg:
            x, z = x * ca - z * sa, x * sa + z * ca      # top leans toward -X, the audience
        out.append([x, y, z])
    zlo, zhi = min(p[2] for p in out), max(p[2] for p in out)
    z0 = centre
    if z0 + zhi > top:
        z0 = top - zhi
    if z0 + zlo < floor:
        z0 = floor - zlo
    return [[round(p[0], 3), round(p[1], 3), round(p[2] + z0, 3)] for p in out]


def _finish(pts, spacing, base, top, flat=False, centre=None, tilt=0.0):
    """Centre over the grid, enforce the spacing, then place it in the sky:
    on the base altitude, or (centre given) like the shapes of the show."""
    d = closest_pair(pts, spacing * 1.5)
    k = 1.0
    if d < spacing:
        k = spacing / d * 1.002
    cx = (min(p[0] for p in pts) + max(p[0] for p in pts)) / 2.0
    cy = (min(p[1] for p in pts) + max(p[1] for p in pts)) / 2.0
    zmin = min(p[2] for p in pts)
    out = [[(p[0] - cx) * k, (p[1] - cy) * k, base + (p[2] - zmin) * k] for p in pts]
    if centre is not None:
        return stage_place(out, flat, centre, tilt, top)
    zmax = max(p[2] for p in out)
    if zmax > top:
        # too tall after the safety scale: lower it as far as the base allows
        shift = min(zmax - top, max(0.0, base - 8.0))
        for p in out:
            p[2] -= shift
    return [[round(v, 3) for v in p] for p in out]


# --------------------------------------------------------------------------
# the forms. builder(g, s, room): g = size in metres, s = spacing,
# room = vertical room available. Returns paths (not yet at the final altitude).
# --------------------------------------------------------------------------

def _cylinder(g, s, room):
    levels = max(2, min(int(room / s) + 1, int(round(2.6 * g / s)) + 1))
    return [circle(g, k * s, s, phase=k * 0.5 * s / max(g, s)) for k in range(levels)]


def _pyramid(g, s, room):
    want = max(2, int(round(g / s)))
    levels = min(want, max(2, int(room / s)))
    shells = 1 + (want - levels)          # hollow until it runs out of height
    paths = []
    for k in range(levels + 1):
        for j in range(shells):
            a = (levels - k - j) * s       # half side of this square
            z = k * s
            if a < -1e-9:
                break
            if a < s * 0.25:
                paths.append(point((0.0, 0.0, z)))
                break
            corners = [(a, a, z), (-a, a, z), (-a, -a, z), (a, -a, z)]
            paths.extend(segment(corners[i], corners[(i + 1) % 4], s, "half") for i in range(4))
    return paths


def _vortex(g, s, room):
    levels = max(3, min(int(room / s) + 1, int(round(3.0 * g / s))))
    r0 = max(s * 0.6, 0.16 * g)
    return [circle(r0 + (g - r0) * (k / (levels - 1.0)) ** 1.7, k * s, s, phase=k * 0.42) for k in range(levels)]


def _helix(g, s, room):
    pitch = 3.0 * s                          # 1.5 x spacing between the two strands
    turns = max(1.5, min(room / pitch, 7.0 * g / pitch))
    height = turns * pitch
    length = turns * math.hypot(TAU * g, pitch)
    paths = []
    for strand in (0.0, math.pi):
        def at(t, strand=strand):
            a = strand + TAU * turns * t
            return (g * math.cos(a), g * math.sin(a), height * t)
        paths.append(Path("open", length, int(length / (s * 1.03)) + 1, at))
    if g >= 2.0 * s:                         # the rungs of the ladder
        rungs = int(height / s)
        for j in range(1, rungs):
            z = j * s
            a = TAU * z / pitch
            ex, ey = math.cos(a), math.sin(a)
            inner = g - s * 1.05
            paths.append(segment((-inner * ex, -inner * ey, z), (inner * ex, inner * ey, z), s * 1.0))
    return paths


def _globe(g, s, room):
    radius = min(g, room / 2.0)
    shells = 1 + int(max(0.0, g - radius) / s)
    paths = []
    for j in range(shells):
        r = radius - j * s
        if r < s * 0.5:
            paths.append(point((0.0, 0.0, radius)))
            break
        bands = max(2, int(math.pi * r / (s * 1.02)))
        for k in range(bands):
            theta = (k + 0.5) * math.pi / bands
            paths.append(circle(r * math.sin(theta), radius + r * math.cos(theta), s, phase=k * 0.9 + j))
    return paths


def _wave(phase, lift):
    def build(g, s, room):
        amp, wavelength = 1.2 * s, 10.0 * s
        slope = TAU * amp / wavelength
        dz = s * math.sqrt(1.0 + slope * slope) * 1.03
        rows = max(2, min(int((room - 2 * amp - lift) / dz) + 1, int(round(g / (2.2 * dz)))))
        steps = max(24, int(g / (0.25 * s)))
        paths = []
        for k in range(rows):
            row = [(0.0, -g / 2.0 + g * i / steps,
                    lift + amp + k * dz + amp * math.sin(TAU * (-g / 2.0 + g * i / steps) / wavelength + phase))
                   for i in range(steps + 1)]
            paths.append(polyline(row, s, slack=1.02))
        return paths
    return build


def _starburst(g, s, room):
    radius = min(g, room / 2.0)
    r_in = max(1.4 * s, 0.34 * radius)
    sep = 1.22 * s / r_in                    # angle between neighbouring rays
    rays = max(6, int(4.0 * math.pi * 0.78 / (sep * sep)))
    golden = math.pi * (3.0 - math.sqrt(5.0))
    paths = [point((0.0, 0.0, radius))]
    reach = g                                # rays grow sideways once height runs out
    for i in range(rays):
        z = 1.0 - 2.0 * (i + 0.5) / rays
        r = math.sqrt(max(0.0, 1.0 - z * z))
        d = (r * math.cos(golden * i), r * math.sin(golden * i), z)
        length = radius if abs(z) > 0.7 else min(reach, radius / max(abs(z), 1e-6))
        paths.append(segment((d[0] * r_in, d[1] * r_in, radius + d[2] * r_in),
                             (d[0] * length, d[1] * length, radius + d[2] * length), s))
    return paths


def _tilt(angle):
    """Lean a form toward the audience: rotate about the Y axis."""
    ca, sa = math.cos(angle), math.sin(angle)
    return lambda x, y, z: (x * ca - z * sa, y, x * sa + z * ca)


def _lotus(opened):
    def build(g, s, room):
        petals = 8
        dip = 0.16                           # how far the petals pull a ring inwards
        step = s / (1.0 - dip) * 1.03        # ring to ring, along the profile
        # Lean toward the audience as far as the sky allows; a very large
        # flower lies flatter, and a very large bud is squatter, to stay under
        # the altitude limit.
        reach = 2.0 * g if opened else 1.24 * g      # widest ring, edge to edge
        lean, deep = math.radians(58 if opened else 40), (0.22 if opened else 1.15)
        while reach * math.sin(lean) + deep * g * math.cos(lean) > 0.78 * room and (deep > 0.3 or lean > 0.08):
            if deep > 0.3:
                deep *= 0.94
            else:
                lean *= 0.94
        tilt = _tilt(-lean)
        depth = deep * g
        # profile of the flower from the heart outwards: (radius, height)
        def profile(u):
            if opened:
                return (g * (0.10 + 0.90 * u), depth * u ** 2.0)
            return (g * (0.10 + 0.52 * math.sin(math.pi * min(u, 0.97) ** 0.85)), depth * u)
        samples = [profile(i / 400.0) for i in range(401)]
        rings, travelled, last = [samples[0]], 0.0, samples[0]
        for cur in samples[1:]:
            travelled += math.dist(last, cur)
            last = cur
            if travelled >= step:
                rings.append(cur)
                travelled = 0.0
        paths = []
        for k, (r, z) in enumerate(rings):
            if r < s * 0.6:
                paths.append(point(tilt(0.0, 0.0, z)))
                continue
            n = max(48, int(TAU * r / (0.2 * s)))
            loop = []
            for i in range(n):
                a = TAU * i / n
                m = 1.0 - dip + dip * abs(math.cos(petals * a / 2.0)) ** 0.8
                loop.append(tilt(r * m * math.cos(a), r * m * math.sin(a), z))
            paths.append(polyline(loop, s, closed=True, slack=1.05))
        return paths
    return build


def _diamond(g, s, room):
    radius = min(g, room / 1.25)
    shells = 1 + int(max(0.0, g - radius) / (s * 1.1))
    step = s / math.cos(math.pi / 8.0) * 1.02
    paths = []
    for j in range(shells):
        r_max = radius - j * s * 1.1
        if r_max < s:
            break
        low, high = 0.86 * r_max, 0.36 * r_max      # pavilion below the girdle, crown above
        table = 0.55 * r_max
        z0 = j * s * 1.1
        paths.append(point((0.0, 0.0, z0)))
        n = max(1, int(math.hypot(r_max, low) / step))
        for k in range(1, n + 1):
            paths.extend(polygon_ring(r_max * k / n, z0 + low * k / n, 8, s, phase=math.pi / 8))
        n = max(1, int(math.hypot(r_max - table, high) / step))
        for k in range(1, n + 1):
            paths.extend(polygon_ring(r_max + (table - r_max) * k / n, z0 + low + high * k / n, 8, s, phase=math.pi / 8))
        r = table - step
        while r > s * 0.5:                          # the flat table on top
            paths.extend(polygon_ring(r, z0 + low + high, 8, s, phase=math.pi / 8))
            r -= step
    return paths


def _galaxy(g, s, room):
    arms = 2 if g < 22 * s else 3 if g < 40 * s else 4
    gap = 1.22 * s                                   # between neighbouring arms
    b = gap * arms / TAU
    r0 = max(1.3 * s, s / (2.0 * math.sin(math.pi / arms)) * 1.25)
    lean = max(math.radians(28), math.acos(min(1.0, room / (2.0 * g))) if g > 0 else 0.0)
    cl, sl = math.cos(lean), math.sin(lean)
    paths = [point((0.0, 0.0, g * cl))]
    for arm in range(arms):
        pts, theta = [], 0.0
        while True:
            r = r0 + b * theta
            if r > g:
                break
            a = theta + TAU * arm / arms
            u, v = r * math.cos(a), r * math.sin(a)
            pts.append((v * sl, -u, g * cl + v * cl))
            theta += 0.2 * s / max(r, s)
        if len(pts) >= 2:
            paths.append(polyline(pts, s, slack=1.03))
    return paths


def _crown(g, s, room):
    spikes = max(5, min(12, int(round(TAU * g / (9.0 * s)))))
    band = max(2, int(round(0.28 * g / s)))
    rise = max(2, min(int(round(0.95 * g / s)), int(room / s) - band))
    paths = [circle(g, k * s, s, phase=k * 0.5 * s / max(g, s)) for k in range(band)]
    sector = math.pi / spikes
    for k in range(1, rise + 1):
        half = sector * (1.0 - k / float(rise)) - 0.55 * s / g
        z = (band - 1 + k) * s
        for j in range(spikes):
            mid = TAU * j / spikes
            if half <= 0.5 * s / g:
                if k == rise or half > -0.5 * s / g:
                    paths.append(point((g * math.cos(mid), g * math.sin(mid), z)))
                continue
            length = 2.0 * half * g
            def at(t, mid=mid, half=half, z=z):
                a = mid - half + 2.0 * half * t
                return (g * math.cos(a), g * math.sin(a), z)
            paths.append(Path("open", length, int(length / (s * 1.03)) + 1, at))
    for j in range(spikes):                          # a jewel above every spike
        mid = TAU * j / spikes
        paths.append(point((g * math.cos(mid), g * math.sin(mid), (band + rise) * s)))
    return paths


def _rainbow(g, s, room):
    outer = min(g, room)
    layers = 1 if g <= room else int(math.ceil((g / room) ** 2))
    inner = 0.56 * outer
    paths = []
    for layer in range(layers):
        x = (layer - (layers - 1) / 2.0) * s
        r = inner
        while r <= outer + 1e-9:
            def at(t, r=r, x=x):
                a = math.pi * t
                return (x, r * math.cos(a), r * math.sin(a))
            length = math.pi * r
            paths.append(Path("open", length, int(length / (s * 1.02)) + 1, at))
            r += s
    return paths


def _wings(lo_deg, hi_deg):
    """A pair of wings as fans of feathers; folded and open are two formations."""
    def build(g, s, room):
        reach = min(g, room / 1.7)
        layers = 1 if g <= reach else int(math.ceil((g / reach) ** 2))
        r0 = max(1.5 * s, 0.3 * reach)
        step = 1.15 * s / r0
        a0, a1 = math.radians(lo_deg), math.radians(hi_deg)
        feathers = max(3, int((a1 - a0) / step) + 1)
        paths = []
        for layer in range(layers):
            x = (layer - (layers - 1) / 2.0) * s
            for side in (1.0, -1.0):
                for j in range(feathers):
                    t = j / (feathers - 1.0)
                    a = a0 + (a1 - a0) * t
                    length = reach * (0.5 + 0.5 * math.sin(math.pi * (0.15 + 0.85 * t)))
                    ey, ez = side * math.cos(a), math.sin(a)
                    paths.append(segment((x, side * s + ey * r0, ez * r0), (x, side * s + ey * (r0 + length), ez * (r0 + length)), s))
            paths.append(segment((x, 0.0, -0.75 * reach), (x, 0.0, 0.3 * reach), s))      # the body
        return paths
    return build


def _heart(grow):
    """A heart filled with rows of drones; `grow` > 1 spreads the same layout
    wider, which is the beat."""
    def build(g, s, room):
        s2 = s * grow
        size = min(g, room / 1.8)
        layers = 1 if g <= size else int(math.ceil((g / size) ** 2))
        outline = []
        for i in range(360):
            t = TAU * i / 360
            outline.append((16 * math.sin(t) ** 3 / 17.0 * size,
                            (13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t)) / 17.0 * size))
        paths = []
        for layer in range(layers):
            x = (layer - (layers - 1) / 2.0) * s2
            z = -size
            while z <= size:
                hits = []
                for i in range(len(outline)):
                    (u0, v0), (u1, v1) = outline[i], outline[(i + 1) % len(outline)]
                    if (v0 <= z < v1) or (v1 <= z < v0):
                        hits.append(u0 + (u1 - u0) * (z - v0) / (v1 - v0))
                hits.sort()
                for j in range(0, len(hits) - 1, 2):
                    if hits[j + 1] - hits[j] < 1e-6:
                        continue
                    if j and hits[j] - hits[j - 1] < s2:      # the two lobes stay a spacing apart
                        hits[j] = hits[j - 1] + s2
                        if hits[j] >= hits[j + 1]:
                            continue
                    paths.append(segment((x, hits[j], z), (x, hits[j + 1], z), s2))
                z += s2
        return paths
    return build


# --------------------------------------------------------------------------
# registry
# --------------------------------------------------------------------------

def _look(effect, colors, params=None, blend="NORMAL"):
    return {"effect": effect, "params": params or {}, "colors": colors, "blend": blend}


STYLES = [
    {"id": "cylinder", "label": "Sky Tower", "description": "Rings stacked into a tall cylinder of light.",
     "stages": [("Tower", _cylinder)],
     "looks": [_look("barber_pole", ["#00123a", "#00c8ff", "#ffffff"], {"stripes": 3, "twist": 1.5, "speed": 0.2})]},
    {"id": "pyramid", "label": "Pyramid", "description": "A square pyramid, tier on tier up to a single drone.",
     "stages": [("Pyramid", _pyramid)],
     "looks": [_look("gradient", ["#5a2600", "#ffb400", "#fff6dc"], {"direction": "b2t"}),
               _look("sparkle", ["#000000", "#fff1d6"], {}, "SCREEN")]},
    {"id": "vortex", "label": "Vortex", "description": "A funnel that widens as it climbs, like a tornado.",
     "stages": [("Vortex", _vortex)],
     "looks": [_look("barber_pole", ["#14003c", "#a040ff", "#00e0ff"], {"stripes": 2, "twist": 3.0, "speed": 0.45})]},
    {"id": "helix", "label": "Double Helix", "description": "Two spiralling strands joined by rungs, like DNA.",
     "stages": [("Double helix", _helix)],
     "looks": [_look("gradient_flow", ["#00e070", "#00a0ff", "#a040ff", "#00e070"], {"direction": "b2t"})]},
    {"id": "globe", "label": "Globe", "description": "A sphere of latitude rings.",
     "stages": [("Globe", _globe)],
     "looks": [_look("plasma", ["#001a40", "#00a0ff", "#00ff9d"])]},
    {"id": "wave", "flat": True, "label": "Ocean Wave", "description": "A curtain that rolls like a wave as it rises: three formations in a row.",
     "stages": [("Wave 1", _wave(0.0, 0.0)), ("Wave 2", _wave(TAU / 3.0, 1.0)), ("Wave 3", _wave(2.0 * TAU / 3.0, 2.0))],
     "looks": [_look("wave", ["#001a40", "#00c8ff", "#ffffff"], {"direction": "l2r"})]},
    {"id": "starburst", "label": "Starburst", "description": "Rays bursting from a centre in every direction, a firework held still.",
     "stages": [("Starburst", _starburst)],
     "looks": [_look("ripple", ["#ff2a00", "#ffd000", "#ffffff"])]},
    {"id": "lotus", "label": "Lotus Bloom", "description": "A closed bud that opens into a lotus facing the audience: two formations.",
     "stages": [("Lotus bud", _lotus(False)), ("Lotus bloom", _lotus(True))],
     "looks": [_look("gradient_radial", ["#fff6dc", "#ff6fae", "#c2185b"])]},
    {"id": "diamond", "label": "Diamond", "description": "A cut gem with eight facets, a table on top and a point below.",
     "stages": [("Diamond", _diamond)],
     "looks": [_look("gradient", ["#0a3cff", "#7fe7ff", "#ffffff"], {"direction": "b2t"}),
               _look("sparkle", ["#000000", "#ffffff"], {}, "SCREEN")]},
    {"id": "galaxy", "label": "Spiral Galaxy", "description": "Spiral arms on a disc leaning toward the audience.",
     "stages": [("Galaxy", _galaxy)],
     "looks": [_look("galaxy", ["#0a0030", "#7a3cff", "#ffd9a0"])]},
    {"id": "crown", "label": "Royal Crown", "description": "A band with pointed spikes and a jewel on each tip.",
     "stages": [("Crown", _crown)],
     "looks": [_look("gradient", ["#8a4b00", "#ffb400", "#fff6dc"], {"direction": "b2t"}),
               _look("sparkle", ["#000000", "#fff1d6"], {}, "SCREEN")]},
    {"id": "wings", "flat": True, "label": "Phoenix Wings", "description": "Folded wings that open wide: two formations.",
     "stages": [("Wings folded", _wings(-78, -18)), ("Wings open", _wings(-12, 66))],
     "looks": [_look("gradient_radial", ["#fff6dc", "#ffb400", "#ff2a00"]), _look("flames", ["#000000", "#ff6a00"], {}, "SCREEN")]},
    {"id": "heart", "flat": True, "label": "Heartbeat", "description": "A heart that swells like a beat: two formations.",
     "stages": [("Heart", _heart(1.0)), ("Heart beat", _heart(1.3))],
     "looks": [_look("heartbeat", ["#3a0010", "#ff0040", "#ffd6e0"])]},
    {"id": "rainbow", "flat": True, "label": "Rainbow Gate", "description": "Concentric arches the fleet rises into, made for rainbow colours.",
     "stages": [("Rainbow gate", _rainbow)],
     "looks": [_look("gradient_radial", ["#a040ff", "#00a0ff", "#00e070", "#ffd000", "#ff0040"])]},
]

BY_ID = {s["id"]: s for s in STYLES}

DEFAULT_SPACING = 3.0
BASE_ALTITUDE = 15.0

_CACHE = {}


def generate(style_id, count, spacing=DEFAULT_SPACING, base=BASE_ALTITUDE, top=135.0, centre=None, tilt=0.0):
    """Stages of a style: [{"name", "points", "min_spacing", "size"}].
    With `centre` the form is placed like the shapes of the show (see
    stage_place); without it, it sits on the `base` altitude."""
    key = (style_id, int(count), round(float(spacing), 2), round(float(base), 1), round(float(top), 1),
           None if centre is None else round(float(centre), 1), round(float(tilt), 1))
    if key in _CACHE:
        return _CACHE[key]
    style = BY_ID[style_id]
    count, spacing = int(count), float(spacing)
    room = top - (base if centre is None else 12.0)
    stages = []
    for name, builder in style["stages"]:
        pts = _finish(_fill(builder, count, spacing, room), spacing, base, top,
                      flat=bool(style.get("flat")), centre=centre, tilt=tilt)
        lo = [min(p[k] for p in pts) for k in range(3)]
        hi = [max(p[k] for p in pts) for k in range(3)]
        stages.append({
            "name": name, "points": pts,
            "min_spacing": round(closest_pair(pts, spacing * 2.0), 2),
            "size": {"width": round(hi[1] - lo[1], 1), "depth": round(hi[0] - lo[0], 1),
                     "bottom": round(lo[2], 1), "top": round(hi[2], 1)},
        })
    if len(_CACHE) > 400:
        _CACHE.clear()
    _CACHE[key] = stages
    return stages


def catalogue():
    return [{"id": s["id"], "label": s["label"], "description": s["description"],
             "stages": [name for name, _b in s["stages"]], "looks": s["looks"]} for s in STYLES]


if __name__ == "__main__":
    import sys
    import time
    counts = [int(a) for a in sys.argv[1:]] or [25, 100, 300, 500, 1000, 2000]
    for n in counts:
        for st in STYLES:
            t0 = time.time()
            for stage in generate(st["id"], n, centre=88.0, tilt=30.0):
                sz = stage["size"]
                flag = "" if len(stage["points"]) == n and stage["min_spacing"] >= DEFAULT_SPACING - 0.005 and sz["top"] <= 135.01 else "  <-- CHECK"
                print("%5d %-13s %-12s n=%-5d min=%.2f  w=%6.1f d=%6.1f z=%5.1f..%5.1f  %.2fs%s" % (
                    n, st["id"], stage["name"], len(stage["points"]), stage["min_spacing"],
                    sz["width"], sz["depth"], sz["bottom"], sz["top"], time.time() - t0, flag))
