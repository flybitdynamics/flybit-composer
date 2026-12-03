"""Build a complete Skybrush drone show from a composer spec, headless.

    blender -b --python build_show.py -- <spec.json>

Uses the very same Skybrush Studio operators an artist clicks by hand:
takeoff grid -> takeoff -> formations appended to the storyboard (transition
length worked out by Skybrush) -> recalculate transitions -> return to home ->
land -> light effects -> save .blend -> export .skyc -> flight check.

Progress is reported on stdout as lines starting with "PROGRESS ".
"""

import json
import math
import os
import shutil
import struct
import sys
import time
import traceback
import zlib

import bpy
import numpy as np

T0 = time.time()
if os.environ.get("FLYBIT_DEBUG"):
    import faulthandler
    faulthandler.dump_traceback_later(40, exit=True)


sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "raghava"))
from checks import flight_check  # noqa: E402
from plan import calm_frames, f32, hover_layers, launch_pad, planning_acceleration, planning_limits  # noqa: E402
from lights import (BLEND_MODES, GROUP_EDGE, FxFile, bake_colour_table, bounds_of, colour_stops, hex_to_rgb,  # noqa: E402,F401
                    places_of, plan_effects, read_png, srgb_to_linear)

STAGES = []       # (seconds since the start, what began then): where the time of an export goes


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


def run(op, label, **kwargs):
    result = op(**kwargs)
    if "FINISHED" not in result:
        fail("Skybrush step failed: %s" % label)


def bake_blender_colours(scenes, holds, drones, fps, show_end, sampling, report):
    """Stored colours laid on this show's frames (see lights.bake_colour_table). Here the place of
    every drone in every scene is read from Blender: where the drones stand when the scene begins."""
    if not any(sc.get("baked") for sc in scenes):
        return None
    want = sorted({holds[i][0] for i, sc in enumerate(scenes) if sc.get("baked") or (i + 1 < len(scenes) and scenes[i + 1].get("baked"))})
    stand = {}
    for frame, _t in sampling.each_frame_in(want, context=bpy.context):
        stand[frame] = [tuple(sampling.get_position_of_object(d)) for d in drones]
    place = [places_of(stand[holds[i][0]], sc["points"]) if holds[i][0] in stand else None for i, sc in enumerate(scenes)]
    table, used = bake_colour_table(scenes, holds, place, len(drones), fps, show_end, report["warnings"])
    report["blender_colours"] = used
    return table


BAKED_FX = '''
# Flybit Composer: the colours of a show imported from Blender, one row of the
# table per frame, one colour per drone. The table lies next to this file.
# Skybrush runs this file anew for every frame: that is why it is a small file of
# its own, and why the table is kept outside it and read from disk only once.
def blender_colors(effect, context, frame, *, out):
    import os
    import sys
    kept = sys.__dict__.setdefault("_flybit_blender_colours", {})
    table = None
    for path in (os.path.join(os.path.dirname(os.path.abspath(__file__)), %(name)r), %(path)r):
        if path in kept:
            table = kept[path]
            break
        if os.path.isfile(path):
            import numpy
            kept.clear()
            table = kept[path] = numpy.load(path)
            break
    out[:] = 0.0
    if table is None or frame < 0 or frame >= len(table):
        return None
    row = table[frame]
    n = min(len(out), len(row))
    out[:n] = row[:n] / 255.0
    return None
'''


FX_MODULES = {}


def keep_effect_modules_loaded():
    """Skybrush reads and runs the Python file of a light effect again for every effect on
    every frame it evaluates (and once more every time it looks up the function's name): tens
    of thousands of times in one export, a quarter of its time and more. During this build the
    file is loaded once and kept. The colours are the same: the effect functions keep no state
    between frames. (Only this headless build is changed, not Skybrush Studio itself.)"""
    if os.environ.get("FLYBIT_NO_FASTFX"):
        return
    import sbstudio.plugin.model.light_effects as light_effects
    original = light_effects.load_module

    def load(path):
        module = FX_MODULES.get(path)
        if module is None:
            module = FX_MODULES[path] = original(path)
        return module

    light_effects.load_module = load


FX_QUICK = {}


def quick_light_outputs():
    """Skybrush works out a custom light effect by calling its function once for every drone,
    with six named arguments, also for the drones a paint group does not touch: with a thousand
    drones and twenty looks that is hundreds of millions of calls in one export. The composer's
    fx file holds, next to each of those functions, one that fills in the whole fleet in a single
    call (`<name>__all`); during this build Skybrush is given that one. The numbers are the same."""
    if os.environ.get("FLYBIT_NO_FASTFX"):
        return
    import sbstudio.plugin.model.light_effects as light_effects
    cls = light_effects.LightEffect
    original = cls._get_output_based_on_output_type

    def output(self, axis, context, frame, *, out):
        try:
            if (self.output_y if axis == "y" else self.output) == "CUSTOM":
                key = (self.id, axis)
                fn = FX_QUICK.get(key)
                if fn is None:
                    spec_ = self.output_function_y if axis == "y" else self.output_function
                    module = light_effects.load_module(os.path.abspath(spec_.path)) if spec_.path and spec_.name else None
                    fn = FX_QUICK[key] = getattr(module, spec_.name + "__all", False) if module else False
                if fn:
                    fn(frame, self.get_time_fraction_for_frame(frame), context.positions.as_coordinate_sequence, context.mapping, out)
                    return None
        except Exception:  # noqa: BLE001 - anything unexpected: Skybrush's own way, which is always right
            FX_QUICK[(getattr(self, "id", None), axis)] = False
        return original(self, axis, context, frame, out=out)

    cls._get_output_based_on_output_type = output


def drop_viewport_tasks():
    """Skybrush redraws two viewport overlays on every frame change: its live safety check
    (the distance of every drone to every other one) and the pyro markers. Nobody looks at a
    viewport in this headless build, the flight check further down measures the show itself,
    and neither overlay goes into the files; stepping through the show is much quicker without them."""
    if os.environ.get("FLYBIT_NO_FASTFX"):
        return
    for name in ("frame_change_post", "depsgraph_update_post"):
        handlers = getattr(bpy.app.handlers, name)
        for fn in list(handlers):
            if getattr(fn, "__name__", "") in ("run_safety_check", "run_update_pyro_overlay_markers"):
                handlers.remove(fn)


def colours_now(drones):
    """Colours of all drones on the current frame, 0..255, in the order of `drones`."""
    from sbstudio.plugin.utils import sampling
    try:
        from sbstudio.plugin.tasks.light_effects import _light_effect_updater as led
    except Exception:  # noqa: BLE001 - an add-on that names it differently: colours are read drone by drone
        led = None
    table = getattr(getattr(led, "_session", None), "_final_colors", None)
    rows = [led._drone_to_row_index.get(d) for d in drones] if table is not None else [None]
    if table is not None and None not in rows:
        c = np.asarray(table, dtype=np.float32)[rows, :3]
    else:
        c = np.array([sampling.get_final_color_of_drone(d)[:3] for d in drones], dtype=np.float32)
    return np.clip(np.rint(c * np.float32(255.0)), 0, 255).astype(np.uint8)


