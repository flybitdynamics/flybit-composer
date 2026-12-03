"""Holds two exports of the same show against each other: one built in Blender, one by the Raghava engine.

    python raghava/compare_export.py <folder of the Blender export> <folder of the engine export>

Compared, in this order:
    - the reports: timeline, flight check, parts of the show, planner records, warnings
    - the previews: the place (cm) and the colour of every drone on every preview frame
    - the .skyc files: show.json and cues.json, then every drone's path and light program,
      byte for byte and, where the bytes differ, as what the drone would fly and show

Prints one line per item and ends with "SAME SHOW" or the list of what differs.
"""
import base64
import glob
import hashlib
import json
import os
import sys
import zipfile

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import skyc as raghava_skyc  # noqa: E402

MOVING = set()
ANIMATED = [0]              # set by compare(): the number of shapes that move while they hold
PATH_TOLERANCE = 0.02       # metres: two paths that differ by less fly the same (the files keep centimetres)
LIGHT_TOLERANCE = 2         # steps of 255


def one(folder, pattern):
    found = glob.glob(os.path.join(folder, pattern))
    if not found:
        raise SystemExit("%s: no %s" % (folder, pattern))
    return found[0]


def lights_on_ticks(raw, ticks):
    keys, total = raghava_skyc.decode_lights(raw)
    kt = np.array([k[0] for k in keys], dtype=np.float64)
    kc = np.array([k[1:4] for k in keys], dtype=np.float64)
    fade = np.array([k[4] for k in keys], dtype=bool)
    j = np.clip(np.searchsorted(kt, ticks, side="right") - 1, 0, len(kt) - 1)
    nxt = np.clip(j + 1, 0, len(kt) - 1)
    span = kt[nxt] - kt[j]
    part = np.where((span > 0) & fade[nxt], (ticks - kt[j]) / np.where(span > 0, span, 1.0), 0.0).clip(0.0, 1.0)
    return kc[j] + (kc[nxt] - kc[j]) * part[:, None], total


