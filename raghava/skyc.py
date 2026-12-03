"""Raghava .skyc writer - Flybit Composer.

Writes a Skybrush Compiled show file (.skyc) from plain numbers: where every
drone is a few times a second, and what colour it has on every frame. Nothing
of Skybrush Studio or Blender is used here; only Python's standard library,
numpy, and raghava_skyc.exe (raghava/skyc_core.cpp) for the heavy part.

A .skyc is a ZIP archive:

    show.json                          the show: limits, list of drones, title, parts of the show
    cues.json                          named moments of the show
    drones/<name>/trajectory.json      the flight path of one drone
    drones/<name>/lights.json          its light program

    trajectory.json   {"points": [[t, [x, y, z], []], ...], "version": 1, "takeoffTime": t0, "landingTime": t1}
                      t in seconds from the start of the show, x y z in metres; the drone flies
                      straight and evenly from one point to the next (the empty list is where
                      curve handles would go).
    lights.json       {"version": 1, "data": "<base64>"}: byte code, see skyc_core.cpp.

`write()` makes the file, `check()` opens a written file again and measures how
far the paths and the colours in it are from the samples they were made from.
"""

import base64
import hashlib
import json
import os
import re
import struct
import subprocess
import tempfile
import zipfile

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
CORE = os.path.join(HERE, "raghava_skyc.exe")
_BAD = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def natural_key(name):
    """Drone 2 comes before Drone 10."""
    return [(0, int(part)) if part.isdigit() else (1, part.lower()) for part in re.split(r"(\d+)", name) if part != ""]


def _folder(name, used):
    clean = _BAD.sub("_", name).strip(" .") or "drone"
    base, n = clean, 2
    while clean in used:
        clean = "%s_%d" % (base, n)
        n += 1
    used.add(clean)
    return clean


def reduce_and_encode(path_times, positions, light_times, colours, shift, path_eps=0.05, light_eps=4.0, core=CORE):
    """Runs the core. Returns per drone: (indices of the path samples that are kept, light byte code)."""
    positions = np.ascontiguousarray(positions, dtype="<f4")
    T, N = positions.shape[0], positions.shape[1]
    F = len(light_times)
    colours = np.ascontiguousarray(colours, dtype=np.uint8).reshape(F, N, 3) if F else np.zeros((0, N, 3), dtype=np.uint8)
    if not os.path.isfile(core):
        raise RuntimeError("The Raghava .skyc core is not there (%s). Build it with raghava/build.bat." % core)
    tmp = tempfile.mkdtemp(prefix="raghava-skyc-")
    req, ans = os.path.join(tmp, "q.bin"), os.path.join(tmp, "a.bin")
    try:
        with open(req, "wb") as f:
            f.write(struct.pack("<8s4i3d", b"RSKY1", N, T, F, 0, float(path_eps), float(light_eps), float(shift)))
            f.write(np.asarray(path_times, dtype="<f8").tobytes())
            f.write(np.asarray(light_times, dtype="<f8").tobytes())
            f.write(positions.tobytes())
            f.write(colours.tobytes())
        done = subprocess.run([core, req, ans], capture_output=True, timeout=7200)
        if done.returncode != 0 or not os.path.isfile(ans):
            raise RuntimeError("The Raghava .skyc core stopped: %s" % (done.stderr.decode("utf-8", "replace").strip() or "no answer"))
        with open(ans, "rb") as f:
            data = f.read()
    finally:
        for path in (req, ans):
            if os.path.isfile(path):
                os.remove(path)
        os.rmdir(tmp)
    out, at = [], 0
    for _ in range(N):
        (k,) = struct.unpack_from("<i", data, at)
        kept = np.frombuffer(data, dtype="<i4", count=k, offset=at + 4).tolist()
        at += 4 + 4 * k
        (n,) = struct.unpack_from("<i", data, at)
        out.append((kept, data[at + 4:at + 4 + n]))
        at += 4 + n
    if at != len(data):
        raise RuntimeError("The answer of the .skyc core is not complete.")
    return out