def walk_show(drones, walked, wanted, lights=True, tell=None):
    """Sets Blender to each frame of `walked` and reads the drones: their places on the frames
    in `wanted`, their colours on every frame (when lights is on). Returns two dicts by frame."""
    from sbstudio.plugin.tasks.light_effects import suspended_color_update_callbacks, suspended_light_effects
    from sbstudio.plugin.utils import sampling
    seen_pos, seen_col = {}, {}
    with (suspended_color_update_callbacks() if lights else suspended_light_effects()):
        for k, (frame, _t) in enumerate(sampling.each_frame_in(walked, context=bpy.context)):
            if frame in wanted:
                seen_pos[frame] = np.array([sampling.get_position_of_object(d) for d in drones], dtype=np.float32)
            if lights:
                seen_col[frame] = colours_now(drones)
            if tell and k % 150 == 0:
                tell(k / len(walked))
    return seen_pos, seen_col


def walk_helper(job_path):
    """A second Blender that reads a part of the frames of the saved show (see walk_in_parts)."""
    with open(job_path, encoding="utf-8") as f:
        job = json.load(f)
    keep_effect_modules_loaded()
    quick_light_outputs()
    drop_viewport_tasks()
    by_name = {d.name: d for d in bpy.data.collections["Drones"].objects}
    drones = [by_name[n] for n in job["drones"]]
    seen_pos, seen_col = walk_show(drones, job["walked"], set(job["wanted"]))
    at = sorted(seen_pos)
    np.savez(job["out"], pos_frames=np.array(at, dtype=np.int64), pos=np.array([seen_pos[f] for f in at], dtype=np.float32).reshape(len(at), len(drones), 3),
             col_frames=np.array(job["walked"], dtype=np.int64), col=np.array([seen_col[f] for f in job["walked"]], dtype=np.uint8))


