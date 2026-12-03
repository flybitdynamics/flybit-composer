"""Holds the composer's own planner and engine against a show that Blender built.

    "<Blender>/5.2/python/bin/python.exe" raghava/compare_engine.py <folder of a Blender build made with FLYBIT_ENGINE=shadow>

That folder holds the show's spec, the storyboard Skybrush made (`*_storyboard.json`) and the
motion data as Blender holds it (`*_motion.npz`). The show is planned again here from the spec
alone, and compared:
    - the storyboard: every entry's name, first frame and length
    - the pairing of drones and places in every formation
    - the place of every drone on every frame
"""
import glob
import json
import os
import sys
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "blender"))
import plan as raghava_plan  # noqa: E402
from engine import Motion  # noqa: E402
from raghava_bridge import Raghava  # noqa: E402


def compare(folder, every=1, quiet=False):
    spec = json.load(open(glob.glob(os.path.join(folder, "*_spec.json"))[0], encoding="utf-8"))
    theirs = json.load(open(glob.glob(os.path.join(folder, "*_storyboard.json"))[0], encoding="utf-8"))
    blender = Motion.load(glob.glob(os.path.join(folder, "*_motion.npz"))[0])
    L = spec["limits"]
    rag = Raghava(os.path.join(HERE, "raghava.exe"), raghava_plan.planning_limits(L), floor=L.get("min_nav_altitude", 2.5), ceiling=L["max_altitude"])
    began = time.time()
    board, motion, notes = raghava_plan.plan(spec, rag)
    planned = time.time() - began
    out = {"drones": len(motion.names), "entries": len(board), "plan_seconds": round(planned, 2), "problems": []}
    say = (lambda *a: None) if quiet else print

    # the pad
    pad = np.asarray(theirs["grid"], dtype=np.float64)
    out["pad_error"] = float(np.abs(pad - board[0].points).max())
    # the storyboard
    if [e.name for e in board] != [e["name"] for e in theirs["entries"]]:
        out["problems"].append("entries differ: %s / %s" % ([e.name for e in board], [e["name"] for e in theirs["entries"]]))
    late = 0
    for mine, other in zip(board, theirs["entries"]):
        if (mine.frame_start, mine.duration) != (other["frame_start"], other["duration"]):
            late += 1
            out["problems"].append("%s: frames %d+%d here, %d+%d in Blender" % (mine.name, mine.frame_start, mine.duration, other["frame_start"], other["duration"]))
    out["entries_with_other_timing"] = late
    # the pairings
    other_pairs = 0
    for mine, other in zip(board, theirs["entries"]):
        if other.get("mapping") is not None and list(mine.mapping) != list(other["mapping"]):
            other_pairs += 1
            say("   pairing differs in", mine.name)
    out["entries_with_other_pairing"] = other_pairs
    # markers of every formation
    worst = 0.0
    for mine, other in zip(board, theirs["entries"]):
        if other["markers"]:
            worst = max(worst, float(np.abs(np.asarray(other["markers"]) - mine.points).max()))
    out["marker_error"] = worst
    # every drone on every frame
    if motion.last == blender.last and not out["problems"]:
        frames = np.arange(motion.first, motion.last + 1, every)
        began = time.time()
        a = motion.positions(frames)
        out["engine_seconds"] = round(time.time() - began, 2)
        b = blender.positions(frames)
        gap = np.sqrt(((a - b) ** 2).sum(axis=2))
        at = np.unravel_index(int(gap.argmax()), gap.shape)
        out.update(frames=len(frames), position_error=float(gap.max()), position_error_frame=int(frames[at[0]]), position_error_drone=int(at[1]),
                   position_mean_error=float(gap.mean()))
        # where it is largest: in which part of the show
        part = "?"
        for e in board:
            if e.frame_start <= frames[at[0]] <= e.frame_end:
                part = "while %s holds" % e.name
                break
            if frames[at[0]] < e.frame_start:
                part = "on the flight into %s" % e.name
                break
        out["position_error_where"] = part
        # the same, leaving out the holds of shapes that move by themselves
        still = np.ones(len(frames), dtype=bool)
        for e in board:
            if e.poses is not None:
                still &= ~((frames >= e.frame_start) & (frames <= e.frame_end))
        out["position_error_outside_animations"] = float(gap[still].max()) if still.any() else 0.0
    return out