def write(path, *, names, path_times, positions, light_times, colours, shift=0.0, title=None, validation=None, cues=None,
          segments=None, show_type="outdoor", location=None, path_eps=0.05, light_eps=4.0, pos_digits=2, ndigits=3, core=CORE):
    """Writes the show file.

    names         name of every drone, in the order of the arrays
    path_times    seconds of every path sample (as sampled; `shift` is added when written)
    positions     [path samples, drones, 3] metres
    light_times   seconds of every light sample
    colours       [light samples, drones, 3] 0..255
    shift         added to every time, so that the show starts at 0
    validation    {"maxAltitude": .., "maxVelocityXY": .., ...} as it goes into show.json
    cues          [(name, seconds)] with the shift already added
    segments      {"takeoff": (start, end), "show": ..., "landing": ...} with the shift already added
    Returns a small summary (points and bytes kept).
    """
    names = list(names)
    if not names:
        raise ValueError("A show file needs at least one drone.")
    positions = np.asarray(positions, dtype=np.float32)
    if positions.shape[:2] != (len(path_times), len(names)):
        raise ValueError("The path samples do not fit the drones and times given.")
    parts = reduce_and_encode(path_times, positions, light_times, colours, shift, path_eps, light_eps, core)
    order = sorted(range(len(names)), key=lambda i: natural_key(names[i]))

    files = {"cues.json": json.dumps({"items": [{"name": n, "time": round(t, ndigits)} for n, t in (cues or [])], "version": 1}, indent=2).encode("utf-8")}
    drones, used = [], set()
    points_kept = light_bytes = 0
    times = [float(t) for t in path_times]
    for i in order:
        kept, code = parts[i]
        folder = _folder(names[i], used)
        own = positions[kept, i].astype(np.float64).tolist()
        pts = [(times[k] + shift, p[0], p[1], p[2]) for k, p in zip(kept, own)]
        payload = {
            "points": [[round(t, ndigits), [round(x, pos_digits), round(y, pos_digits), round(z, pos_digits)], []] for t, x, y, z in pts],
            "version": 1,
            "takeoffTime": round(pts[0][0], ndigits) if pts else 0.0,
            "landingTime": round(pts[-1][0], ndigits) if pts else 0.0,
        }
        files["drones/%s/trajectory.json" % folder] = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        files["drones/%s/lights.json" % folder] = json.dumps({"version": 1, "data": base64.b64encode(code).decode("ascii")}, separators=(",", ":")).encode("utf-8")
        drones.append({"type": "generic", "settings": {
            "trajectory": {"$ref": "./drones/%s/trajectory.json#" % folder},
            "lights": {"$ref": "./drones/%s/lights.json#" % folder},
            "home": [round(v, pos_digits) for v in pts[0][1:]] if pts else [0.0, 0.0, 0.0],
            "landAt": [round(v, pos_digits) for v in pts[-1][1:]] if pts else [0.0, 0.0, 0.0],
            "name": names[i],
        }})
        points_kept += len(kept)
        light_bytes += len(code)

    environment = {"type": show_type}
    if location is not None:
        environment["location"] = location
    meta = {}
    if title:
        meta["title"] = title
    if segments:
        meta["segments"] = {key: [round(a, ndigits), round(b, ndigits)] for key, (a, b) in segments.items()}
    show = {"version": 1, "settings": {"cues": {"$ref": "./cues.json"}, "validation": validation or {}},
            "swarm": {"drones": drones}, "environment": environment, "meta": meta, "media": {}}
    # the show's id: a fingerprint of its own content
    meta["id"] = hashlib.md5(json.dumps(show, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()
    files["show.json"] = json.dumps(show, indent=2).encode("utf-8")

    tmp = path + ".tmp"
    try:
        with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for name in ("show.json", "cues.json"):
                z.writestr(name, files[name])
            for name in sorted(n for n in files if n.startswith("drones/")):
                z.writestr(name, files[name])
        os.replace(tmp, path)
    finally:
        if os.path.isfile(tmp):
            os.remove(tmp)
    return {"drones": len(names), "path_points": points_kept, "path_samples": int(positions.shape[0]) * len(names),
            "light_bytes": light_bytes, "light_samples": len(light_times) * len(names), "bytes": os.path.getsize(path)}


# ---------------------------------------------------------------- reading a file back
def _varuint(raw, i):
    value = shift = 0
    while True:
        b = raw[i]
        i += 1
        value |= (b & 0x7F) << shift
        shift += 7
        if not b & 0x80:
            return value, i


def decode_lights(raw):
    """Byte code -> keypoints [(tick, r, g, b, fades_in)]: the colour at that tick, reached by a fade from
    the keypoint before it or simply held. Returns the keypoints and the length of the program in ticks."""
    keys, tick, colour, i = [], 0, (0, 0, 0), 0
    while i < len(raw):
        op = raw[i]
        i += 1
        if op == 0x00:
            break
        if op == 0x02:               # wait: the colour is still the same when the wait is over
            d, i = _varuint(raw, i)
            tick += d
            keys.append((tick, colour[0], colour[1], colour[2], False))
        elif op == 0x04:
            colour = (raw[i], raw[i + 1], raw[i + 2])
            d, i = _varuint(raw, i + 3)
            keys.append((tick, colour[0], colour[1], colour[2], False))
            tick += d
            if d:
                keys.append((tick, colour[0], colour[1], colour[2], False))
        elif op == 0x08:
            colour = (raw[i], raw[i + 1], raw[i + 2])
            d, i = _varuint(raw, i + 3)
            tick += d
            keys.append((tick, colour[0], colour[1], colour[2], True))
        else:
            raise ValueError("unknown light instruction %#x at byte %d" % (op, i - 1))
    return keys, tick


def check(path, *, names, path_times, positions, light_times, colours, shift=0.0, path_eps=0.05, light_eps=4.0, pos_digits=2):
    """Opens a written file and compares it with the samples it was made from.

    Paths: where the file puts each drone at every sampled moment (straight and even between
    its points) against where the drone was sampled. Lights: the colour the byte code gives on
    every sampled frame against the colours sampled on that frame and its two neighbours (the
    byte code keeps time in ticks of 1/50 s, so a frame may sit a tick off).
    Returns the largest differences found and whether they are inside the tolerances.
    """
    positions = np.asarray(positions, dtype=np.float64)
    colours = np.asarray(colours, dtype=np.float64)
    tp = np.asarray(path_times, dtype=np.float64) + shift
    tl = np.asarray(light_times, dtype=np.float64) + shift
    z = zipfile.ZipFile(path)
    bad = z.testzip()
    if bad:
        raise RuntimeError("The show file is damaged (%s)." % bad)
    show = json.loads(z.read("show.json"))
    listed = show["swarm"]["drones"]
    by_name = {d["settings"]["name"]: d["settings"] for d in listed}
    problems = []
    if sorted(by_name) != sorted(names):
        problems.append("the drones in the file are not the drones of the show")
    worst_path = worst_light = 0.0
    longest = 0.0
    for i, name in enumerate(names):
        s = by_name.get(name)
        if s is None:
            continue
        t = json.loads(z.read(s["trajectory"]["$ref"].lstrip("./").rstrip("#")))
        pts = t["points"]
        pt = np.array([p[0] for p in pts], dtype=np.float64)
        px = np.array([p[1] for p in pts], dtype=np.float64)
        if t.get("version") != 1 or len(pts) < 1 or (np.diff(pt) < 0).any() or any(p[2] for p in pts):
            problems.append("%s: the path is not a plain list of points in time order" % name)
            continue
        there = np.stack([np.interp(tp, pt, px[:, k]) for k in range(3)], axis=1)
        worst_path = max(worst_path, float(np.sqrt(((there - positions[:, i]) ** 2).sum(axis=1)).max()))
        longest = max(longest, float(pt[-1]))
        if len(tl):
            raw = base64.b64decode(json.loads(z.read(s["lights"]["$ref"].lstrip("./").rstrip("#")))["data"])
            keys, total = decode_lights(raw)
            if abs(total - round(float(pt[-1]) * 50)) > 1:
                problems.append("%s: the light program is %.2f s long, the flight %.2f s" % (name, total / 50.0, float(pt[-1])))
            if not keys:
                problems.append("%s: the light program is empty" % name)
                continue
            # the colour on every tick: jumps hold the colour before them, fades run evenly into theirs
            kt = np.array([k[0] for k in keys], dtype=np.float64)
            kc = np.array([k[1:4] for k in keys], dtype=np.float64)
            fade = np.array([k[4] for k in keys], dtype=bool)
            q = np.clip(np.rint(tl * 50.0), 0, None)
            j = np.clip(np.searchsorted(kt, q, side="right") - 1, 0, len(kt) - 1)        # the last keypoint at or before the tick
            nxt = np.clip(j + 1, 0, len(kt) - 1)
            span = kt[nxt] - kt[j]
            part = np.where((span > 0) & fade[nxt], (q - kt[j]) / np.where(span > 0, span, 1.0), 0.0).clip(0.0, 1.0)
            shown = kc[j] + (kc[nxt] - kc[j]) * part[:, None]
            # A frame sits up to one tick away from where the byte code has it. So the colour shown on a
            # frame has to lie between the colours sampled on that frame and its two neighbours, give or
            # take the tolerance: strict where the light changes slowly, and fair to a fast flicker.
            own = colours[:, i]
            lo, hi = own.copy(), own.copy()
            lo[1:] = np.minimum(lo[1:], own[:-1]); lo[:-1] = np.minimum(lo[:-1], own[1:])
            hi[1:] = np.maximum(hi[1:], own[:-1]); hi[:-1] = np.maximum(hi[:-1], own[1:])
            off = np.maximum(np.maximum(lo - shown, shown - hi), 0.0).max(axis=1)
            worst_light = max(worst_light, float(off.max()))
    # rounding to centimetres moves a point by up to half a centimetre on each axis
    path_ok = worst_path <= path_eps + 0.5 * 10 ** -pos_digits * 3 ** 0.5 + 1e-6
    light_ok = worst_light <= light_eps + 1.0
    return {"ok": not problems and path_ok and light_ok, "problems": problems[:8], "drones": len(listed),
            "path_error": round(worst_path, 4), "path_allowed": round(path_eps + 0.5 * 10 ** -pos_digits * 3 ** 0.5, 4),
            "light_error": round(worst_light, 2), "light_allowed": light_eps + 1.0, "seconds": round(longest, 3)}
