"""Read a Skybrush .blend into the composer: its formations and the show itself.

Run by the composer server:
    blender -b <show.blend> --python extract_shapes.py -- <library_dir> [source label] [shows_dir]

The .blend is only read, never saved.

- Every SHOW formation of the storyboard becomes a library shape:
  <library_dir>/<drone count>/<slug>.json (with its motion when it moves).
- The show's house profile (fps, safety limits, takeoff grid) goes to
  <library_dir>/_profile_<slug>.json.
- With a shows_dir the whole show is recorded as well, so the composer can put
  it on its timeline as it is in Blender: the order of the scenes, how long each
  one holds, how long each flight between them takes, and the colour of every
  drone on every frame, exactly as Skybrush's light effects give it.
  <shows_dir>/<slug>/show.json plus one picture per part of the show; in a
  picture a row is a frame and a column is a place in the formation.
"""

import json
import os
import re
import struct
import subprocess
import sys
import tempfile
import zlib

import bpy
import numpy as np

ANIMATION_STEP = 0.25   # seconds between stored poses of an animated formation
FIXED_NAMES = ("Takeoff grid", "Takeoff", "Return to home", "Landing")

from sbstudio.plugin.model.formation import (
    get_world_coordinates_of_markers_from_formation,
)


def progress(pct, message):
    print("PROGRESS %d %s" % (pct, message), flush=True)


def slugify(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "shape"


def write_png(path, rgb):
    """An 8-bit RGB picture, rows top to bottom. Every row is stored as its
    difference from the row above (PNG filter "Up"): a frame of a show differs
    little from the frame before it, so the files stay small."""
    rgb = np.ascontiguousarray(rgb, dtype=np.uint8)
    h, w, _ = rgb.shape
    diff = rgb.astype(np.int16)
    diff[1:] -= rgb[:-1].astype(np.int16)
    rows = np.empty((h, 1 + w * 3), dtype=np.uint8)
    rows[:, 0] = 2
    rows[:, 1:] = (diff % 256).astype(np.uint8).reshape(h, w * 3)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
                + chunk(b"IDAT", zlib.compress(rows.tobytes(), 6)) + chunk(b"IEND", b""))


def places_of(drone_pos, marker_pos):
    """Which place of the formation every drone stands on: its nearest marker.
    Returns None when the drones are not on the markers one to one."""
    d = np.asarray(drone_pos, dtype=np.float32)
    m = np.asarray(marker_pos, dtype=np.float32)
    if len(d) != len(m):
        return None
    place = np.empty(len(d), dtype=np.int64)
    worst = 0.0
    for lo in range(0, len(d), 256):
        dist = ((d[lo:lo + 256, None, :] - m[None, :, :]) ** 2).sum(axis=2)
        place[lo:lo + 256] = dist.argmin(axis=1)
        worst = max(worst, float(dist.min(axis=1).max()))
    if len(set(place.tolist())) != len(place) or worst > 1.0:
        return None
    return place


