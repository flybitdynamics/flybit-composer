"""Raghava engine build - Flybit Composer.

Builds a show from the composer's spec without Blender and without Skybrush Studio:

    plan      raghava/plan.py     the storyboard and the motion of every drone
    fly       raghava/engine.py   where every drone is on every frame
    light     raghava/lights.py   the colour of every drone on every frame
    check     raghava/checks.py   distances, speeds, altitude, flight area
    write     raghava/skyc.py     the .skyc show file, read back and compared

    python raghava/build.py <show>_spec.json

It writes what the Blender build (blender/build_show.py) writes, except the .blend:
`<base>_report.json`, `<base>_preview.json`, `<base>.skyc`, `<base>_fx.py`, and
`<base>_motion.npz` (the motion data, from which every position can be worked out again).
Progress goes to standard output as "PROGRESS <percent> <message>" lines.

It needs Python 3 with numpy, raghava.exe and raghava_skyc.exe (raghava/build.bat).
"""

import json
import os
import sys
import time
import traceback

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "blender"))
import lights as raghava_lights  # noqa: E402
import plan as raghava_plan  # noqa: E402
import skyc as raghava_skyc  # noqa: E402
from checks import flight_check  # noqa: E402
from raghava_bridge import Raghava  # noqa: E402

T0 = time.time()
for _stream in (sys.stdout, sys.stderr):          # names of shapes may hold any letters; the composer reads this output as UTF-8
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass
STAGES = []       # (seconds since the start, what began then): where the time of a build goes
CHUNK = 240       # frames worked out at a time


def progress(pct, message):
    if not STAGES or pct != STAGES[-1][2]:
        STAGES.append((round(time.time() - T0, 1), message.split(":")[0][:40], pct))
    print("PROGRESS %d %s" % (pct, message), flush=True)


def stage_times():
    """Seconds spent in each part of the build, in order."""
    out, end = [], round(time.time() - T0, 1)
    for k, (at, name, _pct) in enumerate(STAGES):
        nxt = STAGES[k + 1][0] if k + 1 < len(STAGES) else end
        if out and out[-1][0] == name:
            out[-1][1] = round(out[-1][1] + nxt - at, 1)
        else:
            out.append([name, round(nxt - at, 1)])
    return out


def fail(message):
    raise RuntimeError(message)


def own_check(board, motion):
    """The engine against the plan, before anything else is done with its positions: whenever a
    formation holds, every drone has to be on its own place of that formation, to a hair. Returns
    the largest distance found (metres)."""
    frames, wanted = [], []
    for e in board:
        mapping = np.asarray(e.mapping, dtype=np.int64)
        if e.poses is None:
            for frame in sorted({e.frame_start, e.frame_end}):
                frames.append(frame)
                wanted.append(e.points[mapping])
        else:
            for frame, pose in zip(e.poses[0], e.poses[1]):
                frames.append(frame)
                wanted.append(pose[mapping])
    worst = 0.0
    for lo in range(0, len(frames), CHUNK):
        there = motion.positions(frames[lo:lo + CHUNK])
        if not np.isfinite(there).all():
            fail("The Raghava engine produced a position that is not a number.")
        worst = max(worst, float(np.abs(there - np.asarray(wanted[lo:lo + CHUNK])).max()))
    return worst