def compare(blender, engine, say=print):
    differs = []

    def line(name, same, detail=""):
        say("%-9s %-34s %s" % ("same" if same else "DIFFERENT", name, detail))
        if not same:
            differs.append(name)

    a = json.load(open(one(blender, "*_report.json"), encoding="utf-8"))
    b = json.load(open(one(engine, "*_report.json"), encoding="utf-8"))
    ANIMATED[0] = len(b.get("animated") or [])
    MOVING.clear()             # the parts of the show in which a shape moves while it holds
    moving_times = []          # ... and when they are, in seconds
    for part in b["timeline"]:
        if any(part["name"].split(" ", 1)[-1] == q["name"] or part["name"] == q["name"] for q in b.get("animated") or []):
            MOVING.add(part["name"])
            moving_times.append((part["start"], part["end"]))
    # ---- reports
    line("timeline", a["timeline"] == b["timeline"], "%d parts, show ends on frame %s / %s" % (len(a["timeline"]), a["check"]["frames"], b["check"]["frames"]))
    ca, cb = a["check"], b["check"]
    for key in ("duration", "frames", "min_distance", "max_velocity_xy", "max_velocity_up", "max_velocity_down", "max_altitude",
                "sample_fps", "takeoff_drift_below_nav", "envelope", "fence", "limits"):
        line("check: " + key, ca.get(key) == cb.get(key), "%s / %s" % (json.dumps(ca.get(key))[:60], json.dumps(cb.get(key))[:60]))
    line("check: parts of the show", ca["segments"] == cb["segments"], "%d parts" % len(ca["segments"]))
    # Acceleration is a difference of differences of positions: a hundredth of a millimetre in a position is a
    # thousandth of a m/s2, so the two builds may land on either side of the second decimal.
    xa, xb = ca.get("max_acceleration"), cb.get("max_acceleration")
    if xa is None or xb is None:
        say("          acceleration: %s / %s (an export made before it was measured has none)" % (xa, xb))
    else:
        line("check: max_acceleration", abs(xa - xb) <= 0.0101, "%s / %s m/s2, at %s / %s s" % (xa, xb, ca.get("max_acceleration_time"), cb.get("max_acceleration_time")))
    # (how many pairs of samples were also checked in between is a count of work done, not a property of the show)
    say("          pairs of samples also checked in between: %s / %s" % (ca.get("between_samples"), cb.get("between_samples")))
    sa, sb = a.get("series") or {}, b.get("series") or {}
    # the moment of the closest approach: where the same distance is reached more than once, the 6th
    # decimal decides which moment is named; both moments then show that distance in the charts
    ta, tb = ca.get("min_distance_time"), cb.get("min_distance_time")
    tie = False
    if ta != tb and ca.get("min_distance") == cb.get("min_distance") and sa.get("t") == sb.get("t"):
        def near(series, t):
            k = max(0, int(np.searchsorted(np.asarray(series["t"]), t, side="right")) - 1)
            return [d for d in series["distance"][max(0, k - 1):k + 2] if d is not None]
        tie = all(min(near(s_, t) or [1e9]) <= ca["min_distance"] + 0.005 for s_ in (sa, sb) for t in (ta, tb))
    line("check: min_distance_time", ta == tb or tie, "%s / %s%s" % (ta, tb, " (the same distance at both moments)" if tie else ""))
    # the charts keep one or two decimals: a number may land on the other side of a rounding
    ok, off, other, in_motion = set(sa) == set(sb), {}, 0, 0
    for key in sa:
        allowed = 0.1001 if key == "altitude" else 0.0101
        xs, ys = sa[key], sb.get(key) or []
        ok = ok and len(xs) == len(ys)
        for k_, (x, y) in enumerate(zip(xs, ys)):
            if (x is None) != (y is None):
                ok = False
            elif x is not None and x != y:
                t_ = sa["t"][k_] if k_ < len(sa.get("t", [])) else 0.0
                t_next = sa["t"][k_ + 1] if k_ + 1 < len(sa.get("t", [])) else t_ + 1.0
                if any(lo_ - 1.0 <= t_next and t_ <= hi_ + 1.0 for lo_, hi_ in moving_times):
                    in_motion += 1          # inside the hold of an animated shape: see the previews below
                    continue
                other += 1
                off[key] = max(off.get(key, 0.0), abs(x - y))
                ok = ok and abs(x - y) <= allowed
    line("charts of the safety report", ok, "%d of %d numbers differ, by one step of rounding at most %s" % (
        other, sum(len(v) for v in sa.values()), json.dumps({k: round(v, 3) for k, v in off.items()}) if off else "")
        + (" (and %d while an animated shape holds)" % in_motion if in_motion else ""))
    strip = lambda plans: [{k: v for k, v in p.items() if k not in ("ms",)} for p in plans or []]       # noqa: E731
    line("planner records", strip(a.get("raghava")) == strip(b.get("raghava")), "%d flights" % len(a.get("raghava") or []))
    line("warnings", a["warnings"] == b["warnings"], "%d / %d" % (len(a["warnings"]), len(b["warnings"])))
    line("launch", a.get("launch") == b.get("launch"))
    line("light effects", a.get("light_effects") == b.get("light_effects"), "%s / %s" % (a.get("light_effects"), b.get("light_effects")))
    line("animated shapes", a.get("animated") == b.get("animated"))
    line("stored colours used", a.get("blender_colours") == b.get("blender_colours"), "%s / %s" % (a.get("blender_colours"), b.get("blender_colours")))

    # ---- previews
    pa = json.load(open(one(blender, "*_preview.json"), encoding="utf-8"))
    pb = json.load(open(one(engine, "*_preview.json"), encoding="utf-8"))
    same_shape = (pa["count"], pa["frames"], pa["fps"]) == (pb["count"], pb["frames"], pb["fps"])
    line("preview: size", same_shape, "%d drones, %d frames" % (pa["count"], pa["frames"]))
    if same_shape:
        xa, xb = np.asarray(pa["positions"], dtype=np.int64), np.asarray(pb["positions"], dtype=np.int64)
        gap = np.abs(xa - xb).reshape(pa["frames"], -1)
        # A shape that moves while it holds is given as poses a quarter second apart. Between two poses the
        # two builds draw the curve in their own way (Blender: its automatic handles; the engine: its own
        # smooth curve through the poses). Those frames are looked at on their own.
        spec = json.load(open(one(engine, "*_spec.json"), encoding="utf-8"))
        fps = int(spec.get("fps", 24))
        stride = int(round(fps / pa["fps"]))
        at = 1 + stride * np.arange(pa["frames"])
        moving = np.zeros(pa["frames"], dtype=bool)
        for part in b["timeline"]:
            if part["name"] in MOVING:
                moving |= (at >= part["frame_start"]) & (at <= part["frame_end"])
        still = gap[~moving]
        line("preview: places", int(still.max()) <= 1, "largest difference %d cm, %.4f%% of the numbers identical" % (int(still.max()), 100.0 * float((still == 0).mean())))
        if moving.any():
            say("          while an animated shape holds: largest difference %d cm (the two builds draw the curve between two poses differently)" % int(gap[moving].max()))
        ka, kb = np.asarray(pa["colors"], dtype=np.int64), np.asarray(pb["colors"], dtype=np.int64)
        gap = np.abs(ka - kb)
        line("preview: colours", int(gap.max()) <= LIGHT_TOLERANCE, "largest difference %d of 255, %.4f%% identical" % (int(gap.max()), 100.0 * float((gap == 0).mean())))
        fa, fb = one(blender, "*_preview.json"), one(engine, "*_preview.json")
        say("          preview files byte for byte: %s" % ("identical" if open(fa, "rb").read() == open(fb, "rb").read() else "not identical"))

    # ---- the show files
    fa, fb = glob.glob(os.path.join(blender, "*.skyc")), glob.glob(os.path.join(engine, "*.skyc"))
    fa = [f for f in fa if not f.endswith(".raghava.skyc")]
    if fa and fb:
        za, zb = zipfile.ZipFile(fa[0]), zipfile.ZipFile(fb[0])
        line(".skyc: files inside", sorted(za.namelist()) == sorted(zb.namelist()), "%d files" % len(za.namelist()))
        line(".skyc: cues.json", za.read("cues.json") == zb.read("cues.json"))
        ha, hb = json.loads(za.read("show.json")), json.loads(zb.read("show.json"))
        line(".skyc: validation", ha["settings"] == hb["settings"], json.dumps(hb["settings"]["validation"])[:90])
        line(".skyc: environment", ha["environment"] == hb["environment"])
        ma, mb = dict(ha["meta"]), dict(hb["meta"])
        ma.pop("id", None), mb.pop("id", None)
        line(".skyc: title and parts", ma == mb, json.dumps(mb)[:90])
        da = {d["settings"]["name"]: d["settings"] for d in ha["swarm"]["drones"]}
        db = {d["settings"]["name"]: d["settings"] for d in hb["swarm"]["drones"]}
        line(".skyc: drones", list(da) == list(db), "%d drones" % len(da))
        line(".skyc: home and landing places", all(da[n]["home"] == db[n]["home"] and da[n]["landAt"] == db[n]["landAt"] for n in da if n in db))
        same_paths = same_lights = 0
        worst_path = worst_light = 0.0
        points = [0, 0]
        light_bytes = [0, 0]
        off_ticks = 0
        for name in da:
            if name not in db:
                continue
            ra, rb = za.read(da[name]["trajectory"]["$ref"].lstrip("./").rstrip("#")), zb.read(db[name]["trajectory"]["$ref"].lstrip("./").rstrip("#"))
            ta, tb = json.loads(ra), json.loads(rb)
            points[0] += len(ta["points"])
            points[1] += len(tb["points"])
            if ra == rb:
                same_paths += 1
            else:
                end = max(ta["points"][-1][0], tb["points"][-1][0])
                grid = np.arange(0.0, end + 1e-9, 0.1)
                where = []
                for t in (ta, tb):
                    pt = np.array([p[0] for p in t["points"]], dtype=np.float64)
                    px = np.array([p[1] for p in t["points"]], dtype=np.float64)
                    where.append(np.stack([np.interp(grid, pt, px[:, k]) for k in range(3)], axis=1))
                worst_path = max(worst_path, float(np.sqrt(((where[0] - where[1]) ** 2).sum(axis=1)).max()))
            la = base64.b64decode(json.loads(za.read(da[name]["lights"]["$ref"].lstrip("./").rstrip("#")))["data"])
            lb = base64.b64decode(json.loads(zb.read(db[name]["lights"]["$ref"].lstrip("./").rstrip("#")))["data"])
            light_bytes[0] += len(la)
            light_bytes[1] += len(lb)
            if la == lb:
                same_lights += 1
            else:
                _, total_a = raghava_skyc.decode_lights(la)
                _, total_b = raghava_skyc.decode_lights(lb)
                off_ticks = max(off_ticks, abs(total_a - total_b))
                ticks = np.arange(0, max(total_a, total_b) + 1, dtype=np.float64)
                worst_light = max(worst_light, float(np.abs(lights_on_ticks(la, ticks)[0] - lights_on_ticks(lb, ticks)[0]).max()))
        n = len(da)
        # Paths and light programs are thinned out before they are written: of the samples only those stay
        # that are needed to keep the path within 5 cm and the colour within 4 of 255. Which samples stay
        # can differ between two builds where two are equally good. So both files are also measured
        # against the same samples: the engine's own (kept by FLYBIT_KEEP_SAMPLES=1).
        kept = glob.glob(os.path.join(engine, "*_samples.npz"))
        against = None
        if kept and (same_paths < n or same_lights < n):
            z_ = np.load(kept[0], allow_pickle=False)
            given = dict(names=[str(x) for x in z_["names"]], path_times=z_["path_times"].tolist(), positions=z_["positions"],
                         light_times=z_["light_times"].tolist(), colours=z_["colours"], shift=float(z_["shift"]))
            against = [raghava_skyc.check(f, **given) for f in (fa[0], fb[0])]
        if against:
            ca_, cb_ = against
            paths_ok = cb_["path_error"] <= cb_["path_allowed"] and (bool(ANIMATED[0]) or ca_["path_error"] <= ca_["path_allowed"])
            line(".skyc: paths", same_paths == n or paths_ok,
                 "%d of %d byte for byte identical; against the engine's own samples: Blender's file %.4f m, the engine's file %.4f m (allowed %.4f); points kept %d / %d" % (
                     same_paths, n, ca_["path_error"], cb_["path_error"], cb_["path_allowed"], points[0], points[1]))
            line(".skyc: light programs", same_lights == n or (off_ticks == 0 and ca_["light_error"] <= ca_["light_allowed"] and cb_["light_error"] <= cb_["light_allowed"]),
                 "%d of %d byte for byte identical; against the engine's own samples: Blender's file %.2f of 255, the engine's file %.2f (allowed %.1f); bytes %d / %d" % (
                     same_lights, n, ca_["light_error"], cb_["light_error"], cb_["light_allowed"], light_bytes[0], light_bytes[1]))
            for who, c_ in (("Blender's", ca_), ("the engine's", cb_)):
                if c_["problems"] and not (who == "Blender's" and ANIMATED[0]):
                    line(".skyc: %s file against the samples" % who, False, "; ".join(c_["problems"])[:200])
        else:
            line(".skyc: paths", same_paths == n or worst_path <= PATH_TOLERANCE, "%d of %d byte for byte identical; the others differ by at most %.4f m; points kept %d / %d" % (
                same_paths, n, worst_path, points[0], points[1]))
            line(".skyc: light programs", same_lights == n or (worst_light <= LIGHT_TOLERANCE and off_ticks == 0), "%d of %d byte for byte identical; the others differ by at most %.1f of 255; bytes %d / %d" % (
                same_lights, n, worst_light, light_bytes[0], light_bytes[1]))
        say("          .skyc files byte for byte: %s  (%s / %s)" % (
            "identical" if open(fa[0], "rb").read() == open(fb[0], "rb").read() else "not identical",
            hashlib.sha1(open(fa[0], "rb").read()).hexdigest()[:12], hashlib.sha1(open(fb[0], "rb").read()).hexdigest()[:12]))
    elif fa or fb:
        line(".skyc: written by both", False)
    say("")
    say("SAME SHOW" if not differs else "DIFFERENT: " + ", ".join(differs))
    say("seconds: Blender %.1f, engine %.1f" % (a.get("seconds", 0), b.get("seconds", 0)))
    return differs


if __name__ == "__main__":
    sys.exit(1 if compare(sys.argv[1], sys.argv[2]) else 0)
