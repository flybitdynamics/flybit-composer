"""Tests of the Raghava transition planner (raghava.exe). Plain Python, no extra packages.

    python raghava/test_raghava.py            all tests
    python raghava/test_raghava.py speed      timing for large fleets only

1. The assignment is compared with every possible assignment (brute force) on small fleets.
2. On larger fleets the solver's proof must hold and no exchange of two goals may lower the cost.
3. The closest approach it reports is compared with a fine simulation of the flight.
4. The guarantee D / sqrt(2) is checked on every case.
5. Tight formations: the three moves (open, fly, gather) are simulated drone by drone.
6. The assignment for very large fleets (exchange method) keeps the same guarantee.
"""
import itertools
import json
import math
import os
import random
import struct
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
EXE = os.path.join(HERE, "raghava.exe")


def plan(src, dst, clearance=2.0, v_xy=10.0, v_up=2.2, v_down=2.2, accel=4.0, fixed=0.0, floor=3.0, ceiling=300.0, max_open=2.0, exact_up_to=2500, flags=0):
    n = len(src)
    tmp = tempfile.mkdtemp(prefix="raghava-")
    req, ans = os.path.join(tmp, "q.bin"), os.path.join(tmp, "a.json")
    with open(req, "wb") as f:
        f.write(struct.pack("<8sii10d", b"RGHV2", n, flags, clearance, v_xy, v_up, v_down, accel, fixed, floor, ceiling, max_open, exact_up_to))
        for p in list(src) + list(dst):
            f.write(struct.pack("<3d", *p))
    t = time.time()
    subprocess.run([EXE, req, ans], check=True)
    wall = time.time() - t
    with open(ans, encoding="utf-8") as f:
        out = json.load(f)
    os.remove(req); os.remove(ans); os.rmdir(tmp)
    out["wall"] = wall
    return out


def minjerk(u):
    u = min(1.0, max(0.0, u))
    return ((6 * u - 15) * u + 10) * u * u * u


def opened(points, centre, kx, kz):
    return [(centre[0] + (p[0] - centre[0]) * kx, centre[1] + (p[1] - centre[1]) * kx, centre[2] + (p[2] - centre[2]) * kz) for p in points]


def fly(a, b, steps):
    """Smallest distance between any two drones flying a[i] -> b[i] together, in small steps."""
    n, best = len(a), 1e9
    for q in range(steps + 1):
        s = minjerk(q / steps)
        pos = [tuple(a[i][k] + (b[i][k] - a[i][k]) * s for k in range(3)) for i in range(n)]
        for i in range(n):
            for j in range(i):
                d = math.dist(pos[i], pos[j])
                if d < best:
                    best = d
    return best


