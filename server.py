"""Flybit Composer - local server.

    python server.py            -> http://localhost:8765

Serves the web composer, the shape / effect library, exact light effect
previews (evaluated with the same Python code that goes into the show) and runs
export jobs by driving Blender + Skybrush Studio headless.

Only the Python standard library is used.
"""

import glob
import hashlib
import importlib.util
import json
import math
import os
import re
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, "web")
SHAPES = os.path.join(ROOT, "library", "shapes")
EXPORTS = os.path.join(ROOT, "exports")
FX_LIBRARY = os.path.join(ROOT, "fx", "effects_library.py")
MUSIC = os.path.join(ROOT, "library", "music")
VENUES = os.path.join(ROOT, "library", "venues")
MODELS = os.path.join(ROOT, "library", "models")
SHOWS = os.path.join(ROOT, "library", "shows")       # shows imported from Blender: timing and colours
MODEL_TYPES = (".glb", ".gltf", ".fbx", ".abc", ".usd", ".usdz", ".usdc", ".usda", ".obj", ".blend")
GROUPS_FILE = os.path.join(ROOT, "library", "groups.json")
CONFIG = os.path.join(ROOT, "config.json")

DEFAULT_CONFIG = {
    "port": 8765,
    "blender": "",
    # "server": ask Skybrush Studio Server to plan movement; "local": Skybrush's built-in planner
    "planner": "server",
    "profile": {
        "fps": 24,
        "grid_spacing": 1.0,
        "takeoff_altitude": 6.0,
        # Where pictures fly, measured on the reference show: every shape lies
        # on a plane leaning 30 degrees toward the audience, centred 88 m up.
        "stage": {"centre_altitude": 88.0, "tilt_deg": 30.0},
        # Takeoff and return-to-home fly at these fixed average speeds for every
        # show and drone count; they do not follow the safety-limit sliders.
        "takeoff_velocity": 1.05,
        "rth_velocity": 1.18,
        # the return is planned for this descent rate whatever the vertical limit is raised to
        "rth_velocity_z": 2.0,
        "limits": {
            # the house defaults: a calm show (set by the owner, 2026-12-02); every show can change them
            "min_distance": 1.8,
            "max_velocity_xy": 2.5,
            "max_velocity_z": 2.5,
            "max_acceleration": 2.5,
            "max_altitude": 120.0,
            "min_nav_altitude": 2.5,
        },
    },
}

PALETTES = [
    {"name": "Diya gold", "colors": ["#3a1200", "#ff7a00", "#ffd24a"]},
    {"name": "Saffron to white", "colors": ["#ff6a00", "#ffffff"]},
    {"name": "Tiranga", "colors": ["#ff9933", "#ffffff", "#138808"]},
    {"name": "Rangoli", "colors": ["#ff2d95", "#ffb400", "#18d6c0"]},
    {"name": "Peacock", "colors": ["#0b2a8f", "#00b7c2", "#38e07b"]},
    {"name": "Kumkum", "colors": ["#4a0010", "#e0002a", "#ffb000"]},
    {"name": "Royal", "colors": ["#2a0a6b", "#8a2be2", "#ffd700"]},
    {"name": "Ice", "colors": ["#001a40", "#3fa9f5", "#ffffff"]},
    {"name": "Warm white", "colors": ["#000000", "#fff1d6"]},
    {"name": "Pure white", "colors": ["#000000", "#ffffff"]},
    {"name": "Fire", "colors": ["#000000", "#ff2a00", "#ffd000"]},
    {"name": "Rainbow", "colors": ["#ff0040", "#ffd000", "#00e070", "#00a0ff", "#a040ff"]},
]


def load_config():
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    if os.path.isfile(CONFIG):
        with open(CONFIG, encoding="utf-8") as f:
            user = json.load(f)
        for key, value in user.items():
            if isinstance(value, dict) and isinstance(cfg.get(key), dict):
                cfg[key].update(value)
            else:
                cfg[key] = value
    if not cfg["blender"]:
        found = sorted(glob.glob(r"C:\Program Files\Blender Foundation\Blender *\blender.exe"))
        cfg["blender"] = found[-1] if found else "blender"
    return cfg


def load_fx():
    spec = importlib.util.spec_from_file_location("flybit_fx", FX_LIBRARY)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


CFG = load_config()
FX = load_fx()
import report_pdf as REPORT_PDF
import review as REVIEW  # noqa: E402
import safety as SAFETY  # noqa: E402

JOBS = {}
PROCS = {}       # running Blender processes by job id

sys.path.insert(0, ROOT)
import takeoff_styles as TS  # noqa: E402 - formations for takeoff styles, any fleet size


# --------------------------------------------------------------------------
# shape library
# --------------------------------------------------------------------------

def slugify(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "show"


def resample(outline, n, closed=True):
    """n points spread evenly along a polyline (list of (u, v))."""
    pts = list(outline) + ([outline[0]] if closed else [])
    seg = [math.dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1)]
    total = sum(seg)
    out = []
    slots = n if closed else max(n - 1, 1)
    for k in range(n):
        target = total * k / slots
        i = 0
        while i < len(seg) - 1 and target > seg[i]:
            target -= seg[i]
            i += 1
        t = target / seg[i] if seg[i] else 0.0
        out.append((pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t))
    return out, total


def stage():
    return CFG["profile"].get("stage") or {"centre_altitude": 88.0, "tilt_deg": 30.0}


def place(uv, spacing_now, spacing=3.0, depth=None):
    """Scale a flat (u, v) point set to the wanted drone spacing and fly it
    where the show flies its pictures (flat shapes lean toward the audience)."""
    k = spacing / spacing_now if spacing_now else 1.0
    pts = [[depth[i] * k if depth else 0.0, -u * k, v * k] for i, (u, v) in enumerate(uv)]
    return TS.stage_place(pts, depth is None, stage()["centre_altitude"], stage()["tilt_deg"], 140.0)


