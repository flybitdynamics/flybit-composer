"""Tests of the Raghava .skyc writer (raghava/skyc.py and raghava_skyc.exe).

    "<Blender>/5.2/python/bin/python.exe" raghava/test_skyc.py      (any Python with numpy)

Nothing of Blender or Skybrush is needed. The tests:
1. The reduction of paths and light programs done by the C++ core is compared, sample for sample,
   with a second implementation written here in plain Python straight from the description of
   the method - on random flights, on flights with long stretches where nothing changes, on
   light programs full of exact ties, and on very short ones.
2. Whatever the core keeps, redrawing the path or the light from it stays within the tolerance
   of every sample that was dropped.
3. The light byte code is decoded again and gives back the kept keypoints, tick for tick.
4. A written file passes the read-back check, and the check catches a file that was changed
   afterwards (a moved point, a changed colour, a missing drone).
"""
import base64
import json
import math
import os
import random
import shutil
import sys
import tempfile
import zipfile

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import skyc  # noqa: E402


# ---------------------------------------------------------------- the method, written a second time
def reduce_reference(n, eps, same, distances):
    """Indices kept of n samples. same(i, j): the two samples are equal. distances(a, b): distance of
    every sample a..b from the line through a and b."""
    if n < 2:
        return list(range(n))
    eq = [same(i, i + 1) for i in range(n - 1)]
    keep = [False] * n
    keep[0] = keep[-1] = True
    for i in range(n - 2):
        if eq[i] != eq[i + 1]:
            keep[i + 1] = True
    marks = [i for i in range(n) if keep[i]]
    out = []

    def line(a, b):
        if b - a < 2:
            return
        d = distances(a, b)
        best = max(range(len(d)), key=d.__getitem__)
        if d[best] <= eps:
            return
        line(a, a + best)
        out.append(a + best)
        line(a + best, b)

    for a, b in zip(marks, marks[1:]):
        if not out:
            out.append(a)
        if not eq[a]:
            if eps > 0:
                line(a, b)
            else:
                out.extend(range(a + 1, b - 1))
        out.append(b)
    return out


def path_reference(times, pts, eps):
    if len(pts) < 3:
        return list(range(len(pts)))

    def same(i, j):
        return all(abs(pts[i][k] - pts[j][k]) <= 0.001 for k in range(3))

    def distances(a, b):
        dt = times[b] - times[a]
        if dt <= 0:
            return [0.0] * (b - a + 1)
        out = []
        for k in range(a, b + 1):
            r = (times[k] - times[a]) / dt
            q = [pts[a][c] + r * (pts[b][c] - pts[a][c]) for c in range(3)]
            out.append(((pts[k][0] - q[0]) ** 2 + (pts[k][1] - q[1]) ** 2 + (pts[k][2] - q[2]) ** 2) ** 0.5)
        return out
    return reduce_reference(len(pts), eps, same, distances)


def light_reference(times, cols, eps):
    def same(i, j):
        return tuple(cols[i]) == tuple(cols[j])

    def distances(a, b):
        span = times[b] - times[a]
        out = []
        for k in range(a, b + 1):
            r = (times[k] - times[a]) / span if span > 0 else 0.5
            out.append(max(abs(cols[a][c] + r * (cols[b][c] - cols[a][c]) - cols[k][c]) for c in range(3)))
        return out
    return reduce_reference(len(cols), eps, same, distances)


def encode_reference(keys, end_time):
    """keys: [(t, r, g, b)] -> byte code."""
    def var(v):
        out = bytearray()
        while True:
            b = v & 0x7F
            v >>= 7
            out.append(b | 0x80 if v else b)
            if not v:
                return bytes(out)
    tick = lambda t: max(0, round(t * 50))  # noqa: E731
    if not keys:
        return b"\x00"
    if len(keys) == 1:
        return bytes([4, *keys[0][1:]]) + var(tick(end_time)) + b"\x00"
    buf = bytearray([4, *keys[0][1:]]) + var(tick(keys[0][0]))
    last, before = tuple(keys[0][1:]), tick(keys[0][0])
    for t, r, g, b in keys[1:]:
        now = tick(t)
        d, before = max(0, now - before), now
        if (r, g, b) == last:
            if d:
                buf += bytes([2]) + var(d)
        else:
            buf += bytes([8, r, g, b]) + var(d)
            last = (r, g, b)
    hold = max(0, round((end_time - keys[-1][0]) * 50))
    if hold:
        buf += bytes([2]) + var(hold)
    return bytes(buf + b"\x00")