def simulate(src, dst, res, steps=400):
    """Flies the plan as the drones will: (open), flight, (gather). Returns the smallest distance of each move."""
    goal = [dst[g] for g in res["goal"]]
    o = res["open"]
    if not o["used"]:
        return {"flight": fly(src, goal, steps)}
    a2, b2 = opened(src, o["start"], o["sideways"], o["up"]), opened(goal, o["goal"], o["sideways"], o["up"])
    return {"open": fly(src, a2, steps // 4), "flight": fly(a2, b2, steps), "gather": fly(b2, goal, steps // 4)}


def separation(points):
    return min(math.dist(points[i], points[j]) for i in range(len(points)) for j in range(i))


def cost_of(src, dst, goal):
    return sum(math.dist(src[i], dst[goal[i]]) ** 2 for i in range(len(src)))


def cloud(n, spacing, rng, box=None):
    """n points at least `spacing` apart."""
    side = box or spacing * (n ** (1 / 3.0)) * 1.9
    pts = []
    while len(pts) < n:
        p = (rng.uniform(0, side), rng.uniform(0, side), rng.uniform(40, 40 + side))
        if all(math.dist(p, q) >= spacing for q in pts):
            pts.append(p)
    return pts


def grid(n, spacing, z=6.0):
    c = math.ceil(math.sqrt(n))
    return [((i % c) * spacing, (i // c) * spacing, z) for i in range(n)]


def ring(n, radius, z=80.0):
    return [(0.0, radius * math.cos(2 * math.pi * i / n), z + radius * math.sin(2 * math.pi * i / n)) for i in range(n)]


def layers(n, spacing, height=5.0, per=25):
    """Hover layers after a takeoff: small grids stacked above each other."""
    c = math.ceil(math.sqrt(per))
    return [((i % per % c) * spacing, (i % per // c) * spacing, 6.0 + (i // per) * height) for i in range(n)]


def test_small():
    rng = random.Random(1)
    for case in range(60):
        n = rng.randint(2, 7)
        a, b = cloud(n, 2.0, rng, 12), cloud(n, 2.0, rng, 12)
        res = plan(a, b, flags=1)
        best = min(cost_of(a, b, p) for p in itertools.permutations(range(n)))
        assert abs(res["cost"] - best) < 1e-6 * max(1, best), (case, res["cost"], best)
    print("1. brute force: 60 small fleets, the planner's assignment is the best of all possible ones")


def test_medium():
    rng = random.Random(2)
    worst_gap, cases = 0.0, 0
    for case in range(60):
        n, sp = rng.choice([(12, 2.0), (40, 2.0), (60, 2.9), (90, 3.0), (120, 2.0), (150, 2.5)])
        kind = case % 4
        a = grid(n, sp) if kind == 1 else layers(n, sp) if kind == 3 else cloud(n, sp, rng)
        b = ring(n, n * sp / (2 * math.pi)) if kind == 2 else cloud(n, sp, rng)
        res = plan(a, b, flags=1)                # never open: the pure assignment
        g = res["goal"]
        assert sorted(g) == list(range(n))
        tol = 1e-7 * max(1.0, res["cost"] / n)
        assert res["method"] == "exact" and res["proof"]["dual_violation"] < tol and res["proof"]["slack_on_pairs"] < tol, res["proof"]
        assert res["proof"]["exchanges"] == 0 and res["proof"]["pairs_against_rule"] == 0, res["proof"]
        if n <= 90:
            sim = simulate(a, b, res)["flight"]
            assert sim >= res["clearance"] - 1e-3, (sim, res["clearance"])
            assert res["clearance"] <= sim + 0.03, (sim, res["clearance"])
            worst_gap = max(worst_gap, sim - res["clearance"])
        assert res["clearance"] >= res["guaranteed"] - 1e-6, (res["clearance"], res["guaranteed"])
        assert abs(res["guaranteed"] - min(separation(a), separation(b)) / math.sqrt(2)) < 1e-3
        cases += 1
    print("2. proven optimal on %d fleets of 12-150 drones (grids, rings, hover layers, clouds)" % cases)
    print("3. the reported closest approach equals the simulated flight (largest difference %.3f m)" % worst_gap)
    print("4. the closest approach was never under D / sqrt(2)")


def test_open():
    rng = random.Random(3)
    solved = total = 0
    for case in range(12):
        n = 70
        a = layers(n, 2.0) if case % 3 == 0 else grid(n, 2.0, 30.0) if case % 3 == 1 else cloud(n, 2.0, rng, 15)
        b = ring(n, n * 2.0 / (2 * math.pi), 90.0) if case % 2 else cloud(n, 2.0, rng, 17)
        res = plan(a, b, clearance=2.0)
        sim = simulate(a, b, res)
        want = res["wanted"]
        for move, d in sim.items():
            if move == "flight":
                assert d >= res["clearance"] - 1e-3, (case, move, d, res["clearance"])
            else:                                # opening and gathering never bring two drones closer than the formation has them
                assert d >= min(separation(a), separation(b)) - 1e-6, (case, move, d)
        total += 1
        if res["enough"]:
            solved += 1
            assert min(sim.values()) >= want - 1e-3, (case, sim, want)
        o = res["open"]
        print("   case %2d: as it is %.2f m (%d pairs under %.2f) -> %s, flown %.2f m; simulated %s" % (
            case, res["plain"]["clearance"], res["plain"]["pairs_too_close"], want,
            ("opened %.2f sideways, %.2f up (+%.1f s)" % (o["sideways"], o["up"], o["seconds_open"] + o["seconds_close"])) if o["used"] else "no opening needed",
            res["clearance"], ", ".join("%s %.2f" % kv for kv in sim.items())))
    print("5. tight formations: %d of %d brought to the wanted distance, every move simulated" % (solved, total))


def test_exchange():
    rng = random.Random(6)
    for n in (60, 200):
        a, b = grid(n, 2.0), cloud(n, 3.0, rng)
        exact = plan(a, b, flags=1)
        fast = plan(a, b, flags=1, exact_up_to=10)
        assert fast["method"] == "exchange" and fast["proof"]["pairs_against_rule"] == 0 and fast["proof"]["exchanges"] >= 0
        assert fast["clearance"] >= fast["guaranteed"] - 1e-6
        print("6. exchange method, %d drones: total squared distance %.1f%% above the optimum, closest approach %.2f m (guaranteed %.2f, exact method %.2f)" % (
            n, 100 * (fast["cost"] / exact["cost"] - 1), fast["clearance"], fast["guaranteed"], exact["clearance"]))


def test_speed():
    rng = random.Random(4)
    for n in (200, 500, 1000, 2000, 3000, 5000):
        a = layers(n, 2.0, 5.0, 100)
        b = [(rng.uniform(-20, 20), rng.uniform(-90, 90), rng.uniform(60, 260)) for _ in range(n)]
        res = plan(a, b, clearance=0.5)
        print("   %5d drones (%s): assignment %7.0f ms, checks %5.0f ms, total %.2f s" % (n, res["method"], res["ms"]["assignment"], res["ms"]["check"], res["wall"]))
        assert res["proof"]["pairs_against_rule"] == 0


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "speed":
        test_speed()
    else:
        test_small()
        test_medium()
        test_open()
        test_exchange()
        print("speed:")
        test_speed()
        print("all tests passed")