def main(spec_path):
    with open(spec_path, encoding="utf-8") as f:
        spec = json.load(f)
    out_dir, base = spec["out_dir"], spec["file_base"]
    skyc_path = os.path.join(out_dir, base + ".skyc")
    fx_name = base + "_fx.py"
    report = {"ok": False, "warnings": [], "files": {}}

    fps = int(spec.get("fps", 24))
    export = spec.get("export") or {}
    plan_only = bool(export.get("plan_only"))
    limits, takeoff = spec["limits"], spec["takeoff"]
    count = int(spec["drone_count"])
    scenes = spec["scenes"]
    if not scenes:
        fail("The show has no scenes.")
    for sc in scenes:
        if len(sc["points"]) != count:
            fail("Shape '%s' has %d points but the show has %d drones." % (sc["name"], len(sc["points"]), count))

    # ---- 1. the plan: storyboard and motion ------------------------------
    progress(4, "Planning the show for %d drones" % count)
    launch = takeoff.get("mode", "layers")
    launch_info = {"mode": launch}
    if launch != "layers":
        # Straight from the floor: every drone flies a straight line from the pad into the first
        # formation, all at the same time. That keeps the safety distance only when the drones
        # already stand far enough apart on the pad, so a dense pad is refused.
        safe = float(takeoff.get("spacing") or limits["min_distance"] * 1.45)
        pitch = float(takeoff["grid_spacing"])
        if pitch < safe - 1e-6:
            fail("Straight-from-the-floor launch needs the drones at least %.1f m apart on the pad (it is %.1f m). "
                 "Widen the pad or use the Skybrush lift." % (safe, pitch))
        launch_info.update(pad_spacing=pitch)
    rag = Raghava(spec.get("raghava_exe") or os.path.join(HERE, "raghava.exe"), raghava_plan.planning_limits(limits),
                  floor=limits.get("min_nav_altitude", 2.5), ceiling=limits["max_altitude"])
    board, motion, _notes = raghava_plan.plan(spec, rag)
    pad = board[0].points
    scene_board = [e for e in board if getattr(e, "scene", None) is not None]
    scene_entries = [e.name for e in scene_board]
    first, show_end = int(board[0].frame_start), int(board[-1].frame_end)
    timeline = [
        {"name": e.name, "frame_start": e.frame_start, "frame_end": e.frame_end,
         "start": round((e.frame_start - 1) / fps, 2), "end": round((e.frame_end - 1) / fps, 2)}
        for e in board
    ]
    report["planner"] = {"requested": "raghava", "used": "raghava", "online_access": False, "notes": []}
    report["animated"] = [{"name": scenes[e.scene]["name"], "keyframes": len(e.poses[0])} for e in scene_board if e.poses is not None]

    progress(30, "Checking the engine against the plan")
    began = time.time()
    off = own_check(board, motion)
    report["engine"] = {"name": "raghava", "numpy": np.__version__, "python": "%d.%d.%d" % sys.version_info[:3],
                        "levels": int(motion.target.shape[1]), "curves": len(motion.curves), "hold_error": round(off, 7),
                        "hold_check_seconds": round(time.time() - began, 1)}
    if off > 1e-3:
        fail("The Raghava engine does not put the drones on their places (off by %.4f m). Nothing was written." % off)

    # ---- 2. the looks ------------------------------------------------------
    planned, functions, table = [], None, None
    if not plan_only:
        progress(34, "Building light effects")
        fx = raghava_lights.FxFile(spec["fx_library"], spec["fx_registry"])
        fx.music = spec.get("music_react")
        holds = [(e.frame_start, e.frame_end) for e in scene_board]
        place = [np.asarray(e.mapping, dtype=np.int64) for e in scene_board]
        table, used = raghava_lights.bake_colour_table(scenes, holds, place, count, fps, show_end, report["warnings"])
        if any(sc.get("baked") for sc in scenes):
            report["blender_colours"] = used
        planned = raghava_lights.plan_effects(spec, scenes, holds, pad.tolist(), show_end, fps, fx,
                                              next((e.frame_start for e in board if e.name == "Takeoff"), None))
        fx.write(os.path.join(out_dir, fx_name))
        report["files"]["fx"] = fx_name
        functions = raghava_lights.fx_functions(fx)
        report["light_effects"] = 1 + (1 if table is not None else 0) + len(planned)
        motion.save(os.path.join(out_dir, base + "_motion.npz"))
        report["files"]["motion"] = base + "_motion.npz"

    # ---- 3. every drone on every frame -----------------------------------
    progress(40, "Flying the show")
    # four samples a second, the rate the paths are written at - also for a plan in the background, so that
    # the numbers shown while editing are the numbers of the export (the Blender build plans with two a second)
    sample_fps = int(spec.get("check_fps", 4))
    step = max(1, fps // sample_fps)
    frames = list(range(1, show_end + 1, step))
    whole = not plan_only and not export.get("skip_skyc")

    def every(rate):
        # the frames a rate stands for: from the first frame in whole steps, and always the last one
        stride = max(1, int(fps // max(1, int(rate))))
        out = list(range(first, show_end + 1, stride))
        return out if out[-1] == show_end else out + [show_end]

    path_frames = every(export.get("trajectory_fps", 4)) if whole else []
    light_frames = every(export.get("light_fps", 25)) if whole else []
    lit = sorted(set(light_frames) | set(frames)) if not plan_only else []       # frames whose colours are wanted
    kept = sorted(set(frames) | set(path_frames))                               # frames whose positions are kept
    walked = sorted(set(lit) | set(kept))
    row_of = {f: k for k, f in enumerate(kept)}
    lit_row = {f: k for k, f in enumerate(lit)}
    where = np.zeros((len(kept), count, 3), dtype=np.float32)
    colours = np.zeros((len(lit), count, 3), dtype=np.uint8)
    mapping_at = raghava_plan.mapping_at(board)
    for lo in range(0, len(walked), CHUNK):
        part = walked[lo:lo + CHUNK]
        there = motion.positions(part)
        if not np.isfinite(there).all():
            fail("The Raghava engine produced a position that is not a number.")
        for k, frame in enumerate(part):
            if frame in row_of:
                where[row_of[frame]] = there[k]
        if lit:
            mine = [k for k, frame in enumerate(part) if frame in lit_row]
            if mine:
                got = raghava_lights.render(planned, functions, [part[k] for k in mine], there[mine], mapping_at, show_end, fps, table)
                colours[[lit_row[part[k]] for k in mine]] = got
        done = min(1.0, (lo + len(part)) / len(walked))
        progress(40 + int(40 * done), "Flying the show: %d%%" % int(100 * done))

    # ---- 4. flight check + preview ---------------------------------------
    progress(81, "Checking the flight (distance, speed, altitude)")
    pos = where[[row_of[f] for f in frames]]
    flight_check(report, spec, pos, frames, fps, step, show_end, sample_fps, limits, board, scenes, scene_entries, launch_info, rag.plans)
    report["timeline"] = timeline
    if plan_only:
        report["ok"] = True
        report["seconds"] = round(time.time() - T0, 1)
        report["timing"] = stage_times()
        return report

    col = colours[[lit_row[f] for f in frames]]
    pstep = max(1, sample_fps // int(spec.get("preview_fps", 2)))
    preview = {
        "fps": sample_fps / pstep,
        "count": count,
        "frames": len(frames[::pstep]),
        "positions": np.round(pos[::pstep] * 100).astype(int).ravel().tolist(),
        "colors": col[::pstep].ravel().tolist(),
        "timeline": timeline,
    }
    with open(os.path.join(out_dir, base + "_preview.json"), "w", encoding="utf-8") as f:
        json.dump(preview, f, separators=(",", ":"))
    report["files"]["preview"] = base + "_preview.json"

    # ---- 5. the .skyc show file ------------------------------------------
    progress(86, "Exporting .skyc show file")
    if export.get("skip_skyc"):
        report["ok"] = True
        report["seconds"] = round(time.time() - T0, 1)
        report["timing"] = stage_times()
        return report
    began = time.time()
    shift = -first / fps
    f32 = raghava_plan.f32
    validation = {
        "maxAltitude": round(f32(limits["max_altitude"]), 3), "maxVelocityXY": round(f32(limits["max_velocity_xy"]), 3),
        "maxVelocityZ": round(f32(limits["max_velocity_z"]), 3),
        # the two below are not set by the composer's limits in the Blender build either: Skybrush Studio's own defaults
        "maxAccelerationXY": 4.0, "maxAccelerationZ": 4.0,
        "minDistance": round(f32(limits["min_distance"]), 3), "minNavAltitude": 2.5, "maxYawRate": 30.0,
    }
    cues = []
    for e in board:                       # the time markers Skybrush Studio sets from its storyboard
        cues.append(("at %s" % e.name, e.frame_start / fps + shift))
        if e.duration > 0:
            cues.append(("%s ends" % e.name, (e.frame_start + e.duration) / fps + shift))
    cues = list(dict(cues).items())
    # the parts of the show: takeoff, show, landing, when the storyboard has them in that order
    groups = []
    for e in board:
        if groups and groups[-1][0] == e.purpose:
            groups[-1][1].append(e)
        else:
            groups.append((e.purpose, [e]))
    purposes = [g[0] for g in groups]
    segments = {}
    if "UNSPECIFIED" not in purposes and purposes == [q for q in ("TAKEOFF", "SHOW", "LANDING") if q in purposes]:
        for purpose, members in groups:
            segments[purpose.lower()] = (members[0].frame_start / fps + shift, members[-1].frame_end / fps + shift)
    given = dict(names=list(motion.names), path_times=[f / fps for f in path_frames], positions=where[[row_of[f] for f in path_frames]],
                 light_times=[f / fps for f in light_frames], colours=colours[[lit_row[f] for f in light_frames]], shift=shift)
    summary = raghava_skyc.write(skyc_path, title=os.path.basename(skyc_path).split(".")[0], validation=validation, cues=cues,
                                 segments=segments, show_type="outdoor", **given)
    if os.environ.get("FLYBIT_KEEP_SAMPLES"):
        # development: the samples the file was written from, so that another build's file can be measured against them
        np.savez_compressed(os.path.join(out_dir, base + "_samples.npz"), names=np.array(given["names"]), path_times=np.array(given["path_times"]),
                            positions=given["positions"], light_times=np.array(given["light_times"]), colours=given["colours"], shift=shift)
    progress(94, "Reading the show file back")
    summary["check"] = raghava_skyc.check(skyc_path, **given)
    summary["seconds"] = round(time.time() - began, 1)
    report["skyc"] = dict(summary, writer="raghava")
    if not summary["check"]["ok"]:
        os.remove(skyc_path)
        fail("The show file does not read back as the show that was worked out (%s). It was not kept." % (
            "; ".join(summary["check"]["problems"]) or "path %.3f m, lights %.1f" % (summary["check"]["path_error"], summary["check"]["light_error"])))
    report["files"]["skyc"] = os.path.basename(skyc_path)

    report["ok"] = True
    report["seconds"] = round(time.time() - T0, 1)
    report["timing"] = stage_times()
    return report


if __name__ == "__main__":
    out = {"ok": False}
    report_path = None
    try:
        with open(sys.argv[1], encoding="utf-8") as f:
            _spec = json.load(f)
        report_path = os.path.join(_spec["out_dir"], _spec["file_base"] + "_report.json")
        out = main(sys.argv[1])
    except Exception as ex:  # noqa: BLE001 - reported back to the composer
        traceback.print_exc()
        out = {"ok": False, "error": str(ex)}
    if report_path:
        with open(report_path, "w", encoding="utf-8") as f:
            json.dump(out, f, indent=1)
    progress(100, "Done" if out.get("ok") else "Failed: %s" % out.get("error"))
    sys.exit(0 if out.get("ok") else 1)