def main():
    args = sys.argv[sys.argv.index("--") + 1:]
    library_dir = args[0]
    source = args[1] if len(args) > 1 else os.path.basename(bpy.data.filepath)
    shows_dir = args[2] if len(args) > 2 else None

    scene = bpy.context.scene
    sb = scene.skybrush
    fps = scene.render.fps
    written = []
    animated = []
    takeoff = {}
    show_scenes = []        # what goes on the composer's timeline
    used = set()

    from sbstudio.plugin.tasks.light_effects import suspended_light_effects

    entries = list(sb.storyboard.entries)
    progress(1, "Reading formations from the .blend")
    asleep = suspended_light_effects()
    asleep.__enter__()
    for entry in entries:
        formation = entry.formation
        if formation is None:
            continue
        pts = get_world_coordinates_of_markers_from_formation(
            formation, frame=entry.frame_start
        )
        pts = [[round(float(c), 3) for c in p] for p in pts]
        if not pts:
            continue
        if entry.purpose != "SHOW":
            takeoff[entry.name] = {
                "purpose": entry.purpose,
                "points": pts,
                "frame_start": entry.frame_start,
            }
            continue
        if entry.name in FIXED_NAMES:
            takeoff[entry.name] = {"points": pts, "frame_start": entry.frame_start}
            continue

        count = len(pts)
        out_dir = os.path.join(library_dir, str(count))
        os.makedirs(out_dir, exist_ok=True)
        slug = slugify(entry.name)
        # two formations of one show with the same name, or a shape of another
        # show that happens to have this name: both keep their own file
        base, n = slug, 1
        while True:
            path = os.path.join(out_dir, slug + ".json")
            taken = (count, slug) in used
            if not taken and os.path.isfile(path):
                try:
                    with open(path, encoding="utf-8") as f:
                        taken = json.load(f).get("source") != source
                except Exception:  # noqa: BLE001 - an unreadable file is simply replaced
                    taken = False
            if not taken:
                break
            n += 1
            slug = "%s-%d" % (base, n)
        used.add((count, slug))
        shape = {
            "id": "%d/%s" % (count, slug),
            "name": entry.name.replace("_", " "),
            "drone_count": count,
            "source": source,
            "hold_seconds": round(entry.duration / fps, 3),
            "points": pts,
        }
        # An animated formation (keyframed markers, an animated parent, a
        # deforming mesh...) is sampled four times a second across its hold,
        # so the motion comes into the library with the shape.
        step = max(1, int(round(fps * ANIMATION_STEP)))
        frames, moved = [], 0.0
        for frame in range(entry.frame_start, entry.frame_end + 1, step):
            at = get_world_coordinates_of_markers_from_formation(formation, frame=frame)
            if len(at) != count:
                frames = []
                break
            at = [[round(float(c), 3) for c in p] for p in at]
            moved = max(moved, max(max(abs(q[k] - p0[k]) for k in range(3)) for q, p0 in zip(at, pts)))
            frames.append(at)
        if len(frames) > 1 and moved > 0.05:
            shape["animation"] = {"dt": step / fps, "duration": round((len(frames) - 1) * step / fps, 3), "frames": frames}
            animated.append(shape["id"])
        with open(os.path.join(out_dir, slug + ".json"), "w", encoding="utf-8") as f:
            json.dump(shape, f)
        written.append(shape["id"])
        show_scenes.append({"shape_id": shape["id"], "name": shape["name"], "points": pts,
                            "frame_start": int(entry.frame_start), "frame_end": int(entry.frame_end)})

    asleep.__exit__(None, None, None)
    sc = sb.safety_check
    grid = takeoff.get("Takeoff grid", {}).get("points", [])
    hover = takeoff.get("Takeoff", {}).get("points", [])
    xs = sorted({p[0] for p in grid})
    ys = sorted({p[1] for p in grid})
    profile = {
        "source": source,
        "fps": fps,
        "drone_count": len(grid),
        "grid_rows": len(ys),
        "grid_columns": len(xs),
        "grid_spacing": round(xs[1] - xs[0], 3) if len(xs) > 1 else 3.0,
        "takeoff_altitude": round(min((p[2] for p in hover), default=6.0), 2),
        "takeoff_layers": sorted({round(p[2], 2) for p in hover}),
        "max_velocity_xy": sc.velocity_xy_warning_threshold,
        "max_velocity_z": sc.velocity_z_warning_threshold,
        "max_acceleration": sb.settings.max_acceleration,
        "min_distance": sc.proximity_warning_threshold,
        "max_altitude": sc.altitude_warning_threshold,
        "min_nav_altitude": sc.min_navigation_altitude,
        "drone_radius": sb.settings.drone_radius,
        "light_effects": len(sb.light_effects.entries),
        "shapes": written,
        "animated_shapes": animated,
    }
    with open(
        os.path.join(library_dir, "_profile_%s.json" % slugify(source)),
        "w",
        encoding="utf-8",
    ) as f:
        json.dump(profile, f, indent=1)

    show = None
    if shows_dir:
        try:
            show = record_show(scene, sb, fps, source, shows_dir, show_scenes, profile)
        except Exception as ex:  # noqa: BLE001 - the shapes are in the library all the same
            import traceback
            traceback.print_exc()
            show = {"error": str(ex)}
    print("EXTRACT_RESULT " + json.dumps({"shapes": written, "animated": animated, "profile": profile, "show": show}))