def basic_shapes(n):
    shapes = []

    def add(name, pts):
        # Only offer generated shapes that are safe as they stand: drones at
        # least 2.5 m apart and the whole shape under 140 m.
        if len(pts) <= 600 and min_spacing(pts) < 2.5:
            return
        if max(p[2] for p in pts) > 140:
            return
        shapes.append({
            "id": "basic/%d/%s" % (n, slugify(name)), "name": name, "drone_count": n,
            "source": "Basic shapes", "hold_seconds": 12.0, "points": pts,
        })

    def nested(outline):
        """Outline drawn as 1-4 concentric copies so large fleets stay compact."""
        rings = 1 if n <= 60 else 2 if n <= 140 else 3 if n <= 260 else 4
        scales = [1 - 0.27 * i for i in range(rings)]
        left, uv, step = n, [], None
        for i, k in enumerate(scales):
            share = left if i == rings - 1 else max(3, round(n * k / sum(scales)))
            share = min(share, left)
            left -= share
            pts, total = resample(outline, share)
            if step is None:
                step = total / share
            uv += [(u * k, v * k) for u, v in pts]
        return place(uv, step)

    circle = [(math.cos(2 * math.pi * i / 180), math.sin(2 * math.pi * i / 180)) for i in range(180)]
    add("Circle", nested(circle))

    heart = []
    for i in range(240):
        t = 2 * math.pi * i / 240
        heart.append((16 * math.sin(t) ** 3, 13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t)))
    add("Heart", nested(heart))

    star = []
    for i in range(10):
        r = 1.0 if i % 2 == 0 else 0.42
        a = math.pi / 2 + i * math.pi / 5
        star.append((r * math.cos(a), r * math.sin(a)))
    add("Star", nested(star))

    cols = max(2, math.ceil(math.sqrt(n * 1.6)))
    uv = [(i % cols - (cols - 1) / 2, -(i // cols)) for i in range(n)]
    add("Wall", place(uv, 1.0))

    if n >= 8:                    # two rings need a few drones each
        inner = max(3, int(n * 0.38))
        a, ta = resample(circle, n - inner)
        b, tb = resample(circle, inner)
        ratio = (inner / (n - inner))
        uv = a + [(u * ratio, v * ratio) for u, v in b]
        add("Double ring", place(uv, ta / (n - inner)))

    # Fibonacci sphere: true 3D shape
    golden = math.pi * (3 - math.sqrt(5))
    uv, depth = [], []
    for i in range(n):
        z = 1 - 2 * (i + 0.5) / n
        r = math.sqrt(1 - z * z)
        uv.append((r * math.cos(golden * i), z))
        depth.append(r * math.sin(golden * i))
    add("Sphere", place(uv, math.sqrt(4 * math.pi / n) * 0.9, depth=depth))

    if n >= 12:
        turns = 3
        uv, depth = [], []
        for i in range(n):
            t = i / (n - 1)
            uv.append((math.cos(turns * 2 * math.pi * t), t * 3.2))
            depth.append(math.sin(turns * 2 * math.pi * t))
        step = math.dist((uv[0][0], uv[0][1], depth[0]), (uv[1][0], uv[1][1], depth[1]))
        add("Helix", place(uv, step, depth=depth))
    return shapes


def min_spacing(points):
    """Closest pair of drones in a shape (exact up to 8 m, which is plenty)."""
    return round(TS.closest_pair(points, 8.0), 2)


_SPACING_CACHE = {}


def with_spacing(shape):
    key = shape["id"]
    if key not in _SPACING_CACHE:
        _SPACING_CACHE[key] = min_spacing(shape["points"])
    shape["min_spacing"] = _SPACING_CACHE[key]
    return shape


def sky_forms(n):
    """Every takeoff formation is also a library shape, for any fleet size."""
    shapes = []
    for style in TS.STYLES:
        forms = TS.generate(style["id"], n, centre=stage()["centre_altitude"], tilt=stage()["tilt_deg"])
        for i, form in enumerate(forms):
            shapes.append({
                "id": "form/%d/%s/%d" % (n, style["id"], i),
                "name": form["name"] if len(style["stages"]) > 1 else style["label"],
                "drone_count": n, "source": "Sky forms", "hold_seconds": 10.0, "points": form["points"],
            })
    return shapes


_SHAPE_CACHE = {}
_CLIPS = {}      # shape id -> the motion of an animated shape (poses a quarter second apart)


def load_groups():
    """Paint groups (named sets of drones with their lights) saved per shape."""
    try:
        with open(GROUPS_FILE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def clean_groups(groups, count):
    out = []
    for g in groups or []:
        idx = sorted({int(i) for i in g.get("indices", []) if 0 <= int(i) < count})
        if idx:
            out.append({"name": str(g.get("name") or "Group")[:40], "indices": idx, "layers": g.get("layers") or [],
                        "enabled": g.get("enabled", True)})
    return out


def save_groups(data):
    shape_id = str(data["shape_id"])
    groups = load_groups()
    groups[shape_id] = clean_groups(data.get("groups"), 100000)
    os.makedirs(os.path.dirname(GROUPS_FILE), exist_ok=True)
    with open(GROUPS_FILE, "w", encoding="utf-8") as f:
        json.dump(groups, f)
    _SHAPE_CACHE.clear()
    return {"ok": True, "groups": len(groups[shape_id])}


_FONTS = None


def system_fonts():
    """Font families installed on this computer, for the text shape tool."""
    global _FONTS
    if _FONTS is None:
        names = []
        if sys.platform == "win32":
            try:
                out = subprocess.run(
                    ["powershell", "-NoProfile", "-Command",
                     "Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }"],
                    capture_output=True, timeout=40).stdout.decode("utf-8", "replace")
                names = [line.strip() for line in out.splitlines() if line.strip()]
            except Exception:  # noqa: BLE001 - the tool falls back to a short list
                names = []
        _FONTS = sorted(set(names), key=str.lower)
    return _FONTS


_SHAPE_STAMP = [None]


def list_shapes(count=None):
    # shape files added or changed outside the composer (a generator, a copied collection) show up at once
    files = glob.glob(os.path.join(SHAPES, "*", "*.json"))
    stamp = (len(files), max((os.path.getmtime(f) for f in files), default=0))
    if stamp != _SHAPE_STAMP[0]:
        _SHAPE_STAMP[0] = stamp
        _SHAPE_CACHE.clear()
    if count in _SHAPE_CACHE:
        return _SHAPE_CACHE[count]
    shapes = []
    for path in sorted(glob.glob(os.path.join(SHAPES, "*", "*.json"))):
        with open(path, encoding="utf-8") as f:
            shape = json.load(f)
        if count is None or shape["drone_count"] == count:
            clip = shape.get("animation")
            if clip and clip.get("frames"):
                # the motion itself is fetched when a scene needs it (/api/clip)
                _CLIPS[shape["id"]] = clip
                shape["animation"] = {"dt": clip["dt"], "duration": clip["duration"], "frames": len(clip["frames"])}
            shapes.append(shape)
    if count:
        shapes.extend(basic_shapes(count))
        shapes.extend(sky_forms(count))
    shapes = [with_spacing(s) for s in shapes]
    saved = load_groups()
    for shape in shapes:
        shape["groups"] = saved.get(shape["id"]) or shape.get("groups") or []
    if count:
        if len(_SHAPE_CACHE) > 6:
            _SHAPE_CACHE.clear()
        _SHAPE_CACHE[count] = shapes
    return shapes


def drone_counts():
    counts = set()
    for d in glob.glob(os.path.join(SHAPES, "*")):
        if os.path.isdir(d) and os.path.basename(d).isdigit() and glob.glob(os.path.join(d, "*.json")):
            counts.add(int(os.path.basename(d)))
    return sorted(counts)


def find_shape(shape_id, count):
    for shape in list_shapes(count):
        if shape["id"] == shape_id:
            return shape
    raise ValueError("Shape not found in the library: %s" % shape_id)


# --------------------------------------------------------------------------
# effect preview: the real Python effect, evaluated on the shape's points
# --------------------------------------------------------------------------

def geometry(points):
    lo = [min(p[i] for p in points) for i in range(3)]
    hi = [max(p[i] for p in points) for i in range(3)]
    c = [(lo[i] + hi[i]) / 2 for i in range(3)]
    r = max(math.dist(p, c) for p in points)
    return {"lo": lo, "hi": hi, "c": c, "r": max(r, 0.5)}


def grid_points(n, spacing, cols=None):
    """Takeoff grid on the ground, centred on the origin (preview only)."""
    cols = max(1, int(cols or math.ceil(math.sqrt(n))))
    rows = math.ceil(n / cols)
    return [[(i // cols - (rows - 1) / 2) * spacing, (i % cols - (cols - 1) / 2) * spacing, 0.0] for i in range(n)]


def active_looks(looks):
    """Looks that are switched on; switched-off ones are left out of the show."""
    return [l for l in (looks or []) if l and l.get("effect") and l.get("enabled", True)]


def clean_music(music):
    """The soundtrack as the composer measured it, checked before it reaches an effect."""
    if not music or not music.get("level"):
        return None
    level = [max(0, min(255, int(v))) for v in music["level"]][:200000]
    bass = [max(0, min(255, int(v))) for v in (music.get("bass") or level)][:len(level)]
    bass += [0] * (len(level) - len(bass))
    return {"rate": float(music.get("rate") or 30.0), "start": float(music.get("start") or 0.0), "level": level, "bass": bass,
            "beats": sorted(float(b) for b in (music.get("beats") or []))[:20000]}


MUSIC_LOCK = threading.Lock()


def evaluate_effect(points, layer, seconds, fps, one_shot_seconds=None, end_points=None, geo_points=None, indices=None, total=None, t0=0.0):
    """Values 0..1 per frame and drone. With end_points the drones travel from
    points to end_points during the clip, like the client-side preview does."""
    fn = getattr(FX, layer["effect"], None)
    if fn is None or layer["effect"] not in {e[0] for e in FX.REGISTRY}:
        raise ValueError("Unknown effect: %s" % layer["effect"])
    P = FX.default_params(layer["effect"])
    P.update({k: v for k, v in (layer.get("params") or {}).items() if k in P})
    P.update(geometry(geo_points or (points + end_points if end_points else points)))
    P["f0"], P["fps"], P["t0"] = 0, fps, float(t0)
    n = total or len(points)
    ids = indices or list(range(len(points)))
    total = max(1, int(seconds * fps))
    span = max(1, int((one_shot_seconds or seconds) * fps))
    frames = []
    for frame in range(total):
        tf = min(1.0, frame / span)
        pts = points
        if end_points:
            t = frame / max(1, total - 1)
            t = t * t * (3 - 2 * t)
            pts = [[a[k] + (b[k] - a[k]) * t for k in range(3)] for a, b in zip(points, end_points)]
        frames.append([
            round(max(0.0, min(1.0, fn(frame, tf, ids[i], ids[i], pts[i], n, P))), 3) for i in range(len(pts))
        ])
    return frames


def preview_effects(data):
    """Values of every look of a preview request (see /api/preview)."""
    t0 = float(data.get("t0") or 0.0)
    count = int(data["drone_count"])
    fps = int(data.get("fps", 12))
    seconds = min(float(data.get("seconds", 6)), 30)
    out = {"fps": fps, "layers": [], "reveal": None}
    end_points = None
    if data.get("path"):
        # travelling preview: "grid" or a shape id at each end
        pad = data.get("grid") or {}
        ends = [grid_points(count, float(pad.get("spacing") or CFG["profile"]["grid_spacing"]), pad.get("columns")) if e == "grid"
                else find_shape(e, count)["points"] for e in data["path"]]
        points, end_points = ends
        out["start"] = points
        if not data.get("still"):
            out["end"] = end_points
    elif data.get("takeoff_style"):
        # lights on a takeoff formation (still: no flight is simulated)
        ts = data["takeoff_style"]
        stages = TS.generate(ts["id"], count, spacing=float(ts.get("spacing") or TS.DEFAULT_SPACING),
                             top=float(ts.get("top") or 135.0),
                             centre=float(ts.get("altitude") or stage()["centre_altitude"]), tilt=stage()["tilt_deg"])
        points = stages[max(0, min(int(ts.get("stage", len(stages) - 1)), len(stages) - 1))]["points"]
        out["start"] = points
        data["still"], end_points = False, None
    else:
        points = find_shape(data["shape_id"], count)["points"]
    for layer in data.get("layers", []):
        if data.get("still"):
            # lights only, on the takeoff grid; no flight is simulated
            out["layers"].append(evaluate_effect(points, layer, seconds, fps, geo_points=points + end_points, t0=t0))
        else:
            out["layers"].append(evaluate_effect(points, layer, seconds, fps, end_points=end_points, t0=t0))
    out["groups"] = []
    for g in data.get("groups") or []:
        # a paint group: its looks are worked out on its own drones only
        idx = [int(i) for i in g.get("indices", []) if 0 <= int(i) < len(points)]
        sub = [points[i] for i in idx]
        out["groups"].append({"indices": idx, "layers": [
            evaluate_effect(sub, layer, seconds, fps, indices=idx, total=len(points), t0=t0) for layer in (g.get("layers") or [])] if sub else []})
    reveal = data.get("reveal")
    if reveal and reveal.get("effect"):
        out["reveal"] = evaluate_effect(points, reveal, seconds, fps, float(reveal.get("duration", 2)))

    return out


# --------------------------------------------------------------------------
# export jobs
# --------------------------------------------------------------------------

def grid_step(need, pitch):
    """The distance asked for inside a hover layer so that the layers come out as a regular pattern
    of the pad: every k-th drone of a row and of a column shares a layer, k x k layers in all
    (4 on a 1 m pad with a safety distance between 1 and 2 m). `need` is the distance that has to be
    kept; a pad that is already that wide keeps its single layer. The planner fills layers place by
    place, so a distance just under k pitches gives exactly that pattern; a distance like 1.4 m on a
    1 m pad would put diagonal neighbours into one layer instead (2 layers, 1.41 m apart)."""
    need, pitch = float(need), float(pitch)
    if pitch <= 0 or need <= pitch + 1e-9:
        return need
    return round(math.ceil(need / pitch - 1e-9) * pitch - 0.001, 4)


def build_spec(show, job_dir):
    profile = CFG["profile"]
    count = int(show["drone_count"])
    scenes = []
    for sc in show.get("scenes", []):
        shape = find_shape(sc["shape_id"], count)
        motion = clean_motion(sc.get("anim_clip"), count, float(sc.get("hold", 10)))
        scenes.append({
            "name": sc.get("name") or shape["name"],
            # an animated shape starts its hold in the first pose of its motion
            "points": motion["frames"][0] if motion else shape["points"],
            "anim": motion,
            "light_points": shape["points"],
            "hold": float(sc.get("hold", 10)),
            "extra_transition": float(sc.get("extra_transition", 0)),
            # a flight of a fixed length into this shape (a show imported from Blender keeps its timing)
            "travel": max(0.1, float(sc["travel"])) if sc.get("travel") not in (None, "") else None,
            "layers": active_looks(sc.get("layers")),
            "reveal": (active_looks([sc.get("reveal")]) or [None])[0],
            # look while flying into this shape; older projects have one look for all
            "transition": (active_looks([sc["transition"] if "transition" in sc else show.get("transition_look")]) or [None])[0],
            # paint groups: looks that only some drones of the shape wear
            "groups": [{"name": g["name"], "indices": g["indices"], "layers": active_looks(g["layers"])}
                       for g in clean_groups(sc.get("groups"), count) if g.get("enabled", True) and active_looks(g["layers"])],
        })
    if not scenes:
        raise ValueError("Add at least one shape to the timeline.")
    blender_colours(show, scenes, count)
    screen_pictures(show, scenes)
    limits = dict(profile["limits"])
    limits.update(show.get("limits") or {})
    takeoff = {"altitude": profile["takeoff_altitude"], "grid_spacing": profile["grid_spacing"]}
    takeoff.update(show.get("takeoff") or {})
    takeoff["velocity"] = profile.get("takeoff_velocity", 1.05)
    takeoff["grid_spacing"] = max(0.5, float(takeoff.get("grid_spacing") or profile["grid_spacing"]))
    columns = int(takeoff.get("columns") or math.ceil(math.sqrt(count)))
    rows = int(takeoff.get("rows") or math.ceil(count / columns))
    if rows * columns < count:
        raise ValueError("The launch pad has %d x %d = %d places for %d drones. Add rows or columns in Show settings." % (
            rows, columns, rows * columns, count))
    takeoff["rows"], takeoff["columns"] = rows, columns
    safe_pad = round(float(limits["min_distance"]) * 1.45, 2)
    if takeoff.get("mode") == "direct":
        if takeoff["grid_spacing"] < safe_pad - 1e-6:
            raise ValueError("Launching straight from the floor needs the drones at least %.1f m apart on the pad (now %.1f m). "
                             "Widen the pad in Show settings, or switch the launch back to the Skybrush lift." % (safe_pad, takeoff["grid_spacing"]))
        takeoff["spacing"] = safe_pad
    else:
        takeoff["mode"] = "layers"
    style = takeoff_style_of(show, limits)
    if style:
        # The fleet flies into these formations right after lift-off. Skybrush
        # plans the flight; the composer only supplies the points. The hover
        # layers of the lift-off are spaced like the formations, so that the
        # straight-line transition into the first one keeps the safety distance.
        takeoff["spacing"] = style["safe_spacing"]
        takeoff["layer_height"] = max(style["safe_spacing"], 3.0)
        looks = active_looks(show.get("takeoff_form_layers"))
        stages = TS.generate(style["id"], count, spacing=style["spacing"], top=limits["max_altitude"] - 15.0,
                             centre=style["altitude"], tilt=stage()["tilt_deg"])
        intro = []
        for i, form in enumerate(stages):
            intro.append({
                "name": "Takeoff - %s" % form["name"], "points": form["points"], "intro": True,
                "hold": style["hold"] if i == len(stages) - 1 else 1.0,
                "extra_transition": 0.0, "layers": looks, "reveal": None,
                "transition": looks[0] if (i and looks) else None,
            })
        scenes = intro + scenes
    ending = takeoff_style_of(show, limits, "landing_style")
    if ending:
        # the mirror image: the fleet gathers into a formation before it returns home
        looks = active_looks(show.get("landing_form_layers"))
        stages = TS.generate(ending["id"], count, spacing=ending["spacing"], top=limits["max_altitude"] - 15.0,
                             centre=ending["altitude"], tilt=stage()["tilt_deg"])
        for i, form in enumerate(reversed(stages)):
            scenes.append({
                "name": "Landing - %s" % form["name"], "points": form["points"], "intro": True,
                "hold": ending["hold"] if i == 0 else 1.0,
                "extra_transition": 0.0, "layers": looks, "reveal": None,
                "transition": looks[0] if looks else None,
            })
    takeoff["blackout"] = bool(takeoff.get("blackout")) and takeoff["mode"] == "layers"
    if takeoff["mode"] == "layers":
        takeoff["spacing"] = grid_step(takeoff.get("spacing") or limits["min_distance"], takeoff["grid_spacing"])
    audio = []
    tracks = (show.get("audio") or {}).get("tracks") or []
    if not tracks and (show.get("music") or {}).get("file"):      # shows saved with a single track
        tracks = [{"clips": [{"file": show["music"]["file"], "start": show["music"].get("offset", 0)}]}]
    solo = any(t.get("solo") for t in tracks)
    for channel, tr in enumerate(tracks, start=1):
        if tr.get("mute") or (solo and not tr.get("solo")):
            continue
        for clip in tr.get("clips") or []:
            path = os.path.join(MUSIC, os.path.basename(str(clip.get("file") or "")))
            if not os.path.isfile(path):
                continue
            audio.append({
                "path": path, "name": str(clip.get("name") or os.path.basename(path))[:60], "channel": channel,
                "start": float(clip.get("start") or 0.0), "in": max(0.0, float(clip.get("in") or 0.0)),
                "out": float(clip["out"]) if clip.get("out") else None,
                "volume": max(0.0, float(clip.get("gain", 1.0)) * float(tr.get("vol", 1.0))),
                "fade_in": max(0.0, float(clip.get("fadeIn") or 0.0)), "fade_out": max(0.0, float(clip.get("fadeOut") or 0.0)),
            })
    landing = dict(show.get("landing") or {})
    landing["velocity"] = profile.get("rth_velocity", 1.18)
    landing["velocity_z"] = profile.get("rth_velocity_z", 2.0)
    # Hover layers of the return are spaced 1.45 x the safety distance, like
    # generated formations, so the flight down from a well-spaced last shape
    # keeps the safety distance (see takeoff_styles).
    safe = round(float(limits["min_distance"]) * 1.45, 2)
    if (show.get("engine") == "raghava" or (show.get("planner") or CFG.get("planner", "server")) == "raghava") and "spacing" not in landing:
        # With the Raghava planner the return may open up before it comes down (like the flight
        # into a shape), so the hover layers above the pad can be the takeoff's own: the same
        # layers, the same heights between them, the same picture as after lift-off.
        landing["spacing"] = float(takeoff.get("spacing") or limits["min_distance"])
        landing["layer_height"] = float(takeoff.get("layer_height", 5.0))
        landing["open"] = True
    landing.setdefault("spacing", safe)
    landing["spacing"] = grid_step(landing["spacing"], takeoff["grid_spacing"])
    landing.setdefault("layer_height", max(safe, 3.0))
    return {
        "name": show.get("name") or "Untitled show",
        "file_base": slugify(show.get("name") or "show")[:40].strip("-") or "show",
        "out_dir": job_dir,
        "drone_count": count,
        "fps": int(show.get("fps") or profile["fps"]),
        "limits": limits,
        "takeoff": takeoff,
        "landing": landing,
        "crossfade": float(show.get("crossfade", 1.5)),
        # who builds the show: "blender" (Blender with Skybrush Studio) or "raghava" (the composer's own engine, raghava/build.py);
        # the engine plans its transitions with the Raghava planner
        "engine": "raghava" if show.get("engine") == "raghava" else "blender",
        "planner": "raghava" if show.get("engine") == "raghava" else (show.get("planner") or CFG.get("planner", "server")),
        "raghava_exe": os.path.join(ROOT, "raghava", "raghava.exe"),
        "audio": audio,
        "music_react": clean_music(show.get("music_react")),
        "preview_fps": 4 if count <= 300 else 2,
        "scenes": scenes,
        # older projects have a single takeoff_look / landing_look
        "takeoff_layers": active_looks(show["takeoff_layers"] if "takeoff_layers" in show else [show.get("takeoff_look")]),
        "landing_layers": active_looks(show["landing_layers"] if "landing_layers" in show else [show.get("landing_look")]),
        "export": show.get("export") or {},
        "fence": clean_fence(show.get("fence")),
        "fx_library": FX_LIBRARY,
        "fx_registry": FX.registry_as_json(),
    }


_SHOW_FILES = {}


def blender_show(show_id):
    """A show imported from Blender (see blender/extract_shapes.py), or None."""
    slug = slugify(str(show_id or ""))
    path = os.path.join(SHOWS, slug, "show.json")
    if not os.path.isfile(path):
        return None
    stamp = os.path.getmtime(path)
    if _SHOW_FILES.get(slug, (None, None))[0] != stamp:
        with open(path, encoding="utf-8") as f:
            _SHOW_FILES[slug] = (stamp, json.load(f))
    return _SHOW_FILES[slug][1]


def blender_colours(show, scenes, count):
    """Scenes that came from a Blender show and still wear its colours get the
    pictures of those colours; build_show.py lays them on the drones."""
    src = show.get("scenes", [])
    opts = show.get("blender") or {}
    refs = []
    for sc in src:
        ref = sc.get("blender") or {}
        data = blender_show(ref.get("show")) if ref.get("show") else None
        k = ref.get("index")
        # the scene still has the shape it came with, or one made from it that keeps every drone's place
        ok = (data and isinstance(k, int) and 0 <= k < len(data["scenes"]) and data["drone_count"] == count
              and ref.get("shape") == sc.get("shape_id"))
        refs.append((data, k) if ok else None)
    for i, (sc, out) in enumerate(zip(src, scenes)):
        if not refs[i] or sc["blender"].get("colors") is False:
            continue
        data, k = refs[i]
        item = data["scenes"][k]
        folder = os.path.join(SHOWS, data["id"])

        def picture(entry):
            path = os.path.join(folder, os.path.basename(entry["file"])) if entry else None
            return path if path and os.path.isfile(path) else None

        if not picture(item.get("lights")):
            continue
        baked = {"fps": data["fps"], "hold": picture(item["lights"])}
        if i and picture(item.get("travel_lights")):
            baked["travel"] = picture(item["travel_lights"])
            follows = refs[i - 1] and refs[i - 1][0]["id"] == data["id"] and refs[i - 1][1] == k - 1
            if follows and item.get("from_prev"):
                baked["from_prev"] = item["from_prev"]
        if i == 0 and k == 0 and opts.get("takeoff", True) and picture(data.get("lead_in")):
            baked["lead_in"] = picture(data["lead_in"])
        if i == len(src) - 1 and k == len(data["scenes"]) - 1 and opts.get("landing", True) and picture(data.get("lead_out")):
            baked["lead_out"] = picture(data["lead_out"])
        out["baked"] = baked


SCREENS = os.path.join(SHOWS, "screens")       # pictures and videos played on the drones of a scene


def screen_pictures(show, scenes):
    """A scene that plays an image or a video on its drones (web/studio10.js):
    the colours of every drone on every frame of the hold are in a picture, a
    row per frame and a column per place of the shape."""
    for sc, out in zip(show.get("scenes", []), scenes):
        ref = sc.get("screen") or {}
        name = os.path.basename(str(ref.get("file") or ""))
        if ref.get("on") is False or ref.get("shape") != sc.get("shape_id") or not re.match(r"^[a-z0-9-]+\.png$", name):
            continue
        path = os.path.join(SCREENS, name)
        if os.path.isfile(path):
            out["baked"] = dict(out.get("baked") or {}, hold=path, hold_fps=float(ref.get("fps") or 24), hold_loop=bool(ref.get("loop")))


def save_screen(body, width, height):
    """Colours sent by the composer, 3 bytes a drone, frame after frame, kept as a PNG."""
    import struct
    import zlib
    if not (1 <= width <= 5000 and 1 <= height <= 6000) or len(body) != width * height * 3:
        raise ValueError("The picture for the drones did not arrive whole. Try again.")
    row = width * 3
    raw = b"".join(b"\x00" + body[r * row:(r + 1) * row] for r in range(height))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    os.makedirs(SCREENS, exist_ok=True)
    name = "scr-%s.png" % uuid.uuid4().hex[:12]
    with open(os.path.join(SCREENS, name), "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
                + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b""))
    return name


def screen_shape(data):
    """A screen in the sky: the fleet in rows and columns, one drone a pixel,
    flown where the show flies its pictures. Top row first, each row from the
    audience's left to its right."""
    count = int(data["drone_count"])
    columns = max(2, min(count, int(data.get("columns") or round(math.sqrt(count * 16 / 9.0)))))
    rows = int(math.ceil(count / columns))
    spacing = max(1.0, min(10.0, float(data.get("spacing") or 3.0)))
    uv = []
    for r in range(rows):
        in_row = columns if r < rows - 1 else count - columns * (rows - 1)
        for c in range(in_row):
            uv.append((c - (in_row - 1) / 2.0, (rows - 1) / 2.0 - r))
    saved = save_shape({"drone_count": count, "name": data.get("name") or "Sky screen %d x %d" % (columns, rows),
                        "points": place(uv, 1.0, spacing), "hold_seconds": 15})
    return dict(saved, columns=columns, rows=rows)


def clean_fence(fence):
    """The flight area: a box centred on the launch pad that no drone may leave."""
    if not fence or not fence.get("on"):
        return None
    return {"width": max(5.0, float(fence.get("width") or 200)), "depth": max(5.0, float(fence.get("depth") or 120)),
            "height": max(5.0, float(fence.get("height") or 120)), "centre": [0.0, 0.0]}


def respace_options(data):
    """Ways to bring a shape up to the safety distance, each measured (see safety.py)."""
    count = int(data["drone_count"])
    shape = find_shape(data["shape_id"], count)
    target = min(8.0, max(0.5, float(data.get("target") or CFG["profile"]["limits"]["min_distance"])))
    clip = _CLIPS.get(shape["id"]) if shape.get("animation") else None
    out = SAFETY.options(shape["points"], round(target + 0.01, 3), animated=bool(clip), frames=clip["frames"] if clip else None)
    out.update(name=shape["name"], shape_id=shape["id"], animated=bool(shape.get("animation")), before=shape["points"])
    return out


def save_shape(data):
    """Stores a shape made in the composer (from an SVG, an image, text, a
    drawing or a points file) in the library of its drone count."""
    count = int(data["drone_count"])
    points = [[round(float(v), 3) for v in p[:3]] for p in data["points"]]
    if len(points) != count or any(len(p) != 3 for p in points):
        raise ValueError("The shape must have exactly %d points." % count)
    name = (str(data.get("name") or "").strip() or "My shape")[:60]
    folder = os.path.join(SHAPES, str(count))
    os.makedirs(folder, exist_ok=True)
    slug, n = slugify(name), 1
    while os.path.exists(os.path.join(folder, slug + ".json")):
        n += 1
        slug = "%s-%d" % (slugify(name), n)
    shape = {"id": "%d/%s" % (count, slug), "name": name if n == 1 else "%s %d" % (name, n), "drone_count": count,
             "source": "My shapes", "hold_seconds": float(data.get("hold_seconds") or 12.0), "points": points,
             "groups": clean_groups(data.get("groups"), count)}
    made = data.get("animation") or {}
    if made.get("frames"):
        clip = clean_motion(made, count, 1e9)
        if len(clip["frames"]) > 2400:
            raise ValueError("This animation is too long to store: shorten it or repeat it fewer times.")
        shape["animation"] = {"dt": clip["dt"], "duration": round(clip["dt"] * (len(clip["frames"]) - 1), 3), "frames": clip["frames"]}
        shape["points"] = clip["frames"][0]
        shape["hold_seconds"] = float(data.get("hold_seconds") or shape["animation"]["duration"])
        if data.get("model"):
            shape["model"] = {k: data["model"].get(k) for k in ("file", "style", "speed", "repeat") if k in data["model"]}
    # an enlarged copy of an animated shape keeps its motion, enlarged the same way
    grown = data.get("clip_from") or {}
    if grown.get("id"):
        list_shapes(count)
        clip = _CLIPS.get(grown["id"])
        factor, centre = float(grown.get("scale") or 1.0), [float(v) for v in (grown.get("centre") or [0, 0, 0])]
        if clip and 0.2 <= factor <= 5:
            shape["animation"] = {"dt": clip["dt"], "duration": clip["duration"],
                                  "frames": [[[round(centre[k] + (q[k] - centre[k]) * factor, 3) for k in range(3)] for q in pose] for pose in clip["frames"]]}
    with open(os.path.join(folder, slug + ".json"), "w", encoding="utf-8") as f:
        json.dump(shape, f)
    _SHAPE_CACHE.clear()
    return {"ok": True, "id": shape["id"], "name": shape["name"], "min_spacing": min_spacing(points)}


def clean_motion(clip, count, hold):
    """The motion of a shape during its hold, baked by the composer: poses of
    every drone a fixed time apart. Blender turns them into keyframes."""
    if not clip or not clip.get("frames"):
        return None
    dt = float(clip.get("dt") or 0.25)
    frames = clip["frames"]
    if not 0.02 <= dt <= 5 or len(frames) < 2 or len(frames) > 4000:
        raise ValueError("The animation of a shape could not be read.")
    out = []
    for pose in frames:
        if len(pose) != count:
            raise ValueError("An animation has %d drones in a pose but the show has %d." % (len(pose), count))
        out.append([[round(float(v), 3) for v in p[:3]] for p in pose])
    keep = int(hold / dt + 1e-6) + 1          # no pose beyond the end of the hold
    return {"dt": dt, "frames": out[:max(2, keep)]}


def takeoff_style_of(show, limits, key="takeoff_style"):
    """The chosen takeoff (or landing) style, or None for the classic one."""
    style = show.get(key) or {}
    if not style.get("id") or style["id"] == "classic":
        return None
    if style["id"] not in TS.BY_ID:
        raise ValueError("Unknown takeoff style: %s" % style["id"])
    # sqrt(2) x the safety distance is what makes Skybrush's straight-line
    # transitions between two formations keep that distance (see takeoff_styles)
    safe = round(float(limits["min_distance"]) * 1.45, 2)
    return {
        "id": style["id"],
        "hold": max(0.0, float(style.get("hold", 5.0))),
        "spacing": max(float(style.get("spacing") or TS.DEFAULT_SPACING), safe),
        "safe_spacing": safe,
        "altitude": float(style.get("altitude") or stage()["centre_altitude"]),
    }


_ENGINE = {}


def engine_state():
    """Whether the Raghava engine (raghava/build.py: a show built without Blender) can run here, and
    with which Python. It needs numpy: this Python itself if it has it, else the one named in
    config.json ("engine_python"), else the Python that comes with Blender."""
    if "state" not in _ENGINE:
        missing = [n for n in ("raghava.exe", "raghava_skyc.exe", "build.py") if not os.path.isfile(os.path.join(ROOT, "raghava", n))]
        found, version = None, None
        candidates = [CFG.get("engine_python"), sys.executable]
        candidates += sorted(glob.glob(os.path.join(os.path.dirname(CFG["blender"]), "*", "python", "bin", "python.exe")), reverse=True)
        for path in candidates:
            if not path or not os.path.isfile(path) or missing:
                continue
            try:
                done = subprocess.run([path, "-c", "import numpy; print(numpy.__version__)"], capture_output=True, text=True, timeout=60)
            except (OSError, subprocess.SubprocessError):
                continue
            if done.returncode == 0:
                found, version = path, done.stdout.strip()
                break
        why = ("raghava/%s is missing (run raghava/build.bat)" % missing[0] if missing
               else None if found else "no Python with numpy was found (install it with: python -m pip install numpy)")
        _ENGINE["state"] = {"available": bool(found), "python": found, "numpy": version, "why": why,
                            "own_python": bool(found) and os.path.normcase(found) == os.path.normcase(sys.executable)}
    return _ENGINE["state"]


def run_build(job, spec, spec_path, on_line=None):
    """Builds a show from its spec: with the Raghava engine when the show asks for it, else in Blender.
    If the engine cannot build it, Blender does, and the report says so. Returns (exit code, last
    lines of output, "raghava" or "blender")."""
    report_path = os.path.join(spec["out_dir"], spec["file_base"] + "_report.json")
    builder = ["--python", os.path.join(ROOT, "blender", "build_show.py"), "--", spec_path]
    if spec.get("engine") != "raghava":
        code, tail = run_blender(job, builder, on_line)
        return code, tail, "blender"
    state = engine_state()
    why = state["why"]
    if state["available"]:
        code, tail = run_blender(job, ["-u", os.path.join(ROOT, "raghava", "build.py"), spec_path], on_line, program=state["python"])
        report = {}
        if os.path.isfile(report_path):
            with open(report_path, encoding="utf-8") as f:
                report = json.load(f)
        if report.get("ok") or job.get("cancelled"):
            return code, tail, "raghava"
        why = report.get("error") or "it stopped without a report (exit code %s)" % code
        with open(os.path.join(spec["out_dir"], spec["file_base"] + "_engine_log.txt"), "w", encoding="utf-8") as f:
            f.write("\n".join(tail))
    if not os.path.isfile(CFG["blender"]):
        raise RuntimeError("The Raghava engine could not build this show: %s" % why)
    if os.path.isfile(report_path):
        os.remove(report_path)
    job["message"] = "The Raghava engine could not build this show; Blender builds it"
    code, tail = run_blender(job, builder, on_line)
    if os.path.isfile(report_path):
        with open(report_path, encoding="utf-8") as f:
            report = json.load(f)
        report.setdefault("warnings", []).insert(0, "The Raghava engine could not build this show (%s); Blender built it instead." % why)
        report["engine_fallback"] = why
        with open(report_path, "w", encoding="utf-8") as f:
            json.dump(report, f, indent=1)
    return code, tail, "blender"


def run_blender(job, args, on_line=None, program=None):
    # --online-mode: Skybrush Studio refuses to reach its server while Blender's online access is off
    cmd = [program] + args if program else [CFG["blender"], "-b", "--online-mode"] + args
    proc = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        encoding="utf-8", errors="replace",
    )
    job["pid"] = proc.pid
    PROCS[job["id"]] = proc
    tail = []
    for line in proc.stdout:
        line = line.rstrip()
        tail.append(line)
        del tail[:-400]
        if on_line:
            on_line(line)
    proc.wait()
    PROCS.pop(job["id"], None)
    return proc.returncode, tail


EXPORTING = set()                 # exports that are being built right now
EXPORT_TURN = threading.Lock()    # one export builds at a time: two of them at once take longer than one after the other


def export_job(job, show):
    try:
        EXPORTING.add(job["id"])
        # the background planning steps aside: it would only slow the export down, and the export measures the same flight
        for old in list(JOBS.values()):
            if old.get("plan") and old["status"] == "running":
                old["cancelled"] = True
                proc = PROCS.get(old["id"])
                if proc:
                    try:
                        proc.kill()
                    except OSError:
                        pass
        job_dir = os.path.join(EXPORTS, job["id"])
        os.makedirs(job_dir, exist_ok=True)
        spec = build_spec(show, job_dir)
        spec_path = os.path.join(job_dir, spec["file_base"] + "_spec.json")
        with open(spec_path, "w", encoding="utf-8") as f:
            json.dump(spec, f)
        with open(os.path.join(job_dir, spec["file_base"] + "_composer.json"), "w", encoding="utf-8") as f:
            json.dump(show, f, indent=1)

        def on_line(line):
            if line.startswith("PROGRESS "):
                _tag, pct, message = line.split(" ", 2)
                job["progress"], job["message"] = int(pct), message

        if EXPORT_TURN.locked():
            job["message"] = "Waiting for the export before this one"
        with EXPORT_TURN:
            if spec["engine"] == "raghava":
                job["message"] = "Starting the Raghava engine"
            code, tail, built_by = run_build(job, spec, spec_path, on_line)
        log_name = "blender_log.txt" if built_by == "blender" else "engine_log.txt"
        with open(os.path.join(job_dir, log_name), "w", encoding="utf-8") as f:
            f.write("\n".join(tail))
        report_path = os.path.join(job_dir, spec["file_base"] + "_report.json")
        if not os.path.isfile(report_path):
            raise RuntimeError("%s exited (code %s) without a report. See %s." % ("Blender" if built_by == "blender" else "The Raghava engine", code, log_name))
        with open(report_path, encoding="utf-8") as f:
            report = json.load(f)
        report["built_by"] = built_by
        job["report"] = report
        job["folder"] = job_dir
        if not report.get("ok"):
            raise RuntimeError(report.get("error") or "Build failed")
        try:      # the safety report, ready to hand to a client or an authority
            pdf_name = spec["file_base"] + "_safety_report.pdf"
            REPORT_PDF.build(os.path.join(job_dir, pdf_name), spec, report, show,
                             logo=os.path.join(WEB, "flybit-logo.png"), report_id="FD-" + job["id"])
            report["files"]["safety_report"] = pdf_name
        except Exception as ex:  # noqa: BLE001 - the show itself is exported
            report["warnings"].append("The safety report could not be written (%s)." % ex)
        job["status"] = "done"
        job["progress"] = 100
        job["message"] = "Show exported"
    except Exception as ex:  # noqa: BLE001 - shown to the user
        job["status"] = "error"
        job["message"] = str(ex)
    finally:
        EXPORTING.discard(job["id"])


PICK = {"folder": "", "lock": threading.Lock()}
PICK_SCRIPT = r"""
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Title = 'Choose a Skybrush .blend'
$dialog.Filter = 'Blender files (*.blend)|*.blend|All files (*.*)|*.*'
if ($env:FLYBIT_PICK_FOLDER -and (Test-Path -LiteralPath $env:FLYBIT_PICK_FOLDER)) { $dialog.InitialDirectory = $env:FLYBIT_PICK_FOLDER }
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true; $owner.ShowInTaskbar = $false; $owner.Opacity = 0
$owner.StartPosition = 'CenterScreen'; $owner.Size = New-Object System.Drawing.Size(1, 1)
$owner.Show(); $owner.Activate()
$picked = $dialog.ShowDialog($owner)
$owner.Close()
if ($picked -eq [System.Windows.Forms.DialogResult]::OK) {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  Write-Output ('PICKED ' + $dialog.FileName)
}
"""


def pick_blend():
    """Opens the Windows file window on this computer and returns the chosen
    .blend ('' when the window was closed without a choice). The composer runs
    on the computer the browser is on, so the window appears in front of it."""
    if sys.platform != "win32":
        raise ValueError("The file window is only there on Windows. Type the path of the .blend instead.")
    if not PICK["lock"].acquire(blocking=False):
        raise ValueError("The file window is already open. Look for it behind the browser.")
    try:
        env = dict(os.environ, FLYBIT_PICK_FOLDER=PICK["folder"] or os.path.join(os.path.expanduser("~"), "Desktop"))
        done = subprocess.run(["powershell", "-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-Command", PICK_SCRIPT],
                              capture_output=True, env=env, timeout=900, creationflags=0x08000000)
        for line in done.stdout.decode("utf-8", "replace").splitlines():
            if line.startswith("PICKED "):
                path = line[7:].strip()
                PICK["folder"] = os.path.dirname(path)
                return path
        return ""
    finally:
        PICK["lock"].release()


def import_job(job, blend_path, label):
    try:
        _SHAPE_CACHE.clear()
        job["message"] = "Reading formations from the .blend"
        os.makedirs(SHOWS, exist_ok=True)

        def on_line(line):
            if line.startswith("PROGRESS "):
                _tag, pct, message = line.split(" ", 2)
                job["progress"], job["message"] = int(pct), message

        code, tail = run_blender(job, [
            blend_path, "--python", os.path.join(ROOT, "blender", "extract_shapes.py"),
            "--", SHAPES, label, SHOWS,
        ], on_line)
        for line in tail:
            if line.startswith("EXTRACT_RESULT "):
                job["report"] = json.loads(line[len("EXTRACT_RESULT "):])
                job["status"], job["progress"] = "done", 100
                moving = len(job["report"].get("animated") or [])
                job["message"] = "Imported %d shapes" % len(job["report"]["shapes"]) + (
                    ", %d of them with their animation" % moving if moving else "")
                whole = job["report"].get("show") or {}
                if whole.get("scenes"):
                    job["message"] += ", and the show itself (%d scenes)" % len(whole["scenes"])
                return
        raise RuntimeError("No Skybrush formations could be read from that file.")
    except Exception as ex:  # noqa: BLE001
        job["status"] = "error"
        job["message"] = str(ex)


# where the satellite picture of a site comes from: {z} {x} {y} of a web map tile service
SITE_TILES = os.environ.get("FLYBIT_MAP_TILES") or "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
SITE_CREDIT = os.environ.get("FLYBIT_MAP_CREDIT") or "Imagery © Esri, Maxar, Earthstar Geographics"


def site_map(lat, lng, size_m=700.0):
    """A satellite picture of the ground around a place, north up, centred on
    it: downloaded once and kept with the venue pictures."""
    import io
    import urllib.request
    from concurrent.futures import ThreadPoolExecutor
    from PIL import Image
    if not (-84.0 <= lat <= 84.0 and -180.0 <= lng <= 180.0):
        raise ValueError("Those are not coordinates on Earth: latitude first, then longitude, like 23.0225, 72.5714.")
    size_m = max(200.0, min(2000.0, float(size_m)))
    last = None
    for z in (18, 17, 16):
        n = 2 ** z
        per_pixel = 156543.03392 * math.cos(math.radians(lat)) / n            # metres
        px = int(round(size_m / per_pixel))
        if px > 2600:
            continue
        cx = (lng + 180.0) / 360.0 * n * 256
        cy = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n * 256
        x0, y0 = int(round(cx - px / 2)), int(round(cy - px / 2))
        tiles = [(tx, ty) for tx in range(x0 // 256, (x0 + px - 1) // 256 + 1) for ty in range(y0 // 256, (y0 + px - 1) // 256 + 1)]

        def fetch(tile):
            url = SITE_TILES.format(z=z, x=tile[0] % n, y=tile[1])
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (map viewer)"})
            with urllib.request.urlopen(req, timeout=20) as res:
                return tile, Image.open(io.BytesIO(res.read())).convert("RGB")
        try:
            with ThreadPoolExecutor(8) as pool:
                got = list(pool.map(fetch, tiles))
        except Exception as ex:  # noqa: BLE001 - try a coarser level, then report
            last = ex
            continue
        sheet = Image.new("RGB", (px, px))
        for (tx, ty), img in got:
            sheet.paste(img, (tx * 256 - x0, ty * 256 - y0))
        blob = io.BytesIO()
        sheet.save(blob, "JPEG", quality=88)
        name = "site-map-%s.jpg" % hashlib.sha1(blob.getvalue()).hexdigest()[:10]
        os.makedirs(VENUES, exist_ok=True)
        with open(os.path.join(VENUES, name), "wb") as f:
            f.write(blob.getvalue())
        return {"file": name, "width": round(px * per_pixel, 1), "credit": SITE_CREDIT}
    raise ValueError("The satellite picture could not be downloaded (%s). Check the internet connection of this computer, or choose a map picture yourself." % (last or "no answer"))


def model_job(job, path, action):
    """Blender follows a few thousand points of an animated 3D model through its motion."""
    try:
        folder = os.path.join(MODELS, "_tracks")
        os.makedirs(folder, exist_ok=True)
        for old in sorted(glob.glob(os.path.join(folder, "*.bin")), key=os.path.getmtime)[:-6]:      # keep the last few
            for stale in (old, old[:-4] + ".json", old[:-4] + "_spec.json"):
                if os.path.isfile(stale):
                    os.remove(stale)
        out = os.path.join(folder, job["id"])
        with open(out + "_spec.json", "w", encoding="utf-8") as f:
            json.dump({"model": path, "out": out, "action": action, "candidates": 3000, "max_frames": 240, "rate": 12}, f)

        def on_line(line):
            if line.startswith("PROGRESS "):
                _tag, pct, message = line.split(" ", 2)
                job["progress"], job["message"] = int(pct), message

        job["message"] = "Opening the model in Blender"
        _code, tail = run_blender(job, ["--disable-autoexec", "--python", os.path.join(ROOT, "blender", "model_tracks.py"), "--", out + "_spec.json"], on_line)
        for line in tail:
            if line.startswith("MODEL_RESULT "):
                result = json.loads(line[len("MODEL_RESULT "):])
                if not result.get("ok"):
                    raise RuntimeError(result.get("error") or "The model could not be read.")
                job["report"] = result
                job["status"], job["progress"], job["message"] = "done", 100, "Model read"
                return
        raise RuntimeError("Blender could not read this model.")
    except Exception as ex:  # noqa: BLE001
        job["status"] = "error"
        job["message"] = str(ex)


# --------------------------------------------------------------------------
# planning in the background: real flight times while the artist works
# --------------------------------------------------------------------------

PLAN = {"cache": {}, "lock": threading.Lock(), "running": None}


def plan_key(spec):
    """Everything the movement of a show depends on, and nothing else."""
    core = {k: spec.get(k) for k in ("drone_count", "fps", "limits", "takeoff", "landing", "fence", "planner", "engine")}
    core["scenes"] = [[sc["name"], sc["points"], sc.get("anim"), sc["hold"], sc["extra_transition"], sc.get("intro"), sc.get("travel")] for sc in spec["scenes"]]
    return hashlib.sha1(json.dumps(core, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()


def plan_spec(show):
    show = dict(show)
    show["export"] = {"plan_only": True}
    show["music_react"] = None
    folder = os.path.join(EXPORTS, "_plan")
    os.makedirs(folder, exist_ok=True)
    spec = build_spec(show, folder)
    return spec, plan_key(spec)


def plan_job(job, spec, key):
    """Runs the planning of a full export (Skybrush in Blender: takeoff, every
    transition, return, landing) and the flight check, without lights or files."""
    paths = []
    try:
        while EXPORTING and not job.get("cancelled"):       # an export is building: planning waits for it
            job["message"] = "Waiting for the export to finish"
            time.sleep(1.0)
        with PLAN["lock"]:
            if job.get("cancelled"):
                raise RuntimeError("superseded")
            PLAN["running"] = job
            spec["file_base"] = "plan_" + job["id"]
            spec_path = os.path.join(spec["out_dir"], spec["file_base"] + "_spec.json")
            report_path = os.path.join(spec["out_dir"], spec["file_base"] + "_report.json")
            paths = [spec_path, report_path]
            with open(spec_path, "w", encoding="utf-8") as f:
                json.dump(spec, f)

            def on_line(line):
                if line.startswith("PROGRESS "):
                    _tag, pct, message = line.split(" ", 2)
                    job["progress"], job["message"] = int(pct), message

            _code, _tail, built_by = run_build(job, spec, spec_path, on_line)
            paths.append(os.path.join(spec["out_dir"], spec["file_base"] + "_engine_log.txt"))
            if job.get("cancelled"):
                raise RuntimeError("superseded")
            if not os.path.isfile(report_path):
                raise RuntimeError("Blender could not plan the show." if built_by == "blender" else "The Raghava engine could not plan the show.")
            with open(report_path, encoding="utf-8") as f:
                report = json.load(f)
            if not report.get("ok"):
                raise RuntimeError(report.get("error") or "Planning failed")
            report["built_by"] = built_by
            report.pop("series", None)
            if len(PLAN["cache"]) > 40:
                PLAN["cache"].clear()
            PLAN["cache"][key] = report
            job["report"], job["status"], job["progress"], job["message"] = report, "done", 100, "Planned"
    except Exception as ex:  # noqa: BLE001
        job["status"], job["message"] = "error", str(ex)
    finally:
        if PLAN["running"] is job:
            PLAN["running"] = None
        for path in paths:
            try:
                os.remove(path)
            except OSError:
                pass


def start_plan(show):
    spec, key = plan_spec(show)
    if key in PLAN["cache"]:
        return {"report": PLAN["cache"][key]}
    # a newer version of the show replaces whatever is still being planned
    for old in list(JOBS.values()):
        if old.get("plan") and old["status"] == "running":
            if old.get("key") == key:
                return {"job": old["id"]}
            old["cancelled"] = True
            proc = PROCS.get(old["id"])
            if proc:
                try:
                    proc.kill()
                except OSError:
                    pass
    job = {"id": "p" + uuid.uuid4().hex[:10], "status": "running", "progress": 0, "message": "Starting Blender",
           "report": None, "plan": True, "key": key}
    JOBS[job["id"]] = job
    for stale in [k for k, v in JOBS.items() if v.get("plan") and v["status"] != "running"][:-20]:
        JOBS.pop(stale, None)
    threading.Thread(target=plan_job, args=(job, spec, key), daemon=True).start()
    return {"job": job["id"]}


def start_job(target, *args):
    # Short ids keep Windows paths under the 260 character limit Blender has
    job = {"id": time.strftime("%m%d-%H%M%S"), "status": "running",
           "progress": 0, "message": "Starting Blender", "report": None}
    JOBS[job["id"]] = job
    threading.Thread(target=target, args=(job,) + args, daemon=True).start()
    return job


# --------------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------------

MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml",
        ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".pdf": "application/pdf",
        ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".flac": "audio/flac", ".aac": "audio/aac"}


class Handler(BaseHTTPRequestHandler):
    server_version = "FlybitComposer/1.0"

    def log_message(self, fmt, *args):  # quiet
        pass

    def send_json(self, data, status=200):
        body = json.dumps(data, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path, download=False):
        if not os.path.isfile(path):
            return self.send_json({"error": "Not found"}, 404)
        ext = os.path.splitext(path)[1].lower()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(ext, "application/octet-stream"))
        self.send_header("Content-Length", str(os.path.getsize(path)))
        self.send_header("Cache-Control", "no-store")
        if download:
            self.send_header("Content-Disposition", 'attachment; filename="%s"' % os.path.basename(path))
        self.end_headers()
        with open(path, "rb") as f:
            while chunk := f.read(1 << 16):
                self.wfile.write(chunk)

    def body(self):
        length = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(length) or b"{}")

    def do_GET(self):
        url = urlparse(self.path)
        path = unquote(url.path)
        if path.startswith(("/r/", "/r-static/")):          # a client's review link
            return REVIEW.handle(self, "GET")
        query = parse_qs(url.query)
        try:
            if path == "/api/library":
                counts = drone_counts()
                count = int(query.get("count", [counts[0] if counts else 100])[0])
                return self.send_json({
                    "drone_counts": counts, "count": count, "shapes": list_shapes(count),
                    "effects": FX.registry_as_json(), "palettes": PALETTES, "profile": CFG["profile"],
                    "takeoff_styles": TS.catalogue(), "takeoff_spacing": TS.DEFAULT_SPACING,
                    "engine": {k: v for k, v in engine_state().items() if k != "python"},
                })
            if path == "/api/takeoff-forms":
                # every style at this fleet size, for the style gallery
                count = int(query.get("count", [100])[0])
                spacing = max(float(query.get("spacing", [TS.DEFAULT_SPACING])[0]), 1.0)
                top = float(query.get("top", [135.0])[0])
                centre = float(query.get("altitude", [stage()["centre_altitude"]])[0])
                return self.send_json({"count": count, "spacing": spacing, "forms": {
                    st["id"]: [{k: form[k] for k in ("name", "points", "min_spacing", "size")}
                               for form in TS.generate(st["id"], count, spacing=spacing, top=top, centre=centre, tilt=stage()["tilt_deg"])]
                    for st in TS.STYLES}})
            if path == "/api/clip":
                shape_id = query.get("id", [""])[0]
                if shape_id not in _CLIPS:
                    list_shapes(int(shape_id.split("/")[0]) if shape_id.split("/")[0].isdigit() else None)
                if shape_id not in _CLIPS:
                    return self.send_json({"error": "That shape has no animation."}, 404)
                return self.send_json(_CLIPS[shape_id])
            if path == "/api/blender-show":
                data = blender_show(query.get("id", [""])[0])
                if not data:
                    return self.send_json({"error": "That imported show is not in the library any more. Import the .blend again."}, 404)
                return self.send_json(dict(data, scenes=[{k: v for k, v in sc.items() if k != "from_prev"} for sc in data["scenes"]]))
            if path.startswith("/api/show-lights/"):
                # colours of an imported show: a picture, one row per frame, one column per place
                parts = path.split("/")
                if len(parts) != 5 or not re.match(r"^[a-z0-9-]+$", parts[3]) or not re.match(r"^[a-z0-9-]+\.png$", parts[4]):
                    return self.send_json({"error": "Not found"}, 404)
                return self.send_file(os.path.join(SHOWS, parts[3], parts[4]))
            if path == "/api/fonts":
                return self.send_json({"fonts": system_fonts()})
            if path.startswith("/api/music/"):
                return self.send_file(os.path.join(MUSIC, os.path.basename(path)))
            if path.startswith("/api/model-data/"):
                # the point tracks Blender read from a model, as raw numbers
                name = os.path.basename(path)
                if not re.match(r"^[a-z0-9-]+\.bin$", name):
                    return self.send_json({"error": "Not found"}, 404)
                return self.send_file(os.path.join(MODELS, "_tracks", name))
            if path.startswith("/api/venue/"):
                return self.send_file(os.path.join(VENUES, os.path.basename(path)))
            if path == "/api/shares":
                return self.send_json({"shares": REVIEW.all_shares(), "network": REVIEW.network_state()})
            if path.startswith("/api/jobs/"):
                job = JOBS.get(path.split("/")[3])
                if not job:
                    return self.send_json({"error": "Unknown job"}, 404)
                return self.send_json({k: v for k, v in job.items() if k not in ("pid", "key")})
            if path.startswith("/api/files/"):
                _a, _b, _c, job_id, name = path.split("/", 4)
                folder = os.path.join(EXPORTS, os.path.basename(job_id))
                return self.send_file(os.path.join(folder, os.path.basename(name)),
                                      download=not (name.endswith("_preview.json") or (name.endswith(".pdf") and "view" in query)))
            rel = "index.html" if path in ("/", "") else path.lstrip("/")
            full = os.path.normpath(os.path.join(WEB, rel))
            if not full.startswith(WEB):
                return self.send_json({"error": "Not found"}, 404)
            return self.send_file(full)
        except Exception as ex:  # noqa: BLE001
            return self.send_json({"error": str(ex)}, 400)

    def do_POST(self):
        path = urlparse(self.path).path
        if path.startswith("/r/"):
            return REVIEW.handle(self, "POST")
        try:
            if path == "/api/model":
                # an animated 3D model, sent as the raw file
                given = parse_qs(urlparse(self.path).query).get("name", ["model.glb"])[0]
                ext = os.path.splitext(given)[1].lower()
                if ext not in MODEL_TYPES:
                    raise ValueError("Use a GLB, FBX, Alembic (.abc), USD, OBJ or .blend file.")
                length = int(self.headers.get("Content-Length") or 0)
                if not 0 < length <= 400 * 1024 * 1024:
                    raise ValueError("The model file must be under 400 MB.")
                os.makedirs(MODELS, exist_ok=True)
                digest, tmp = hashlib.sha1(), os.path.join(MODELS, "_upload_%s.tmp" % uuid.uuid4().hex[:8])
                with open(tmp, "wb") as f:
                    remaining = length
                    while remaining > 0:
                        chunk = self.rfile.read(min(remaining, 1 << 16))
                        if not chunk:
                            break
                        f.write(chunk)
                        digest.update(chunk)
                        remaining -= len(chunk)
                name = "%s-%s%s" % (slugify(os.path.splitext(given)[0])[:40], digest.hexdigest()[:8], ext)
                os.replace(tmp, os.path.join(MODELS, name))
                return self.send_json({"file": name})
            if path == "/api/venue":
                # a photo or a map of the site, sent as the raw file
                given = parse_qs(urlparse(self.path).query).get("name", ["site.jpg"])[0]
                ext = os.path.splitext(given)[1].lower()
                if ext not in (".jpg", ".jpeg", ".png", ".webp"):
                    raise ValueError("Use a JPG, PNG or WebP picture.")
                length = int(self.headers.get("Content-Length") or 0)
                if not 0 < length <= 40 * 1024 * 1024:
                    raise ValueError("The picture must be under 40 MB.")
                blob = self.rfile.read(length)
                name = "%s-%s%s" % (slugify(os.path.splitext(given)[0])[:40], hashlib.sha1(blob).hexdigest()[:8], ext)
                os.makedirs(VENUES, exist_ok=True)
                with open(os.path.join(VENUES, name), "wb") as f:
                    f.write(blob)
                return self.send_json({"file": name})
            if path == "/api/screen-lights":
                # colours for the drones of a scene, sent as raw bytes
                given = parse_qs(urlparse(self.path).query)
                length = int(self.headers.get("Content-Length") or 0)
                if not 0 < length <= 90 * 1024 * 1024:
                    raise ValueError("That picture or video is too long for one scene. Shorten the hold.")
                body = b""
                while len(body) < length:
                    part = self.rfile.read(min(length - len(body), 1 << 20))
                    if not part:
                        break
                    body += part
                return self.send_json({"file": save_screen(body, int(given.get("w", ["0"])[0]), int(given.get("h", ["0"])[0]))})
            if path == "/api/music":
                # the soundtrack, sent as the raw file
                name = slugify(os.path.splitext(parse_qs(urlparse(self.path).query).get("name", ["track"])[0])[0])[:50]
                ext = os.path.splitext(parse_qs(urlparse(self.path).query).get("name", ["track.mp3"])[0])[1].lower()
                if ext not in (".mp3", ".wav", ".ogg", ".m4a", ".flac", ".aac"):
                    raise ValueError("Use an MP3, WAV, OGG, M4A, FLAC or AAC file.")
                length = int(self.headers.get("Content-Length") or 0)
                if not 0 < length <= 80 * 1024 * 1024:
                    raise ValueError("The music file must be under 80 MB.")
                os.makedirs(MUSIC, exist_ok=True)
                with open(os.path.join(MUSIC, name + ext), "wb") as f:
                    remaining = length
                    while remaining > 0:
                        chunk = self.rfile.read(min(remaining, 1 << 16))
                        if not chunk:
                            break
                        f.write(chunk)
                        remaining -= len(chunk)
                return self.send_json({"file": name + ext})
            data = self.body()
            if path == "/api/shape-groups":
                return self.send_json(save_groups(data))
            if path == "/api/preview":
                with MUSIC_LOCK:          # music looks read the soundtrack of this request
                    FX.MUSIC.update(clean_music(data.get("music")) or {"rate": 30.0, "start": 0.0, "level": (), "bass": (), "beats": ()})
                    return self.send_json(preview_effects(data))
            if path == "/api/export":
                build_spec(data, EXPORTS)  # validate before starting Blender
                return self.send_json({"job": start_job(export_job, data)["id"]})
            if path == "/api/shapes":
                return self.send_json(save_shape(data))
            if path == "/api/site-map":
                return self.send_json(site_map(float(data.get("lat")), float(data.get("lng")), float(data.get("size") or 700)))
            if path == "/api/model-tracks":
                model = os.path.join(MODELS, os.path.basename(str(data.get("file") or "")))
                if not os.path.isfile(model) or os.path.splitext(model)[1].lower() not in MODEL_TYPES:
                    raise ValueError("That model was not found. Choose the file again.")
                return self.send_json({"job": start_job(model_job, model, str(data.get("action") or "")[:120])["id"]})
            if path == "/api/share":
                return self.send_json(REVIEW.create(data, EXPORTS, MUSIC, VENUES))
            if path == "/api/share/reply":
                return self.send_json(REVIEW.public(REVIEW.add_comment(data.get("token"), data.get("name") or "Studio", data.get("text"), data.get("t"), who="studio")))
            if path == "/api/share/seen":
                with REVIEW.LOCK:
                    meta = REVIEW.load(data.get("token"))
                    meta["studio_seen"] = sum(1 for c in meta["comments"] if c["who"] == "client")
                    REVIEW.store(meta)
                return self.send_json(REVIEW.public(meta))
            if path == "/api/share/delete":
                REVIEW.remove(data.get("token"))
                return self.send_json({"ok": True})
            if path == "/api/share/network":
                cfg = REVIEW.settings()
                if "public_url" in data:
                    cfg["public_url"] = str(data.get("public_url") or "").strip()[:200]
                if "on" in data:
                    cfg["network"] = bool(data["on"])
                    REVIEW.set_network(cfg["network"], int(CFG["port"]) + 1, "127.0.0.1" if data.get("local_only") else "0.0.0.0")
                REVIEW.save_settings(cfg)
                return self.send_json({"network": REVIEW.network_state(), "shares": REVIEW.all_shares()})
            if path == "/api/respace":
                return self.send_json(respace_options(data))
            if path == "/api/plan":
                return self.send_json(start_plan(data))
            if path == "/api/screen-shape":
                return self.send_json(screen_shape(data))
            if path == "/api/pick-blend":
                if self.client_address[0] not in ("127.0.0.1", "::1", "::ffff:127.0.0.1"):
                    raise ValueError("The file window opens only on the computer the composer runs on. Type the path of the .blend instead.")
                return self.send_json({"path": pick_blend()})
            if path == "/api/import-blend":
                blend = data.get("path", "").strip().strip('"')
                if not (blend.lower().endswith(".blend") and os.path.isfile(blend)):
                    raise ValueError("That .blend file was not found on this computer.")
                label = data.get("label") or os.path.splitext(os.path.basename(blend))[0]
                return self.send_json({"job": start_job(import_job, blend, label)["id"]})
            if path == "/api/open-folder":
                job = JOBS.get(data.get("job"))
                if job and job.get("folder") and sys.platform == "win32":
                    os.startfile(job["folder"])  # noqa: S606 - local convenience
                return self.send_json({"ok": True})
            return self.send_json({"error": "Not found"}, 404)
        except Exception as ex:  # noqa: BLE001
            return self.send_json({"error": str(ex)}, 400)


def main():
    os.makedirs(EXPORTS, exist_ok=True)
    longest = len(os.path.join(EXPORTS, "0000-000000", "x" * 40 + "_composer.json"))
    if sys.platform == "win32" and longest > 255:
        print("WARNING: this folder's path is very long (%d characters). Windows limits paths to 260; "
              "move Flybit Composer to a short path such as C:\\FlybitComposer or use short show names." % longest, flush=True)
    if len(sys.argv) > 2 and sys.argv[1] == "--build":
        # Command line build for testing: python server.py --build show.json
        with open(sys.argv[2], encoding="utf-8") as f:
            show = json.load(f)
        job = {"id": "cli-" + time.strftime("%H%M%S"), "status": "running", "progress": 0, "message": "", "report": None}
        last = [None]

        def watch():
            while job["status"] == "running":
                if job["message"] != last[0]:
                    last[0] = job["message"]
                    print("%3d%% %s" % (job["progress"], job["message"]), flush=True)
                time.sleep(0.5)

        threading.Thread(target=watch, daemon=True).start()
        export_job(job, show)
        print(json.dumps({k: job[k] for k in ("status", "message", "report", "id")}, indent=1)[:6000])
        return
    REVIEW.NET["main_port"] = int(CFG["port"])
    if REVIEW.settings().get("network"):          # review links were open to the network when the composer last ran
        REVIEW.set_network(True, int(CFG["port"]) + 1)
    server = ThreadingHTTPServer(("127.0.0.1", int(CFG["port"])), Handler)
    print("Flybit Composer running at http://localhost:%s  (Blender: %s)" % (CFG["port"], CFG["blender"]), flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