# ---------------------------------------------------------------- data
def flight(rng, T, N, fps=24, step=6):
    """Drones that fly smooth pieces and hover in between, sampled like an export."""
    times = [(1 + k * step) / fps for k in range(T)]
    pos = np.zeros((T, N, 3), dtype=np.float32)
    for d in range(N):
        p = np.array([rng.uniform(-50, 50), rng.uniform(-50, 50), 0.0])
        k = 0
        while k < T:
            if rng.random() < 0.35:                       # hover
                n = rng.randint(1, 30)
                for _ in range(n):
                    if k < T:
                        pos[k, d] = p
                        k += 1
            else:                                         # a smooth move
                q = p + np.array([rng.uniform(-40, 40), rng.uniform(-40, 40), rng.uniform(-10, 30)])
                q[2] = max(0.0, q[2])
                n = rng.randint(3, 60)
                for j in range(n):
                    if k < T:
                        u = (j + 1) / n
                        s = ((6 * u - 15) * u + 10) * u ** 3
                        pos[k, d] = p + (q - p) * s
                        k += 1
                p = q
    return times, pos


def lights(rng, F, N, fps=24, kind="mixed"):
    times = [(1 + k) / fps for k in range(F)]
    col = np.zeros((F, N, 3), dtype=np.uint8)
    for d in range(N):
        k = 0
        c = np.array([rng.randrange(256) for _ in range(3)], dtype=float)
        while k < F:
            mode = kind if kind != "mixed" else rng.choice(["hold", "fade", "flicker", "steps"])
            n = rng.randint(1, 80)
            target = np.array([rng.randrange(256) for _ in range(3)], dtype=float)
            for j in range(n):
                if k >= F:
                    break
                if mode == "hold":
                    v = c
                elif mode == "fade":
                    v = c + (target - c) * (j + 1) / n
                elif mode == "steps":                     # few levels: many exact ties
                    v = np.round((c + (target - c) * (j + 1) / n) / 32) * 32
                else:
                    v = np.array([rng.choice([0, 255]) for _ in range(3)], dtype=float)
                col[k, d] = np.clip(np.rint(v), 0, 255)
                k += 1
            if mode in ("fade", "steps"):
                c = target
    return times, col


# ---------------------------------------------------------------- tests
def test_core_against_reference():
    rng = random.Random(11)
    cases = samples = 0
    for case in range(40):
        N = rng.randint(1, 6)
        T = rng.choice([1, 2, 3, 4, 7, 60, 300, 900])
        F = rng.choice([0, 1, 2, 3, 5, 200, 1500, 4000])
        kind = rng.choice(["mixed", "mixed", "flicker", "steps", "hold", "fade"])
        path_eps, light_eps = rng.choice([0.05, 0.05, 0.2, 0.0]), rng.choice([4.0, 4.0, 1.0, 12.0])
        times, pos = flight(rng, T, N)
        ltimes, col = lights(rng, F, N, kind=kind) if F else ([], np.zeros((0, N, 3), dtype=np.uint8))
        shift = -1 / 24
        got = skyc.reduce_and_encode(times, pos, ltimes, col, shift, path_eps, light_eps)
        for d in range(N):
            kept, code = got[d]
            pts = pos[:, d].astype(np.float64).tolist()
            want = path_reference(times, pts, path_eps)
            assert kept == want, ("path", case, d, T, len(kept), len(want))
            if path_eps > 0 and T >= 3:
                t = np.array(times)
                redrawn = np.stack([np.interp(t, t[kept], np.array(pts)[kept, k]) for k in range(3)], axis=1)
                assert np.sqrt(((redrawn - np.array(pts)) ** 2).sum(axis=1)).max() <= path_eps + 1e-9
            cols = col[:, d].astype(int).tolist()
            lk = light_reference(ltimes, cols, light_eps)
            end = times[-1] + shift
            assert code == encode_reference([(ltimes[k] + shift, *cols[k]) for k in lk], end), ("lights", case, d, F, kind)
            if F > 1:
                t = np.array(ltimes)
                redrawn = np.stack([np.interp(t, t[lk], np.array(cols, dtype=float)[lk, k]) for k in range(3)], axis=1)
                assert np.abs(redrawn - np.array(cols)).max() <= light_eps + 1e-9
            samples += T + F
        cases += 1
    print("1. the C++ core keeps exactly the samples the reference method keeps, and writes the same byte code: %d shows, %d samples" % (cases, samples))
    print("2. redrawn from what is kept, every dropped sample is within the tolerance")