def read_lights(drones, first, last, starts, report=None):
    """Colour of every drone on the frames first..last, and where the drones
    stand on the frames in `starts`. Returns (uint8 [frames, drones, 3], {frame: positions})."""
    from sbstudio.plugin.utils import sampling

    frames = list(range(first, last + 1))
    col = np.zeros((len(frames), len(drones), 3), dtype=np.uint8)
    standing = {}
    for fi, (frame, _t) in enumerate(sampling.each_frame_in(frames, context=bpy.context)):
        row = col[fi]
        for di, drone in enumerate(drones):
            c = sampling.get_final_color_of_drone(drone)
            row[di, 0] = max(0, min(255, int(round(c[0] * 255))))
            row[di, 1] = max(0, min(255, int(round(c[1] * 255))))
            row[di, 2] = max(0, min(255, int(round(c[2] * 255))))
        if frame in starts:
            standing[frame] = [[float(v) for v in sampling.get_position_of_object(d)] for d in drones]
        if report and fi % 50 == 0:
            report(fi / len(frames))
    return col, standing


def worker(job_path):
    """One of several Blenders that read the lights of a long show side by side."""
    with open(job_path, encoding="utf-8") as f:
        job = json.load(f)
    drones = list(bpy.data.collections["Drones"].objects)
    col, standing = read_lights(drones, job["first"], job["last"], set(job["starts"]))
    np.save(job["out"] + ".npy", col)
    with open(job["out"] + ".json", "w", encoding="utf-8") as f:
        json.dump({str(k): v for k, v in standing.items()}, f)
    print("WORKER_DONE", flush=True)


def missing_scripts(sb):
    """Light effects whose own Python file is not on this computer: Skybrush
    shows them without it, so their colours are not what the artist made."""
    paths, effects = [], 0
    for e in sb.light_effects.entries:
        uses = []
        if e.type == "FUNCTION":
            uses.append(e.color_function.path)
        if e.output in ("CUSTOM", "CUSTOM_V2"):
            uses.append(e.output_function.path)
        if e.type == "IMAGE" and e.output_y in ("CUSTOM", "CUSTOM_V2"):
            uses.append(e.output_function_y.path)
        gone = [u for u in uses if not (u and os.path.isfile(bpy.path.abspath(u)))]
        if gone:
            effects += 1
            for u in gone:
                if u and u not in paths:
                    paths.append(u)
    return {"effects": effects, "files": paths[:8]}