mapping_at = raghava_plan.mapping_at


def show_lights(spec, board, pad):
    """The light effects of a planned show: (planned effects, the looks' functions, stored colours or None)."""
    import lights as raghava_lights
    fps = int(spec.get("fps", 24))
    scenes = spec["scenes"]
    scene_entries = [e for e in board if getattr(e, "scene", None) is not None]
    holds = [(e.frame_start, e.frame_end) for e in scene_entries]
    show_end = board[-1].frame_end
    takeoff = next((e.frame_start for e in board if e.name == "Takeoff"), None)
    fx = raghava_lights.FxFile(spec["fx_library"], spec["fx_registry"])
    fx.music = spec.get("music_react")
    warnings = []
    table, used = raghava_lights.bake_colour_table(scenes, holds, [np.asarray(e.mapping) for e in scene_entries], len(pad), fps, show_end, warnings)
    planned = raghava_lights.plan_effects(spec, scenes, holds, [list(p) for p in np.asarray(pad).tolist()], show_end, fps, fx, takeoff)
    return planned, raghava_lights.fx_functions(fx), table, fx, warnings


def compare_lights(folder, quiet=False):
    """The colours of the engine against the colours Blender produced (the preview of a full export)."""
    import lights as raghava_lights
    spec = json.load(open(glob.glob(os.path.join(folder, "*_spec.json"))[0], encoding="utf-8"))
    prev = json.load(open(glob.glob(os.path.join(folder, "*_preview.json"))[0], encoding="utf-8"))
    L = spec["limits"]
    rag = Raghava(os.path.join(HERE, "raghava.exe"), raghava_plan.planning_limits(L), floor=L.get("min_nav_altitude", 2.5), ceiling=L["max_altitude"])
    board, motion, _notes = raghava_plan.plan(spec, rag)
    fps = int(spec.get("fps", 24))
    n, shown = prev["count"], prev["frames"]
    stride = int(round(fps / prev["fps"]))
    frames = list(range(1, motion.last + 1, stride))[:shown]
    theirs = np.asarray(prev["colors"], dtype=np.int64).reshape(shown, n, 3)[:len(frames)]
    there = np.asarray(prev["positions"], dtype=np.float64).reshape(shown, n, 3)[:len(frames)] / 100.0
    began = time.time()
    where = motion.positions(frames)
    planned, functions, table, _fx, _warn = show_lights(spec, board, board[0].points)
    ours = raghava_lights.render(planned, functions, frames, where, mapping_at(board), motion.last, fps, table).astype(np.int64)
    seconds = time.time() - began
    gap = np.abs(ours - theirs).max(axis=2)
    at = np.unravel_index(int(gap.argmax()), gap.shape)
    out = {"frames": len(frames), "drones": n, "effects": len(planned) + 1 + (1 if table is not None else 0), "seconds": round(seconds, 1),
           "colour_error": int(gap.max()), "colour_error_frame": int(frames[at[0]]), "colour_error_drone": int(at[1]),
           "same": round(float((gap == 0).mean()) * 100, 3), "within_1": round(float((gap <= 1).mean()) * 100, 4), "within_2": round(float((gap <= 2).mean()) * 100, 4),
           "position_error_cm_grid": round(float(np.abs(where - there).max()), 4)}
    if gap.max() > 2 and not quiet:
        f, d = at
        print("   worst: frame %d drone %d engine %s Blender %s" % (frames[f], d, ours[f, d].tolist(), theirs[f, d].tolist()))
        active = [p["name"] for p in planned if 0 <= frames[f] - p["start"] < p["duration"]]
        print("   effects on that frame:", active)
    return out


if __name__ == "__main__" and len(sys.argv) > 2 and sys.argv[2] == "lights":
    for k, v in compare_lights(sys.argv[1]).items():
        print("%-34s %s" % (k, v))
elif __name__ == "__main__":
    res = compare(sys.argv[1], every=int(sys.argv[2]) if len(sys.argv) > 2 else 1)
    for k, v in res.items():
        print("%-34s %s" % (k, v))