def walk_in_parts(drones, walked, wanted, blend_path, tell=None):
    """The walk through the show, shared between this Blender and a few more that open the
    saved .blend: Blender needs several milliseconds for every frame whatever is done with it,
    and a frame does not depend on the one before. Each helper reads a stretch of the frames;
    a stretch whose helper fails is read here. The result is the same as walking alone."""
    import subprocess
    import tempfile
    cores = os.cpu_count() or 2
    parts = int(os.environ.get("FLYBIT_WALKERS") or min(4, max(1, cores // 2)))
    if len(walked) * len(drones) < 400000 or parts < 2 or not os.path.isfile(blend_path):
        return walk_show(drones, walked, wanted, tell=tell) + (1,)
    tmp = tempfile.mkdtemp(prefix="flybit-walk-")
    edges = [len(walked) * k // parts for k in range(parts + 1)]
    helpers = []
    for k in range(1, parts):
        chunk = walked[edges[k]:edges[k + 1]]
        job = {"drones": [d.name for d in drones], "walked": chunk, "wanted": sorted(wanted & set(chunk)), "out": os.path.join(tmp, "part%d.npz" % k)}
        job_path = os.path.join(tmp, "job%d.json" % k)
        with open(job_path, "w", encoding="utf-8") as f:
            json.dump(job, f)
        proc = subprocess.Popen([bpy.app.binary_path, "-b", blend_path, "--python", os.path.abspath(__file__), "--", "--walk", job_path],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        helpers.append((job, proc))
    seen_pos, seen_col = walk_show(drones, walked[edges[0]:edges[1]], wanted, tell=tell)
    used = 1
    for job, proc in helpers:
        try:
            proc.wait(timeout=7200)
            got = np.load(job["out"])
            if list(got["col_frames"]) != job["walked"] or got["col"].shape[1] != len(drones):
                raise RuntimeError("incomplete")
            for f, row in zip(got["pos_frames"].tolist(), got["pos"]):
                seen_pos[f] = row
            for f, row in zip(got["col_frames"].tolist(), got["col"]):
                seen_col[f] = row
            used += 1
        except Exception:  # noqa: BLE001 - that stretch is read here instead
            more_pos, more_col = walk_show(drones, job["walked"], wanted)
            seen_pos.update(more_pos)
            seen_col.update(more_col)
    for name in os.listdir(tmp):
        try:
            os.remove(os.path.join(tmp, name))
        except OSError:
            pass
    try:
        os.rmdir(tmp)
    except OSError:
        pass
    return seen_pos, seen_col, used


def fcurves_of(obj):
    """Every animation curve of a Blender object (Blender 4.4+ keeps them in layers, older ones in the action itself)."""
    data = obj.animation_data
    action = data.action if data else None
    if action is None:
        return []
    if getattr(action, "layers", None) is not None and len(action.layers):
        slot = getattr(data, "action_slot", None)
        out = []
        for layer in action.layers:
            for strip in layer.strips:
                for bag in getattr(strip, "channelbags", []):
                    if slot is None or getattr(bag, "slot", None) is None or bag.slot == slot:
                        out.extend(bag.fcurves)
        return out
    return list(action.fcurves)


def dump_motion(path, drones, fps, first, last):
    """Writes the motion of the show as Blender holds it, for the Raghava engine (raghava/engine.py):
    for every drone its targets in order and the curve of each target's pull, for every marker its
    place and, if it moves, the curves of its place. Nothing is sampled: these are the constraints
    and the curves themselves, point by point with their handles."""
    modes = {"CONSTANT": 0, "LINEAR": 1, "BEZIER": 2}
    curves, known = [], {}

    def curve_of(fc):
        if fc.extrapolation != "CONSTANT" or len(fc.modifiers):
            fail("An animation curve of the show is of a kind the Raghava engine does not read (%s)." % fc.data_path)
        keys = np.array([[k.co[0], k.co[1], k.handle_left[0], k.handle_left[1], k.handle_right[0], k.handle_right[1], modes.get(k.interpolation, 2)]
                         for k in fc.keyframe_points], dtype=np.float64).reshape(-1, 7)
        tag = keys.tobytes()
        if tag not in known:
            known[tag] = len(curves)
            curves.append(keys)
        return known[tag]

    def constant(value):
        return curve_of_keys(np.array([[0.0, value, -1.0, value, 1.0, value, 0]], dtype=np.float64))

    def curve_of_keys(keys):
        tag = keys.tobytes()
        if tag not in known:
            known[tag] = len(curves)
            curves.append(keys)
        return known[tag]

    markers, marker_at, marker_curve = {}, [], []

    def marker_of(obj):
        if obj.name not in markers:
            if obj.parent is not None or len(obj.constraints):
                fail("The marker %s is moved by something the Raghava engine does not read." % obj.name)
            own = [-1, -1, -1]
            for fc in fcurves_of(obj):
                if fc.data_path == "location":
                    own[fc.array_index] = curve_of(fc)
                elif fc.data_path.startswith(("rotation", "scale", "delta")):
                    pass            # a point has no size or direction
            markers[obj.name] = len(marker_at)
            marker_at.append([float(v) for v in obj.location])
            marker_curve.append(own)
        return markers[obj.name]

    rows, start = [], []
    for d in drones:
        by_path = {fc.data_path: fc for fc in fcurves_of(d)}
        if any(path_.startswith(("location", "delta_location")) for path_ in by_path) or d.parent is not None:
            fail("The drone %s is moved by something the Raghava engine does not read." % d.name)
        levels = []
        for c in d.constraints:
            if c.mute:
                continue
            if c.type != "COPY_LOCATION" or c.target is None or c.subtarget or not (c.use_x and c.use_y and c.use_z) or c.use_offset \
                    or c.invert_x or c.invert_y or c.invert_z or c.target_space != "WORLD" or c.owner_space != "WORLD":
                fail("The drone %s has a constraint the Raghava engine does not read (%s)." % (d.name, c.name))
            fc = by_path.get('constraints["%s"].influence' % c.name)
            levels.append((marker_of(c.target), curve_of(fc) if fc is not None else constant(float(c.influence))))
        rows.append(levels)
        start.append([float(v) for v in d.location])
    depth = max(len(r) for r in rows)
    target = np.full((len(rows), depth), -1, dtype=np.int64)
    pull = np.zeros((len(rows), depth), dtype=np.int64)
    for i, levels in enumerate(rows):
        for k, (m, c) in enumerate(levels):
            target[i, k], pull[i, k] = m, c
    offsets = np.concatenate([[0], np.cumsum([len(k) for k in curves])]).astype(np.int64)
    np.savez_compressed(path, names=np.array([d.name for d in drones]), start=np.array(start, dtype=np.float64), target=target, pull=pull,
                        curve_keys=np.concatenate(curves) if curves else np.zeros((0, 7)), curve_offsets=offsets,
                        marker_at=np.array(marker_at, dtype=np.float64).reshape(-1, 3), marker_curve=np.array(marker_curve, dtype=np.int64).reshape(-1, 3),
                        fps=float(fps), first=int(first), last=int(last))
    return {"levels": int(depth), "curves": len(curves), "markers": len(marker_at), "moving_markers": int((np.array(marker_curve).reshape(-1, 3) >= 0).any(axis=1).sum())}


def set_ramp(effect, stops):
    """stops: list of (position 0..1, [r, g, b] sRGB 0..1, alpha)."""
    ramp = effect.texture.color_ramp
    ramp.interpolation = "LINEAR"
    elements = ramp.elements
    while len(elements) > 1:
        elements.remove(elements[-1])
    for i, (pos, rgb, alpha) in enumerate(stops):
        elt = elements[0] if i == 0 else elements.new(pos)
        elt.position = pos
        elt.color = [srgb_to_linear(c) for c in rgb] + [alpha]


def main():
    spec_path = sys.argv[sys.argv.index("--") + 1]
    with open(spec_path, encoding="utf-8") as f:
        spec = json.load(f)

    out_dir = spec["out_dir"]
    base = spec["file_base"]
    blend_path = os.path.join(out_dir, base + ".blend")
    skyc_path = os.path.join(out_dir, base + ".skyc")
    fx_name = base + "_fx.py"
    fx_path = os.path.join(out_dir, fx_name)
    report = {"ok": False, "warnings": [], "files": {}}

    from sbstudio.plugin.model.formation import create_formation, get_world_coordinates_of_markers_from_formation
    from sbstudio.plugin.utils import sampling

    fps = int(spec.get("fps", 24))
    # Plan only: the same Skybrush planning as a full export (takeoff, every
    # transition, return, landing) and the flight check, but no lights, no
    # files. The composer runs it in the background to show real times.
    plan_only = bool((spec.get("export") or {}).get("plan_only"))
    limits = spec["limits"]
    takeoff = spec["takeoff"]
    count = int(spec["drone_count"])
    scenes = spec["scenes"]
    if not scenes:
        fail("The show has no scenes.")
    for sc in scenes:
        if len(sc["points"]) != count:
            fail("Shape '%s' has %d points but the show has %d drones." % (sc["name"], len(sc["points"]), count))

    # ---- 1. clean scene -------------------------------------------------
    progress(2, "Preparing a new Blender scene")
    bpy.ops.wm.read_homefile(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = fps
    scene.frame_start = 1
    scene.frame_set(1)
    scene.unit_settings.system = "METRIC"
    run(bpy.ops.skybrush.prepare, "prepare scene")
    keep_effect_modules_loaded()
    quick_light_outputs()
    drop_viewport_tasks()

    # Who plans the movement: Skybrush Studio Server ("server") or Skybrush's
    # planner built into the add-on ("local"). Either way it is Skybrush inside
    # Blender; the add-on itself falls back to local planning when the server
    # refuses or cannot be reached, so listen to its log to report what happened.
    import logging
    from sbstudio.plugin.model.global_settings import get_preferences
    prefs = get_preferences()
    want_server = spec.get("planner", "server") == "server"
    prefs.plan_transitions_locally = not want_server
    notes = []

    class _Listen(logging.Handler):
        def emit(self, record):
            text = record.getMessage()
            if any(k in text.lower() for k in ("local", "bypass", "unavailable", "limit")) and text not in notes:
                notes.append(text[:300])

    sb_log = logging.getLogger("sbstudio")
    sb_log.setLevel(logging.INFO)
    sb_log.addHandler(_Listen())

    # "raghava": the composer's own transition planner (raghava/raghava.cpp) pairs the drones with
    # the places of every formation. Skybrush flies the straight lines as always; its takeoff,
    # return and landing keep their own matcher.
    rag = None
    if spec.get("planner") == "raghava":
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import raghava_bridge
        rag = raghava_bridge.Raghava(spec["raghava_exe"], planning_limits(limits), floor=limits.get("min_nav_altitude", 2.5), ceiling=limits["max_altitude"])
        raghava_bridge.install(rag)

    def planner_state():
        fell_back = want_server and (bool(notes) or prefs.plan_transitions_locally)
        if rag is not None:
            return {"requested": "raghava", "used": "raghava", "online_access": False, "notes": []}
        return {
            "requested": "server" if want_server else "local",
            "used": "local (server fallback)" if fell_back else ("server" if want_server else "local"),
            "online_access": bool(getattr(bpy.app, "online_access", True)),
            "notes": notes[:6],
        }

    sb = scene.skybrush
    # Skybrush sizes the flight into a formation with this number. It gets the acceleration limit divided
    # by 1.2, because the curve it then draws peaks up to a fifth above what the length was sized for
    # (see raghava/plan.py, ACCEL_MARGIN). Takeoff, return and landing do not use it.
    sb.settings.max_acceleration = planning_acceleration(limits["max_acceleration"])
    safety = sb.safety_check
    safety.proximity_warning_threshold = limits["min_distance"]
    safety.velocity_xy_warning_threshold = limits["max_velocity_xy"]
    safety.velocity_z_warning_threshold = limits["max_velocity_z"]
    safety.altitude_warning_threshold = limits["max_altitude"]
    if not plan_only:
        bpy.ops.wm.save_as_mainfile(filepath=blend_path)

    # ---- 2. takeoff grid + takeoff --------------------------------------
    progress(6, "Creating takeoff grid for %d drones" % count)
    columns = int(takeoff.get("columns") or math.ceil(math.sqrt(count)))
    rows = int(takeoff.get("rows") or math.ceil(count / columns))
    run(
        bpy.ops.skybrush.create_takeoff_grid, "create takeoff grid",
        rows=rows, columns=columns, drones=count, spacing=takeoff["grid_spacing"],
    )
    storyboard = sb.storyboard
    drones = list(bpy.data.collections["Drones"].objects)
    if len(drones) != count:
        fail("Takeoff grid created %d drones instead of %d." % (len(drones), count))
    grid_points = [list(d.matrix_world.translation) for d in drones]

    progress(10, "Planning takeoff")
    launch = takeoff.get("mode", "layers")
    launch_info = {"mode": launch}
    if launch == "layers":
      run(
        bpy.ops.skybrush.takeoff, "takeoff",
        start_frame=storyboard.entries[0].frame_end + int(takeoff.get("delay", 0) * fps),
        # Skybrush takes an *average* climb rate; the smooth profile peaks at
        # about 1.9x that, so stay under the vertical speed limit.
        altitude=takeoff["altitude"],
        velocity=takeoff.get("velocity") or round(limits["max_velocity_z"] / 1.9, 2),
        use_custom_spacing=True, spacing=takeoff.get("spacing") or limits["min_distance"],
        altitude_shift=takeoff.get("layer_height", 5.0),
      )
    fixed_entries = len(storyboard.entries)

    def plan_direct_launch(entry):
        """Straight from the floor: no lift into hover layers. Skybrush flies
        every drone on a straight line from the pad into the first formation,
        all at the same time. That keeps the safety distance only when the
        drones already stand far enough apart on the pad, so a dense pad is
        refused here (measured: from a 1 m pad drones pass within 0.2-1.3 m)."""
        safe = float(takeoff.get("spacing") or limits["min_distance"] * 1.45)
        pitch = float(takeoff["grid_spacing"])
        if pitch < safe - 1e-6:
            fail("Straight-from-the-floor launch needs the drones at least %.1f m apart on the pad (it is %.1f m). "
                 "Widen the pad or use the Skybrush lift." % (safe, pitch))
        launch_info.update(pad_spacing=pitch)

    scene_entries = []
    animated_scenes = []
    number = 0
    for i, sc in enumerate(scenes):
        progress(12 + int(18 * i / len(scenes)), "Adding formation %d/%d: %s" % (i + 1, len(scenes), sc["name"]))
        if sc.get("intro"):      # formations of the takeoff style keep their own name
            name = sc["name"]
        else:
            number += 1
            name = "%02d %s" % (number, sc["name"])
        extra = int(round(float(sc.get("extra_transition", 0)) * fps))
        helpers = 0
        if rag is not None and len(storyboard.entries):
            # Raghava plans the flight into this formation before it goes on the storyboard.
            before = storyboard.entries[-1]
            if before.formation is not None:
                src = get_world_coordinates_of_markers_from_formation(before.formation, frame=before.frame_end)
            else:
                src = [d.matrix_world.translation for d in drones]
            src = [tuple(float(c) for c in p) for p in src]
            tgt = [tuple(float(c) for c in p) for p in sc["points"]]
            timed = sc.get("travel") is not None and i > 0          # a flight with a fixed length is flown as it is
            res = rag.run(src, tgt, never_open=timed)
            flown_from, flown_to = src, [tgt[g] for g in res["goal"]]
            if res["open"]["used"]:
                # The formations are too tight to fly straight from one into the other: the start
                # opens up, the fleet flies, the goal gathers. Two formations nobody sees as such,
                # one frame each; the pairing of all three flights is Raghava's.
                wide_src = rag.opened(src, res["open"]["start"], res)
                wide_tgt = rag.opened(tgt, res["open"]["goal"], res)
                rag.force(src, wide_src)
                rag.force(wide_src, [wide_tgt[g] for g in res["goal"]])
                rag.force(wide_tgt, tgt)
                for label, pts in (("opens", wide_src), ("gathers", wide_tgt)):
                    helper = create_formation("%s (%s)" % (name, label), pts)
                    sb.formations.selected = helper
                    run(bpy.ops.skybrush.append_formation_to_storyboard, "append '%s' (%s) to storyboard" % (sc["name"], label))
                    if label == "gathers" and extra:
                        storyboard.entries[-1].frame_start += extra
                    storyboard.entries[-1].duration = 1
                    helpers += 1
                flown_from, flown_to = wide_src, [wide_tgt[g] for g in res["goal"]]
            else:
                # the pairing that was just measured is the one that is flown: it is not worked out a second time
                rag.force(src, flown_to)
            noted = rag.note(name, res, source=src, flown=raghava_bridge.closest_together(flown_from, flown_to))
            if timed:
                # the time of this flight is not Raghava's: it is given (taken from a Blender file)
                noted["timed"] = True
                noted["given_seconds"] = round(float(sc["travel"]), 2)
        formation = create_formation(name, [tuple(p) for p in sc["points"]])
        if rag is not None:
            rag.remember(sc["anim"]["frames"][-1] if sc.get("anim") else sc["points"])
            if sc.get("anim"):
                rag.remember(sc["points"])
        sb.formations.selected = formation
        run(bpy.ops.skybrush.append_formation_to_storyboard, "append '%s' to storyboard" % sc["name"])
        entry = storyboard.entries[-1]
        if i == 0 and launch != "layers":
            plan_direct_launch(entry)
        if helpers:
            extra = 0               # the extra travel time has gone to the flight itself
        if sc.get("travel") is not None and i > 0 and len(storyboard.entries) > 1:
            # a flight of a fixed length (a show imported from Blender keeps its timing);
            # Skybrush still plans the flight itself, inside this time
            entry.frame_start = storyboard.entries[-2].frame_end + max(1, int(round(float(sc["travel"]) * fps))) + extra
        elif extra:
            entry.frame_start += extra
        entry.duration = max(1, int(round(float(sc["hold"]) * fps)))
        scene_entries.append(entry.name)
        if sc.get("anim"):
            # Animated shape: its markers get keyframes for the whole hold, as
            # an artist would set them in Blender, and the drones follow them.
            # The flights into and out of the shape stay Skybrush's.
            markers = list(formation.objects)
            lookup = {tuple(round(float(c), 2) for c in p): j for j, p in enumerate(sc["points"])}
            order = [lookup.get(tuple(round(float(c), 2) for c in m.location)) for m in markers]
            if None in order or len(set(order)) != len(markers):
                order = list(range(len(markers)))
            step = sc["anim"]["dt"] * fps
            keyed = 0
            for k, pose in enumerate(sc["anim"]["frames"]):
                frame = entry.frame_start + int(round(k * step))
                if frame > entry.frame_end:
                    break
                for marker, j in zip(markers, order):
                    marker.location = pose[j]
                    marker.keyframe_insert("location", frame=frame)
                keyed += 1
            animated_scenes.append({"name": sc["name"], "keyframes": keyed})

    progress(32, "Calculating transitions (collision-free matching)")
    run(bpy.ops.skybrush.recalculate_transitions, "recalculate transitions", scope="ALL")

    # ---- 4. return to home + landing ------------------------------------
    progress(40, "Planning return to home")
    rth = spec.get("landing", {})
    opened_return = False
    if rag is not None and rth.get("open"):
        # The hover layers above the pad are the takeoff's own, as dense as the pad allows. Raghava
        # says whether the fleet can fly straight into them; if not, the last shape opens up, the
        # fleet flies, and it gathers above the pad (the same three flights as into a tight shape).
        before = storyboard.entries[-1]
        src = [tuple(float(c) for c in p) for p in get_world_coordinates_of_markers_from_formation(before.formation, frame=before.frame_end)]
        pad_places = launch_pad(len(drones), int(takeoff["rows"]), int(takeoff["columns"]), f32(takeoff["grid_spacing"]))
        home, _groups = hover_layers(pad_places, f32(rth.get("altitude", 10.0)), f32(rth.get("layer_height", 5.0)), f32(rth.get("spacing") or limits["min_distance"]))
        home = [tuple(float(c) for c in p) for p in home.tolist()]
        res = rag.run(src, home, never_open=False)
        if res["open"]["used"]:
            pace = {"xy": f32(limits["max_velocity_xy"]), "up": f32(limits["max_velocity_z"]), "down": f32(limits["max_velocity_z"]),
                    "accel": f32(planning_acceleration(limits["max_acceleration"]))}
            calm = f32(rth.get("velocity") or round(limits["max_velocity_z"] / 1.7, 2))
            goal = [int(g) for g in res["goal"]]
            wide_src = rag.opened(src, res["open"]["start"], res)
            wide_home = rag.opened(home, res["open"]["goal"], res)
            flown_to = [wide_home[g] for g in goal]
            rag.force(src, wide_src)
            rag.force(wide_src, flown_to)
            rag.force(wide_home, home)
            for label, pts in (("opens", wide_src), ("gathers", wide_home), (None, home)):
                helper = create_formation("Return to home (%s)" % label if label else "Return to home", pts)
                sb.formations.selected = helper
                run(bpy.ops.skybrush.append_formation_to_storyboard, "append return to home (%s) to storyboard" % (label or "layers"))
                entry, left = storyboard.entries[-1], storyboard.entries[-2].frame_end
                if label == "gathers":         # the long flight home keeps the pace of the classic return where that is the slower one
                    entry.frame_start = max(entry.frame_start, left + calm_frames(np.asarray(flown_to, dtype=np.float32) - np.asarray(wide_src, dtype=np.float32), calm, pace, fps))
                if label is None:              # the last, short flight straight into the layers
                    entry.frame_start = left + calm_frames(np.asarray(home, dtype=np.float32) - np.asarray(wide_home, dtype=np.float32), calm, pace, fps)
                    entry.purpose = "LANDING"
                entry.duration = 1
            run(bpy.ops.skybrush.recalculate_transitions, "recalculate transitions", scope="ALL")
            opened_return = True
    if not opened_return:
      run(
        bpy.ops.skybrush.rth, "return to home",
        start_frame=storyboard.frame_end,
        # The basic RTH sizes its duration from the 3D distance only, so a
        # mostly vertical return at 4 m/s would dive far too fast. Use an
        # average speed that keeps the peak descent under the vertical limit.
        velocity=rth.get("velocity") or round(limits["max_velocity_z"] / 1.7, 2),
        # planned descent rate of the classic return: fixed, never above the limit
        velocity_z=min(rth.get("velocity_z") or limits["max_velocity_z"], limits["max_velocity_z"]),
        altitude=rth.get("altitude", 10.0),
        use_custom_spacing=True, spacing=rth.get("spacing") or limits["min_distance"],
        altitude_shift=rth.get("layer_height", 5.0),
      )
    progress(46, "Planning landing")
    run(
        bpy.ops.skybrush.land, "landing",
        start_frame=storyboard.frame_end, velocity=rth.get("land_velocity", 1.0),
        altitude=0.0, use_custom_spacing=True, spacing=rth.get("spacing") or limits["min_distance"],
    )
    bpy.ops.skybrush.update_frame_range_from_storyboard()
    bpy.ops.skybrush.update_time_markers_from_storyboard()

    report["planner"] = planner_state()
    if want_server and report["planner"]["used"] != "server":
        report["warnings"].append("Skybrush Studio Server did not plan this show; Skybrush planned it inside Blender instead. "
                                  + (notes[0] if notes else ""))
    entries = {e.name: e for e in storyboard.entries}
    timeline = [
        {"name": e.name, "frame_start": e.frame_start, "frame_end": e.frame_end,
         "start": round((e.frame_start - 1) / fps, 2), "end": round((e.frame_end - 1) / fps, 2)}
        for e in storyboard.entries
    ]
    show_end = storyboard.frame_end

    if not plan_only:
        # ---- 5. light effects ------------------------------------------------
        progress(50, "Building light effects")
        fx = FxFile(spec["fx_library"], spec["fx_registry"])
        fx.music = spec.get("music_react")
        effects = sb.light_effects
        xf = int(round(float(spec.get("crossfade", 1.5)) * fps))

        black = effects.append_new_entry("All Black", 1, show_end + fps, context=bpy.context)
        set_ramp(black, [(0.0, [0, 0, 0], 1.0), (1.0, [0, 0, 0], 1.0)])
        black.output = "LAST_COLOR"

        holds = [(entries[n].frame_start, entries[n].frame_end) for n in scene_entries]
        progress(52, "Building light effects")
        table = bake_blender_colours(scenes, holds, drones, fps, show_end, sampling, report)
        if table is not None:
            lights_name = base + "_lights.npy"
            np.save(os.path.join(out_dir, lights_name), table)
            baked_fx = os.path.join(out_dir, base + "_blender_colors.py")
            with open(baked_fx, "w", encoding="utf-8") as f:
                f.write(BAKED_FX.lstrip() % {"name": lights_name, "path": os.path.join(out_dir, lights_name)})
            report["files"]["lights"] = lights_name
            report["files"]["lights_fx"] = os.path.basename(baked_fx)
        report["animated"] = animated_scenes
        # which look plays when: planned by the code the Raghava engine uses too (raghava/lights.py)
        planned = plan_effects(spec, scenes, holds, grid_points, show_end, fps, fx,
                               entries["Takeoff"].frame_start if "Takeoff" in entries else None)

        fx.write(fx_path)
        FX_MODULES.clear()          # the file is complete only now: whatever was loaded before is forgotten
        FX_QUICK.clear()
        if table is not None:
            # under every look of the composer: the colours the show had in Blender
            e = effects.append_new_entry("Colors from Blender", 1, show_end + 1, context=bpy.context)
            e.type = "FUNCTION"
            e.color_function.path = baked_fx
            e.color_function.name = "blender_colors"
            e.blend_mode = "NORMAL"
        for item in planned:
            e = effects.append_new_entry(item["name"], item["start"], item["duration"], context=bpy.context)
            e.fade_in_duration = item["fade_in"]
            e.fade_out_duration = item["fade_out"]
            set_ramp(e, item["stops"])
            e.blend_mode = item["blend"]
            if item["fn"]:
                e.output_function.path = fx_path
                e.output_function.name = item["fn"]
                e.output = "CUSTOM"
            else:
                e.output = "LAST_COLOR"
        report["light_effects"] = len(effects.entries)

        clips = spec.get("audio") or []
        if clips:
            # The soundtrack: every clip of the composer's audio timeline becomes a
            # sound strip in Blender's sequencer, on the channel of its track, with
            # the same start, trim, volume and fades.
            try:
                editor = scene.sequence_editor_create()
                strips = editor.strips if hasattr(editor, "strips") else editor.sequences   # renamed in Blender 5
                added = 0
                for clip in clips:
                    trim_in = int(round(clip["in"] * fps))
                    strip = strips.new_sound(clip["name"], clip["path"], clip["channel"], 1 + int(round(clip["start"] * fps)) - trim_in)
                    total = strip.frame_duration
                    strip.frame_offset_start = min(trim_in, max(0, total - 1))
                    if clip.get("out"):
                        strip.frame_offset_end = max(0, total - int(round(clip["out"] * fps)))
                    first, last = strip.frame_final_start, strip.frame_final_end
                    volume = clip["volume"]
                    strip.volume = volume
                    fade_in, fade_out = int(round(clip["fade_in"] * fps)), int(round(clip["fade_out"] * fps))
                    if fade_in > 0 or fade_out > 0:
                        if fade_in > 0:
                            strip.volume = 0.0
                            strip.keyframe_insert("volume", frame=first)
                        strip.volume = volume
                        strip.keyframe_insert("volume", frame=min(last, first + fade_in))
                        if fade_out > 0:
                            strip.keyframe_insert("volume", frame=max(first + fade_in, last - fade_out))
                            strip.volume = 0.0
                            strip.keyframe_insert("volume", frame=last)
                            strip.volume = volume
                    added += 1
                scene.sync_mode = "AUDIO_SYNC"
                report["audio_clips"] = added
            except Exception as ex:  # noqa: BLE001 - the show is fine without the track
                report["warnings"].append("The soundtrack could not be added to the Blender file (%s)." % ex)

        # ---- 6. save ---------------------------------------------------------
        progress(58, "Saving Blender file")
        scene.frame_set(1)
        bpy.ops.wm.save_as_mainfile(filepath=blend_path)
        report["files"]["blend"] = os.path.basename(blend_path)
        report["files"]["fx"] = fx_name

    # ---- 7. flight check + preview --------------------------------------
    progress(60, "Checking the flight (distance, speed, altitude)")
    sample_fps = int(spec.get("check_fps", 2 if plan_only else 4))
    step = max(1, fps // sample_fps)
    frames = list(range(1, show_end + 1, step))
    pos = np.zeros((len(frames), count, 3), dtype=np.float32)
    col = np.zeros((len(frames), count, 3), dtype=np.uint8)
    # One walk through the show serves everything that needs the drones' places and colours:
    # the flight check, the preview of the composer, and the .skyc file. Skybrush's exporter
    # would otherwise walk the show twice more by itself (once for the paths, once for the lights).
    export = spec.get("export", {})
    whole = not plan_only and not export.get("skip_skyc") and not os.environ.get("FLYBIT_NO_FASTFX")
    # with a .skyc to follow: every frame its lights are sampled on (Skybrush's own rule for the step), else the check's own
    light_step = max(1, int(fps // max(1, int(export.get("light_fps", 25)))))
    walked = sorted(set(range(1, show_end + 1, light_step)) | {show_end} | set(frames)) if whole else frames
    wanted = set(frames) | {show_end}

    def told(done):
        progress(60 + int(20 * done), "Checking the flight: %d%%" % int(100 * done))

    def sample_show():
        if whole:
            got = walk_in_parts(drones, walked, wanted, blend_path, tell=told)
        else:
            got = walk_show(drones, walked, wanted, lights=not plan_only, tell=told) + (1,)
        seen_pos.update(got[0])
        seen_col.update(got[1])
        report["walkers"] = got[2]
        for fi, frame in enumerate(frames):
            pos[fi] = seen_pos[frame]
            if not plan_only:
                col[fi] = seen_col[frame]

    seen_pos, seen_col = {}, {}
    if os.environ.get("FLYBIT_PROFILE"):
        import cProfile
        import pstats
        prof = cProfile.Profile()
        prof.runcall(sample_show)
        with open(os.path.join(out_dir, base + "_profile_check.txt"), "w", encoding="utf-8") as f:
            pstats.Stats(prof, stream=f).sort_stats("tottime").print_stats(22)
    else:
        sample_show()

    if os.environ.get("FLYBIT_ENGINE") == "shadow":
        # development: the Raghava engine works out the same show from the motion data alone,
        # and its positions are held against the ones Blender has just produced
        began = time.time()
        sys.path.insert(0, os.path.dirname(spec.get("raghava_exe") or os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "raghava", "x")))
        import engine as raghava_engine
        motion_path = os.path.join(out_dir, base + "_motion.npz")
        scene.frame_set(1)
        info = dump_motion(motion_path, drones, fps, storyboard.frame_start, show_end)
        # the storyboard as Skybrush made it: what the composer's own planner (raghava/plan.py) has to arrive at
        board = []
        for e in storyboard.entries:
            marks = get_world_coordinates_of_markers_from_formation(e.formation, frame=e.frame_start) if e.formation else []
            board.append({
                "name": e.name, "frame_start": int(e.frame_start), "duration": int(e.duration), "frame_end": int(e.frame_end), "purpose": e.purpose,
                "transition_type": e.transition_type, "profile": e.transition_velocity_profile, "staggered": bool(e.is_staggered),
                "pre_delay": float(e.pre_delay_per_drone_in_frames), "post_delay": float(e.post_delay_per_drone_in_frames),
                "overrides_on": bool(e.schedule_overrides_enabled),
                "overrides": [[int(o.index), int(o.pre_delay), int(o.post_delay), bool(o.enabled)] for o in e.schedule_overrides],
                "mapping": e.get_mapping(), "markers": [[round(float(c), 4) for c in m] for m in marks],
            })
        with open(os.path.join(out_dir, base + "_storyboard.json"), "w", encoding="utf-8") as f:
            json.dump({"fps": fps, "scene_start": int(scene.frame_start), "entries": board, "drones": [d.name for d in drones],
                       "grid": [[round(float(c), 4) for c in g] for g in grid_points]}, f)
        ours = raghava_engine.Motion.load(motion_path).positions(frames)
        gap = np.sqrt(((ours - pos.astype(np.float64)) ** 2).sum(axis=2))
        worst = np.unravel_index(int(gap.argmax()), gap.shape)
        report["engine"] = dict(info, motion_error=round(float(gap.max()), 6), motion_error_frame=int(frames[worst[0]]), motion_error_drone=int(worst[1]),
                                motion_mean_error=round(float(gap.mean()), 7), frames_compared=len(frames), seconds=round(time.time() - began, 1))

    # the flight check itself is shared with the Raghava engine (raghava/checks.py)
    flight_check(report, spec, pos, frames, fps, step, show_end, sample_fps, limits, list(storyboard.entries), scenes, scene_entries,
                 launch_info, rag.plans if rag is not None else None)
    report["timeline"] = timeline
    if plan_only:
        report["ok"] = True
        report["seconds"] = round(time.time() - T0, 1)
        report["timing"] = stage_times()
        return report, out_dir, base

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
    report["timeline"] = timeline

    # ---- 8. export .skyc -------------------------------------------------
    progress(82, "Exporting .skyc show file")
    if export.get("skip_skyc"):
        report["ok"] = True
        report["seconds"] = round(time.time() - T0, 1)
        report["timing"] = stage_times()
        return report, out_dir, base
    def serve_exporter():
        """Skybrush's exporter asks for the places and colours of the drones frame by frame.
        They were all read in the walk above, so it gets them from there, in the very form
        its own readers produce; a frame that is not there is read from Blender as before."""
        from sbstudio.model.light_program import LightProgram
        from sbstudio.model.trajectory import Trajectory
        from sbstudio.model.color import Color4D
        from sbstudio.model.point import Point4D
        import sbstudio.plugin.operators.utils as export_utils
        row = {d.name: i for i, d in enumerate(drones)}
        own_positions, own_colours = export_utils.sample_positions_of_objects, export_utils.sample_colors_of_objects

        def positions(objects, frames_, *, simplify=False, trajectory_eps=0.05, context=None):
            if any(o.name not in row for o in objects):
                return own_positions(objects, frames_, simplify=simplify, trajectory_eps=trajectory_eps, context=context)
            order = [row[o.name] for o in objects]
            paths = {o.name: Trajectory() for o in objects}
            names = list(paths)
            for frame in frames_:
                at = frame / fps
                there = seen_pos.get(frame)
                if there is None:
                    scene.frame_set(frame)
                    there = [sampling.get_position_of_object(o) for o in objects]
                else:
                    there = there[order].tolist()
                for name, q in zip(names, there):
                    paths[name].append(Point4D(at, float(q[0]), float(q[1]), float(q[2])))
            return {k: v.simplify_in_place(eps=trajectory_eps) for k, v in paths.items()} if simplify else paths

        def colours(objects, frames_, *, simplify=False, light_eps=4, redraw=False, context=None):
            if redraw or any(o.name not in row for o in objects):      # video on the drones needs Blender to redraw: its own reader does that
                return own_colours(objects, frames_, simplify=simplify, light_eps=light_eps, redraw=redraw, context=context)
            order = [row[o.name] for o in objects]
            lights = {o.name: LightProgram() for o in objects}
            names = list(lights)
            asked = list(frames_)
            table = []
            for frame in asked:
                there = seen_col.get(frame)
                if there is None:
                    scene.frame_set(frame)
                    there = colours_now(drones)
                table.append(there[order])
            table = np.asarray(table, dtype=np.uint8).reshape(len(asked), len(order), 3)
            # A drone that keeps one colour for a while has the same sample over and over. Of such a
            # run only the first and the last are handed on: the samples between them lie exactly on
            # the line the simplification draws through the run, so it would drop them itself -
            # after looking at every one of them, which is what takes the time with a large fleet.
            keep = np.ones(table.shape[:2], dtype=bool)
            if simplify and len(asked) > 2 and not os.environ.get("FLYBIT_NO_FASTFX"):
                same = (table[1:] == table[:-1]).all(axis=2)
                keep[1:-1] = ~(same[:-1] & same[1:])
            times = [frame / fps for frame in asked]
            for j, name in enumerate(names):
                program = lights[name]
                column = table[:, j].tolist()
                for k in np.flatnonzero(keep[:, j]).tolist():
                    q = column[k]
                    program.append(Color4D(times[k], q[0], q[1], q[2]))
            return {k: v.simplify(eps=light_eps) for k, v in lights.items()} if simplify else lights

        export_utils.sample_positions_of_objects = positions
        export_utils.sample_colors_of_objects = colours

    if whole:
        try:
            serve_exporter()
        except Exception as ex:  # noqa: BLE001 - a different add-on version: the exporter reads the show by itself, slower
            report["warnings"].append("The quick .skyc export was not available (%s); the file was written the slow way." % ex)

    def raghava_show_file(path):
        """Writes the .skyc with the composer's own writer (raghava/skyc.py), from the walk through
        the show above, and reads it back to measure it against that walk. Skybrush's exporter is not
        involved; what it would have read from the scene (the limits, the cues, the parts of the show)
        is read here as plain numbers."""
        sys.path.insert(0, os.path.dirname(spec.get("raghava_exe") or os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "raghava", "x")))
        import skyc as raghava_skyc
        first, last = int(storyboard.frame_start), int(storyboard.frame_end)

        def every(rate):
            # the frames a rate stands for: from the first frame in whole steps, and always the last one
            stride = max(1, int(fps // max(1, int(rate))))
            out = list(range(first, last + 1, stride))
            return out if out[-1] == last else out + [last]

        def at(frame, store, read):
            if frame not in store:               # not read in the walk: read now
                scene.frame_set(frame)
                store[frame] = read()
            return store[frame]

        path_frames, light_frames = every(export.get("trajectory_fps", 4)), every(export.get("light_fps", 25))
        positions = np.array([at(f, seen_pos, lambda: np.array([sampling.get_position_of_object(d) for d in drones], dtype=np.float32)) for f in path_frames], dtype=np.float32)
        colours = np.array([at(f, seen_col, lambda: colours_now(drones)) for f in light_frames], dtype=np.uint8)
        shift = -first / fps
        check_ = sb.safety_check
        validation = {
            "maxAltitude": round(check_.altitude_warning_threshold, 3), "maxVelocityXY": round(check_.velocity_xy_warning_threshold, 3),
            "maxVelocityZ": round(check_.velocity_z_warning_threshold, 3), "maxAccelerationXY": round(check_.acceleration_warning_threshold, 3),
            "maxAccelerationZ": round(check_.acceleration_warning_threshold, 3), "minDistance": round(check_.proximity_warning_threshold, 3),
            "minNavAltitude": 2.5, "maxYawRate": round(check_.yaw_rate_warning_threshold, 3),
        }
        up = getattr(check_, "velocity_z_warning_threshold_up_or_none", None)
        if up is not None:
            validation["maxVelocityZUp"] = round(up, 3)
        # The markers Skybrush Studio set from its storyboard: it keeps their names as a JSON list. The
        # list is read as a list; looking for a name inside the JSON text (as the add-on's exporter does)
        # loses every name with letters outside ASCII, which JSON writes as escapes.
        chosen = None
        try:
            chosen = set(json.loads(getattr(sb.settings, "time_markers", "") or "null") or []) or None
        except (TypeError, ValueError):
            pass
        cues = {m.name: m.frame / fps + shift for m in scene.timeline_markers if chosen is None or m.name in chosen}
        # the parts of the show: takeoff, show, landing, when the storyboard has them in that order
        groups = []
        for e in storyboard.entries:
            if groups and groups[-1][0] == e.purpose:
                groups[-1][1].append(e)
            else:
                groups.append((e.purpose, [e]))
        purposes = [g[0] for g in groups]
        segments = {}
        if "UNSPECIFIED" not in purposes and purposes == [q for q in ("TAKEOFF", "SHOW", "LANDING") if q in purposes]:
            for purpose, entries_ in groups:
                segments[purpose.lower()] = (entries_[0].frame_start / fps + shift, entries_[-1].frame_end / fps + shift)
        given = dict(names=[d.name for d in drones], path_times=[f / fps for f in path_frames], positions=positions,
                     light_times=[f / fps for f in light_frames], colours=colours, shift=shift)
        summary = raghava_skyc.write(path, title=os.path.basename(path).split(".")[0], validation=validation, cues=list(cues.items()),
                                     segments=segments, show_type=(getattr(sb.settings, "show_type", "OUTDOOR") or "OUTDOOR").lower(), **given)
        summary["check"] = raghava_skyc.check(path, **given)
        return summary

    def same_show_files(one, other):
        """Compares two .skyc archives file by file inside. Returns (number of files, names that differ)."""
        import zipfile
        a, b = zipfile.ZipFile(one), zipfile.ZipFile(other)
        names_a, names_b = sorted(a.namelist()), sorted(b.namelist())
        differ = sorted(set(names_a) ^ set(names_b)) + [n for n in names_a if n in set(names_b) and a.read(n) != b.read(n)]
        return len(names_a), differ

    def write_skyc():
        return bpy.ops.export_scene.skybrush(
            filepath=skyc_path,
            output_fps=int(export.get("trajectory_fps", 4)),
            light_output_fps=int(export.get("light_fps", 25)),
        )

    # Who writes the show file: "raghava" (the composer's own writer, the default) or "skybrush"
    # (the exporter of the add-on). FLYBIT_SKYC=compare writes both and compares them file by file.
    writer = os.environ.get("FLYBIT_SKYC") or export.get("skyc_writer") or "raghava"
    result, wrote = set(), None
    if writer in ("raghava", "compare") and whole:
        began = time.time()
        target = skyc_path if writer == "raghava" else os.path.join(out_dir, base + ".raghava.skyc")
        try:
            summary = raghava_show_file(target)
            summary["seconds"] = round(time.time() - began, 1)
            report["skyc"] = dict(summary, writer="raghava")
            if not summary["check"]["ok"]:
                raise RuntimeError("the file does not read back as the show that was sampled (%s)" % (
                    "; ".join(summary["check"]["problems"]) or "path %.3f m, lights %.1f" % (summary["check"]["path_error"], summary["check"]["light_error"])))
            wrote = "raghava"
        except Exception as ex:  # noqa: BLE001 - the add-on's exporter writes the file instead
            traceback.print_exc()
            if writer == "raghava":
                report["warnings"].append("The Raghava .skyc writer could not be used (%s); Skybrush Studio's exporter wrote the file." % ex)
                if os.path.isfile(skyc_path):
                    os.remove(skyc_path)
            report.setdefault("skyc", {})["error"] = str(ex)
    if wrote != "raghava" or writer == "compare":
        if os.environ.get("FLYBIT_PROFILE"):          # where the time of the .skyc export goes (development aid)
            import cProfile
            import pstats
            prof = cProfile.Profile()
            result = prof.runcall(write_skyc)
            with open(os.path.join(out_dir, base + "_profile.txt"), "w", encoding="utf-8") as f:
                pstats.Stats(prof, stream=f).sort_stats("cumulative").print_stats(45)
        else:
            result = write_skyc()
        if wrote != "raghava":
            report.setdefault("skyc", {})["writer"] = "skybrush"
    if writer == "compare" and wrote == "raghava" and os.path.isfile(skyc_path):
        count_, differ = same_show_files(skyc_path, os.path.join(out_dir, base + ".raghava.skyc"))
        report["skyc"].update(files=count_, differ=differ[:12], differing=len(differ), writer="skybrush, compared with raghava")
    if os.path.isfile(skyc_path) and (wrote == "raghava" or "FINISHED" in result):
        report["files"]["skyc"] = os.path.basename(skyc_path)
    else:
        report["warnings"].append("The .skyc file could not be written; open the .blend and export from Skybrush Studio.")

    report["ok"] = True
    report["seconds"] = round(time.time() - T0, 1)
    report["timing"] = stage_times()
    return report, out_dir, base


if __name__ == "__main__" and "--walk" in sys.argv:
    try:
        walk_helper(sys.argv[sys.argv.index("--walk") + 1])
    except Exception:  # noqa: BLE001 - the main build reads these frames itself then
        traceback.print_exc()
elif __name__ == "__main__":
    out = {"ok": False}
    report_path = None
    try:
        with open(sys.argv[sys.argv.index("--") + 1], encoding="utf-8") as f:
            _spec = json.load(f)
        report_path = os.path.join(_spec["out_dir"], _spec["file_base"] + "_report.json")
        out, _dir, _base = main()
    except Exception as ex:  # noqa: BLE001 - reported back to the composer
        traceback.print_exc()
        out = {"ok": False, "error": str(ex)}
    if report_path:
        with open(report_path, "w", encoding="utf-8") as f:
            json.dump(out, f, indent=1)
    progress(100, "Done" if out.get("ok") else "Failed: %s" % out.get("error"))