def record_show(scene, sb, fps, source, shows_dir, show_scenes, profile):
    """The show as it plays in Blender: timing of every scene and the colour of
    every drone on every frame."""
    drones_col = bpy.data.collections.get("Drones")
    drones = list(drones_col.objects) if drones_col else []
    count = len(drones)
    if not count:
        return {"error": "The file has no Skybrush drones."}
    # only formations that use the whole fleet can stand on the composer's timeline
    scenes = [s for s in show_scenes if len(s["points"]) == count]
    skipped = [s["name"] for s in show_scenes if len(s["points"]) != count]
    if not scenes:
        return {"error": "No formation of the storyboard uses all %d drones." % count}

    last_frame = max(int(sb.storyboard.frame_end), scenes[-1]["frame_end"])
    col = np.zeros((last_frame + 1, count, 3), dtype=np.uint8)       # col[frame]
    starts = {s["frame_start"]: i for i, s in enumerate(scenes)}
    standing = {}

    # A long show is read by several Blenders side by side, each a part of the frames.
    parts = 1 if last_frame < 2400 else max(1, min(4, (os.cpu_count() or 2) // 2))
    edges = [1 + (last_frame * k) // parts for k in range(parts)] + [last_frame + 1]
    helpers = []
    tmp = tempfile.mkdtemp(prefix="flybit-lights-")
    for k in range(1, parts):
        job = {"first": edges[k], "last": edges[k + 1] - 1, "starts": sorted(starts), "out": os.path.join(tmp, "part%d" % k)}
        job_path = os.path.join(tmp, "job%d.json" % k)
        with open(job_path, "w", encoding="utf-8") as f:
            json.dump(job, f)
        proc = subprocess.Popen([bpy.app.binary_path, "-b", bpy.data.filepath, "--python", os.path.abspath(__file__), "--", "--lights-worker", job_path],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        helpers.append((job, proc))

    def said(done):
        progress(5 + int(88 * done), "Reading the lights of the show: %d%%" % int(100 * done))

    mine, stood = read_lights(drones, edges[0], edges[1] - 1, set(starts), said)
    col[edges[0]:edges[1]] = mine
    for frame, where in stood.items():
        standing[starts[frame]] = where
    for job, proc in helpers:
        progress(94, "Reading the lights of the show: putting the parts together")
        proc.wait()
        if not os.path.isfile(job["out"] + ".npy"):
            raise RuntimeError("A part of the show's lights could not be read (frames %d to %d)." % (job["first"], job["last"]))
        col[job["first"]:job["last"] + 1] = np.load(job["out"] + ".npy")
        with open(job["out"] + ".json", encoding="utf-8") as f:
            for frame, where in json.load(f).items():
                standing[starts[int(frame)]] = where
    for name in os.listdir(tmp):
        os.remove(os.path.join(tmp, name))
    os.rmdir(tmp)

    slug = slugify(source)
    out_dir = os.path.join(shows_dir, slug)
    os.makedirs(out_dir, exist_ok=True)
    for old in os.listdir(out_dir):                    # a re-import replaces the pictures of the last one
        if old.endswith(".png"):
            os.remove(os.path.join(out_dir, old))

    out = []
    prev = None           # (scene, place of every drone) of the scene before, when it was read well
    for i, s in enumerate(scenes):
        place = places_of(standing.get(i, []), s["points"])
        a, b = s["frame_start"], s["frame_end"]
        # a storyboard entry of n frames ends on its frame n - 1; the composer's hold is those n frames
        item = {"shape_id": s["shape_id"], "name": s["name"], "hold": round((b - a + 1) / fps, 4),
                "start": round((a - 1) / fps, 4), "travel": None, "lights": None, "travel_lights": None, "from_prev": None}
        if place is None:
            # the drones do not stand on the markers one to one: timing only
            item["note"] = "colours could not be read"
            out.append(item)
            prev = None
            continue
        drone_at = np.argsort(place)                    # drone standing on each place
        name = "s%02d-hold.png" % (i + 1)
        write_png(os.path.join(out_dir, name), col[a:b + 1][:, drone_at])
        item["lights"] = {"file": name, "frames": b - a + 1}
        before = scenes[i - 1]["frame_end"] if i else 1
        if i:
            item["travel"] = round((a - before) / fps, 4)
            if a > before:
                name = "s%02d-travel.png" % (i + 1)
                write_png(os.path.join(out_dir, name), col[before:a + 1][:, drone_at])
                item["travel_lights"] = {"file": name, "frames": a - before + 1}
                if prev is not None:
                    # place in this scene of the drone that left each place of the scene before
                    item["from_prev"] = [int(place[d]) for d in np.argsort(prev)]
        out.append(item)
        prev = place

    lead_in = lead_out = None
    first, last = scenes[0], scenes[-1]
    if out[0]["lights"] and first["frame_start"] > 1:
        place = places_of(standing[0], first["points"])
        write_png(os.path.join(out_dir, "lead-in.png"), col[1:first["frame_start"] + 1][:, np.argsort(place)])
        lead_in = {"file": "lead-in.png", "frames": first["frame_start"], "seconds": round((first["frame_start"] - 1) / fps, 3)}
    if out[-1]["lights"] and last_frame > last["frame_end"]:
        place = places_of(standing[len(scenes) - 1], last["points"])
        write_png(os.path.join(out_dir, "lead-out.png"), col[last["frame_end"]:last_frame + 1][:, np.argsort(place)])
        lead_out = {"file": "lead-out.png", "frames": last_frame - last["frame_end"] + 1, "seconds": round((last_frame - last["frame_end"]) / fps, 3)}

    show = {
        "id": slug, "name": source, "drone_count": count, "fps": fps, "frames": last_frame,
        "duration": round((last_frame - 1) / fps, 2), "light_effects": profile["light_effects"],
        "missing_scripts": missing_scripts(sb),
        "scenes": out, "lead_in": lead_in, "lead_out": lead_out, "skipped": skipped,
        "pad": {"rows": profile["grid_rows"], "columns": profile["grid_columns"], "spacing": profile["grid_spacing"]},
        "takeoff_altitude": profile["takeoff_altitude"],
        "limits": {"max_velocity_xy": profile["max_velocity_xy"], "max_velocity_z": profile["max_velocity_z"],
                   "max_acceleration": profile["max_acceleration"], "min_distance": profile["min_distance"],
                   "max_altitude": profile["max_altitude"]},
    }
    with open(os.path.join(out_dir, "show.json"), "w", encoding="utf-8") as f:
        json.dump(show, f)
    # the answer to the composer stays small: the place tables are in show.json
    return dict(show, scenes=[{k: v for k, v in sc.items() if k != "from_prev"} for sc in out])


if "--lights-worker" in sys.argv:
    worker(sys.argv[sys.argv.index("--lights-worker") + 1])
else:
    main()