def test_bytecode_roundtrip():
    rng = random.Random(12)
    for _ in range(200):
        n = rng.randint(1, 40)
        t, keys = 0.0, []
        for _k in range(n):
            t += rng.choice([0.0, 0.02, 0.04, 1 / 24, 0.5, 3.0, 70.0])
            keys.append((t, rng.randrange(256), rng.randrange(256), rng.randrange(256)))
        end = t + rng.choice([0.0, 0.3, 12.0])
        code = encode_reference(keys, end)
        back, total = skyc.decode_lights(code)
        assert total == max(0, round(end * 50)), (total, end)
        if len(keys) == 1:              # one colour for the whole show: it is on from the very start
            assert back[0][:4] == (0, *keys[0][1:]), back[0]
            continue
        # every keypoint is found again at its tick with its colour (several keypoints may share a tick: the last one counts)
        at = {}
        for tick, r, g, b, _f in back:
            at[tick] = (r, g, b)
        last = {}
        for kt, r, g, b in keys:
            last[max(0, round(kt * 50))] = (r, g, b)
        for tick, colour in last.items():
            assert at.get(tick) == colour, (tick, colour, at.get(tick))
    print("3. light byte code decodes back to its keypoints, tick for tick: 200 programs")


def test_file_and_check():
    rng = random.Random(13)
    N = 23
    times, pos = flight(rng, 400, N)
    ltimes, col = lights(rng, 399 * 6 + 1, N)             # the lights end on the frame the flight ends on
    names = ["Drone %d" % (i + 1) for i in range(N)]
    rng.shuffle(names)
    given = dict(names=names, path_times=times, positions=pos, light_times=ltimes, colours=col, shift=-1 / 24)
    tmp = tempfile.mkdtemp(prefix="raghava-skyc-test-")
    try:
        path = os.path.join(tmp, "show.skyc")
        info = skyc.write(path, title="show", validation={"maxAltitude": 150.0}, cues=[("at Takeoff", 0.0)], segments={"show": (10.0, 90.0)}, **given)
        z = zipfile.ZipFile(path)
        show = json.loads(z.read("show.json"))
        listed = [d["settings"]["name"] for d in show["swarm"]["drones"]]
        assert listed == ["Drone %d" % (i + 1) for i in range(N)], listed            # Drone 2 before Drone 10
        assert z.namelist()[:2] == ["show.json", "cues.json"] and len(z.namelist()) == 2 + 2 * N
        assert show["meta"]["title"] == "show" and len(show["meta"]["id"]) == 32
        res = skyc.check(path, **given)
        assert res["ok"], res
        print("4. a written file reads back inside the tolerances: path %.4f m of %.4f, light %.2f of %.1f (%d of %d path points kept)" % (
            res["path_error"], res["path_allowed"], res["light_error"], res["light_allowed"], info["path_points"], info["path_samples"]))

        def tampered(change):
            other = os.path.join(tmp, "changed.skyc")
            with zipfile.ZipFile(path) as src, zipfile.ZipFile(other, "w", zipfile.ZIP_DEFLATED) as dst:
                for item in src.namelist():
                    data = change(item, src.read(item))
                    if data is not None:
                        dst.writestr(item, data)
            try:
                return skyc.check(other, **given)
            except Exception as ex:  # noqa: BLE001
                return {"ok": False, "problems": [str(ex)]}

        def move_point(item, data):
            if item == "drones/Drone 7/trajectory.json":
                t = json.loads(data)
                t["points"][len(t["points"]) // 2][1][0] += 0.5
                return json.dumps(t).encode()
            return data

        def change_colour(item, data):
            if item == "drones/Drone 3/lights.json":
                raw = bytearray(base64.b64decode(json.loads(data)["data"]))
                raw[1] ^= 0x80                                   # the red of the very first colour
                return json.dumps({"version": 1, "data": base64.b64encode(bytes(raw)).decode()}).encode()
            return data

        def drop_drone(item, data):
            if item == "show.json":
                s = json.loads(data)
                s["swarm"]["drones"].pop()
                return json.dumps(s).encode()
            return data

        for label, change in (("a point moved by half a metre", move_point), ("one colour changed", change_colour), ("a drone missing", drop_drone)):
            res = tampered(change)
            assert not res["ok"], (label, res)
        print("   and the check refuses a file with a point moved by half a metre, with one colour changed, and with a drone missing")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    test_core_against_reference()
    test_bytecode_roundtrip()
    test_file_and_check()
    print("all .skyc tests passed")
