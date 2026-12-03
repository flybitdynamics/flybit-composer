"""Raghava lights - Flybit Composer.

The light effects of a show: which look plays when (`plan_effects`), the Python
file with the looks' own functions (`FxFile`), stored colours laid on the show's
frames (`bake_colour_table`), and - in the second half of this file - the engine
that works out the colour of every drone on every frame without Blender
(`render`).

Nothing here needs Blender. The Blender build (blender/build_show.py) plans its
light effects with the very same functions, so the two cannot drift apart.
"""

import math
import struct
import zlib

import numpy as np


def fail(message):
    raise RuntimeError(message)


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_to_rgb(value):
    value = value.lstrip("#")
    return [int(value[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]


def bounds_of(points):
    pts = np.asarray(points, dtype=float)
    lo = pts.min(axis=0)
    hi = pts.max(axis=0)
    c = (lo + hi) / 2.0
    r = float(np.sqrt(((pts - c) ** 2).sum(axis=1)).max())
    return {
        "lo": [round(float(v), 3) for v in lo],
        "hi": [round(float(v), 3) for v in hi],
        "c": [round(float(v), 3) for v in c],
        "r": round(max(r, 0.5), 3),
    }


def read_png(path):
    """A picture written by extract_shapes.py: rows are frames, columns are
    places of a formation. Returns uint8 [rows, columns, 3]."""
    with open(path, "rb") as f:
        data = f.read()
    pos, parts, w, h = 8, [], 0, 0
    while pos + 8 <= len(data):
        n, tag = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + n]
        pos += 12 + n
        if tag == b"IHDR":
            w, h = struct.unpack(">II", body[:8])
        elif tag == b"IDAT":
            parts.append(body)
    rows = np.frombuffer(zlib.decompress(b"".join(parts)), dtype=np.uint8).reshape(h, 1 + w * 3)
    if (rows[:, 0] == 0).all():          # rows stored as they are (pictures and videos played on the drones)
        return rows[:, 1:].reshape(h, w, 3).copy()
    if not (rows[:, 0] == 2).all():
        fail("A colour picture of the show cannot be read: %s" % os.path.basename(path))
    return np.cumsum(rows[:, 1:].reshape(h, w, 3), axis=0, dtype=np.uint8)


def places_of(drone_pos, points):
    """Which place of a formation every drone stands on (its nearest point), or
    None when the drones are not on the points one to one."""
    d = np.asarray(drone_pos, dtype=np.float32)
    m = np.asarray(points, dtype=np.float32)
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


def bake_colour_table(scenes, holds, place, count, fps, show_end, warnings):
    """Stored colours (a show imported from Blender, a picture or a video on the drones) laid on this
    show's own frames. The colours are stored per place of a formation; `place[i]` says on which
    place of scene i every drone stands. Returns (uint8 [frame, drone, rgba] with alpha 0 where no
    stored colours play, or None when no scene uses them; the number of scenes that use them)."""
    if not any(sc.get("baked") for sc in scenes):
        return None, 0
    table = np.zeros((show_end + 2, count, 4), dtype=np.uint8)
    used = 0

    def rows_from_start(first, frames, height, rate):
        return np.clip(np.rint((frames - first) * rate / fps).astype(np.int64), 0, height - 1)

    def rows_to_end(last, frames, height, rate):
        return np.clip(height - 1 - np.rint((last - frames) * rate / fps).astype(np.int64), 0, height - 1)

    for i, sc in enumerate(scenes):
        b = sc.get("baked")
        if not b:
            continue
        if place[i] is None:
            warnings.append("The Blender colours of '%s' could not be placed on the drones; its composer looks are used." % sc["name"])
            continue
        rate = float(b.get("fps") or fps)
        a, e = holds[i]
        if b.get("hold"):
            img = read_png(b["hold"])
            if img.shape[1] == count:
                f = np.arange(a, e + 1)
                own = float(b.get("hold_fps") or rate)
                if b.get("hold_loop"):        # a video shorter than the hold starts again
                    at = np.rint((f - a) * own / fps).astype(np.int64) % len(img)
                else:
                    at = rows_from_start(a, f, len(img), own)
                table[a:e + 1, :, :3] = img[at][:, place[i]]
                table[a:e + 1, :, 3] = 255
                used += 1
        before = holds[i - 1][1] if i else 0
        if i and b.get("travel") and a - before > 1:
            img = read_png(b["travel"])
            if img.shape[1] == count:
                f = np.arange(before + 1, a)
                rows = rows_to_end(a, f, len(img), rate)
                arriving = img[rows][:, place[i]].astype(np.float32)
                links = b.get("from_prev")
                if links and len(links) == count and place[i - 1] is not None:
                    # leaving, a drone wears what the drone on its old place wore in Blender;
                    # arriving, what the drone on its new place wore. The same thing whenever
                    # Skybrush pairs the two formations as it did in the imported file.
                    leaving = img[rows][:, np.asarray(links, dtype=np.int64)[place[i - 1]]].astype(np.float32)
                    w = ((f - before) / float(a - before)).astype(np.float32)[:, None, None]
                    arriving = leaving * (1.0 - w) + arriving * w
                table[before + 1:a, :, :3] = np.rint(arriving).astype(np.uint8)
                table[before + 1:a, :, 3] = 255
        if b.get("lead_in") and a > 1:
            img = read_png(b["lead_in"])
            if img.shape[1] == count:
                f = np.arange(1, a)
                table[1:a, :, :3] = img[rows_to_end(a, f, len(img), rate)][:, place[i]]
                table[1:a, :, 3] = 255
        if b.get("lead_out") and show_end > e:
            img = read_png(b["lead_out"])
            if img.shape[1] == count:
                f = np.arange(e + 1, show_end + 1)
                table[e + 1:show_end + 1, :, :3] = img[rows_from_start(e, f, len(img), rate)][:, place[i]]
                table[e + 1:show_end + 1, :, 3] = 255
    return (table if used else None), used




BLEND_MODES = ("NORMAL", "SCREEN", "LIGHTEN", "MULTIPLY")
GROUP_EDGE = 0.004   # ramp position where a paint group's own colours begin (0 = transparent)


class FxFile:
    """Collects the 6-argument wrappers Skybrush needs, one per used effect."""

    def __init__(self, library_path, registry):
        with open(library_path, encoding="utf-8") as f:
            self.source = f.read()
        self.defaults = {
            e["id"]: {p["key"]: p["default"] for p in e["params"]} for e in registry
        }
        self.wrappers = []
        self.tables = {}
        self.music = None

    def table(self, name, points):
        """Home positions of the drones of a shape. Looks of an animated shape
        are worked out at these, so the colours travel with the shape."""
        self.tables[name] = "%s = %r" % (name, tuple(tuple(round(float(c), 3) for c in p) for p in points))
        return name

    def add(self, effect_id, params, geometry, frame_start, fps, members=None, table=None):
        if effect_id not in self.defaults:
            fail("Unknown light effect: %s" % effect_id)
        P = dict(self.defaults[effect_id])
        P.update({k: v for k, v in (params or {}).items() if k in P})
        P.update(geometry)
        P["f0"] = int(frame_start)
        P["fps"] = int(fps)
        P["t0"] = round((int(frame_start) - 1) / float(fps), 4)      # show time at which this effect starts
        name = "fx_%03d_%s" % (len(self.wrappers) + 1, effect_id)
        where = "position"
        if table:
            where = "(%s[formation_index] if formation_index is not None and formation_index < len(%s) else position)" % (table, table)
        if members is not None:
            # A paint group: only these drones of the formation wear the look.
            # Everyone else gets 0, where the colour ramp is fully transparent,
            # so whatever lies underneath shows through.
            self.wrappers.append(
                "_P_%s = %r\n_G_%s = frozenset(%r)\n\n\n"
                "def %s(frame, time_fraction, drone_index, formation_index, position, drone_count):\n"
                "    if formation_index is None or formation_index not in _G_%s:\n"
                "        return 0.0\n"
                "    return %r + %r * _clamp(%s(frame, time_fraction, drone_index, formation_index, %s, drone_count, _P_%s))\n"
                % (name, P, name, sorted(int(m) for m in members), name, name, GROUP_EDGE, 1.0 - GROUP_EDGE, effect_id, where, name)
            )
            # the same look for the whole fleet in one call (used by the composer's own export, see quick_light_outputs):
            # only the drones of the group are worked out, the others get the 0 they get above
            self.wrappers.append(
                "def %s__all(frame, time_fraction, positions, mapping, out):\n"
                "    out[:] = 0.0\n"
                "    if mapping is None:\n"
                "        return\n"
                "    drone_count = len(out)\n"
                "    for drone_index in range(drone_count):\n"
                "        formation_index = mapping[drone_index]\n"
                "        if formation_index is not None and formation_index in _G_%s:\n"
                "            position = positions[drone_index]\n"
                "            out[drone_index] = %r + %r * _clamp(%s(frame, time_fraction, drone_index, formation_index, %s, drone_count, _P_%s))\n"
                % (name, name, GROUP_EDGE, 1.0 - GROUP_EDGE, effect_id, where, name)
            )
            return name
        self.wrappers.append(
            "_P_%s = %r\n\n\n"
            "def %s(frame, time_fraction, drone_index, formation_index, position, drone_count):\n"
            "    return _clamp(%s(frame, time_fraction, drone_index, formation_index, %s, drone_count, _P_%s))\n"
            % (name, P, name, effect_id, where, name)
        )
        self.wrappers.append(
            "def %s__all(frame, time_fraction, positions, mapping, out):\n"
            "    drone_count = len(out)\n"
            "    for drone_index in range(drone_count):\n"
            "        formation_index = mapping[drone_index] if mapping is not None else None\n"
            "        position = positions[drone_index]\n"
            "        out[drone_index] = _clamp(%s(frame, time_fraction, drone_index, formation_index, %s, drone_count, _P_%s))\n"
            % (name, effect_id, where, name)
        )
        return name

    def text(self):
        """The whole fx file: the effects library, then one wrapper per light effect of this show."""
        parts = []
        parts.append(self.source)
        parts.append("\n\n# " + "-" * 74 + "\n")
        parts.append("# Generated by Flybit Composer: one wrapper per light effect of this show.\n")
        parts.append("# " + "-" * 74 + "\n\n")
        if self.music:
            parts.append("# The soundtrack as the composer measured it: loudness and bass (0..255) %g times a second, and the beats.\n" % self.music["rate"])
            parts.append("MUSIC.update(%r)\n\n\n" % ({"rate": float(self.music["rate"]), "start": float(self.music.get("start", 0.0)),
                                                   "level": tuple(self.music["level"]), "bass": tuple(self.music["bass"]),
                                                   "beats": tuple(self.music["beats"])},))
        if self.tables:
            parts.append("\n".join(self.tables.values()) + "\n\n\n")
        parts.append("\n\n".join(self.wrappers))
        return "".join(parts)

    def write(self, path):
        with open(path, "w", encoding="utf-8") as f:
            f.write(self.text())


def colour_stops(colors):
    rgb = [hex_to_rgb(c) for c in (colors or ["#000000", "#ffffff"])]
    if len(rgb) == 1:
        rgb = [rgb[0], rgb[0]]
    return [(i / (len(rgb) - 1), c, 1.0) for i, c in enumerate(rgb)]


def plan_effects(spec, scenes, holds, grid_points, show_end, fps, fx, takeoff_frame=None):
    """The light effects of a show, in the order they lie on top of each other (the first is the
    lowest): which look plays from which frame to which, with which fades, colours and blend mode.
    `holds[i]` are the first and the last frame of scene i, `takeoff_frame` the frame the takeoff
    ends on (None without a takeoff into hover layers). Wrappers for the looks go into `fx`."""
    takeoff = spec["takeoff"]
    xf = int(round(float(spec.get("crossfade", 1.5)) * fps))
    grid_points = [list(p) for p in grid_points]
    planned = []

    def add_effect(name, start, end, layer, geometry, fade_in=0, fade_out=0, stops=None, members=None, table=None):
        start, end = int(start), int(end)
        if end <= start:
            return
        fn = None
        if members is not None:
            fn = fx.add(layer["effect"], layer.get("params"), geometry, start, fps, members=members, table=table)
            base = stops or colour_stops(layer.get("colors"))
            stops = [(0.0, base[0][1], 0.0)] + [(GROUP_EDGE + (1.0 - GROUP_EDGE) * pos, rgb, alpha) for pos, rgb, alpha in base]
        elif not (layer["effect"] == "solid" and not layer.get("params")):
            fn = fx.add(layer["effect"], layer.get("params"), geometry, start, fps, table=table)
        half = (end - start) // 2
        planned.append({
            "name": name, "start": start, "duration": end - start, "fn": fn,
            "fade_in": max(0, min(int(fade_in), half)),
            "fade_out": max(0, min(int(fade_out), half)),
            "stops": stops or colour_stops(layer.get("colors")),
            "blend": layer.get("blend") if layer.get("blend") in BLEND_MODES else "NORMAL",
        })

    geo = [bounds_of(sc.get("light_points") or sc["points"]) for sc in scenes]
    tables = [fx.table("_HOME_%d" % i, sc["light_points"]) if sc.get("anim") else None for i, sc in enumerate(scenes)]
    has_reveal = [bool(sc.get("reveal") and sc["reveal"].get("effect")) for sc in scenes]
    # a scene that wears stored colours (a picture, a video, an imported show) has them from its
    # first frame: the look of the flight into it fades away over them, it is not cut off
    fades_out = [has_reveal[i] or bool((sc.get("baked") or {}).get("hold")) for i, sc in enumerate(scenes)]

    # Looks that run while the drones are travelling
    def lead_out(i):
        """Frame where the travelling look after scene i starts."""
        return holds[i][1] - xf

    def lead_in(i):
        """Frame where the travelling look before scene i ends."""
        return holds[i][0] if has_reveal[i] else holds[i][0] + xf

    g = bounds_of(grid_points + scenes[0]["points"])
    lights_on = 1
    if takeoff.get("blackout") and takeoff_frame is not None:
        # Blackout lift-off: the fleet climbs into its hover layers unlit and the
        # lights come up as it leaves them, so the audience sees the drones
        # appear in the air and stream into the first formation.
        lights_on = max(1, takeoff_frame - fps)
    for k, look in enumerate(spec.get("takeoff_layers") or []):
        add_effect("Takeoff" if k == 0 else "Takeoff %d" % (k + 1), lights_on, lead_in(0), look, g,
                   fade_in=(2.0 if lights_on > 1 else float(look.get("fade_in", 1.0))) * fps, fade_out=xf if fades_out[0] else 0)
    for i in range(len(scenes) - 1):
        look = scenes[i + 1].get("transition")
        if look and look.get("effect"):
            g = bounds_of(scenes[i]["points"] + scenes[i + 1]["points"])
            add_effect("Transition %d" % (i + 1), lead_out(i), lead_in(i + 1), look, g,
                       fade_in=xf, fade_out=xf if fades_out[i + 1] else 0)
    g = bounds_of(grid_points + scenes[-1]["points"])
    for k, look in enumerate(spec.get("landing_layers") or []):
        add_effect("Landing" if k == 0 else "Landing %d" % (k + 1), lead_out(len(scenes) - 1), show_end, look, g,
                   fade_in=xf, fade_out=float(look.get("fade_out", 2.0)) * fps)

    # Looks of each scene, bottom layer first
    for i, sc in enumerate(scenes):
        start, end = holds[i]
        for k, layer in enumerate(sc.get("layers") or []):
            if not layer.get("effect"):
                continue
            label = sc["name"] if k == 0 else "%s %d" % (sc["name"], k + 1)
            add_effect(
                label, start, end, layer, geo[i],
                fade_in=0 if has_reveal[i] else float(layer.get("fade_in", 1.5)) * fps,
                fade_out=float(layer.get("fade_out", 1.5)) * fps, table=tables[i],
            )

    # Paint groups: looks worn by chosen drones of a shape only, above its looks
    for i, sc in enumerate(scenes):
        start, end = holds[i]
        for group in sc.get("groups") or []:
            home = sc.get("light_points") or sc["points"]
            ggeo = bounds_of([home[j] for j in group["indices"]])
            for k, layer in enumerate(group["layers"]):
                add_effect(
                    "%s - %s%s" % (sc["name"], group["name"], "" if k == 0 else " %d" % (k + 1)), start, end, layer, ggeo,
                    fade_in=0 if has_reveal[i] else float(layer.get("fade_in", 1.5)) * fps,
                    fade_out=float(layer.get("fade_out", 1.5)) * fps, members=group["indices"], table=tables[i],
                )

    # Reveal masks on top: opaque black where hidden, transparent where revealed
    for i, sc in enumerate(scenes):
        if not has_reveal[i]:
            continue
        start, end = holds[i]
        length = int(round(float(sc["reveal"].get("duration", 2.0)) * fps))
        length = max(2, min(length, end - start))
        add_effect(
            sc["name"] + " Reveal", start, start + length, sc["reveal"], geo[i],
            stops=[(0.0, [0, 0, 0], 1.0), (1.0, [0, 0, 0], 0.0)], table=tables[i],
        )
    return planned


# ---------------------------------------------------------------- the light engine
# What follows works out the colour of every drone on every frame without Blender, in the way
# Skybrush Studio's light effects do it:
#
#   start with white
#   for every light effect that plays on this frame, lowest first:
#       value  = the look's function for every drone (0..1), or 1 for a plain colour
#       colour = the effect's colour ramp at that value (red, green, blue and how solid it is)
#       colour is made less solid at the start and the end of the effect (fade in, fade out)
#       colour is laid over what is there, in the effect's blend mode
#   the result, in steps of 255, is the colour the drone shows
#
# The numbers are kept as 32-bit floats, as Blender keeps them, so that the result rounds the same way.

class Ramp:
    """A colour ramp: colours at positions between 0 and 1, blended evenly in between."""

    def __init__(self, stops):
        stops = sorted(stops, key=lambda s: s[0])
        self.pos = np.array([s[0] for s in stops], dtype=np.float32)
        self.rgba = np.array([[srgb_to_linear(c) for c in s[1]] + [s[2]] for s in stops], dtype=np.float32)

    def __call__(self, x):
        x = np.asarray(x, dtype=np.float32)
        n = len(self.pos)
        if n == 1:
            return np.broadcast_to(self.rgba[0], (len(x), 4)).copy()
        hi = np.clip(np.searchsorted(self.pos, x, side="right"), 1, n - 1)      # the first stop past x
        lo = hi - 1
        span = self.pos[hi] - self.pos[lo]
        f = np.where(span != 0, (x - self.pos[lo]) / np.where(span != 0, span, np.float32(1)), np.float32(0)).astype(np.float32)
        out = (np.float32(1) - f)[:, None] * self.rgba[lo] + f[:, None] * self.rgba[hi]
        out[x <= self.pos[0]] = self.rgba[0]
        out[x >= self.pos[-1]] = self.rgba[-1]
        return out.astype(np.float32)


def lay_over(source, backdrop, mode):
    """Lays the colours `source` over `backdrop` (both [n, 4] red green blue solid-ness), in place."""
    solid = source[:, 3]
    active = solid > 0
    if not active.any():
        return
    if mode == "NORMAL":
        whole = solid >= 1
        backdrop[whole] = source[whole]
        active &= ~whole
        if not active.any():
            return
    src, work = source[active], backdrop[active]
    a_src, a_back = src[:, 3], work[:, 3]
    a_over = np.where(a_back >= 1, np.float32(1), np.float32(1) - (np.float32(1) - a_src) * (np.float32(1) - a_back))
    a = np.where(a_back >= 1, a_src, a_src / a_over)[:, None]
    s_rgb, b_rgb = src[:, :3], work[:, :3]
    rest = (np.float32(1) - a) * b_rgb
    if mode == "NORMAL":
        work[:, :3] = a * s_rgb + rest
    elif mode == "MULTIPLY":
        work[:, :3] = a * s_rgb * b_rgb + rest
    elif mode == "SCREEN":
        work[:, :3] = a * (np.float32(1) - (np.float32(1) - b_rgb) * (np.float32(1) - s_rgb)) + rest
    elif mode == "LIGHTEN":
        work[:, :3] = a * np.maximum(b_rgb, s_rgb) + rest
    else:
        fail("Unknown blend mode: %s" % mode)
    work[:, 3] = a_over
    backdrop[active] = work


def fx_functions(fx):
    """The functions of the fx file, ready to call: the file is run here, not written."""
    space = {"__name__": "flybit_fx"}
    exec(compile(fx.text(), "<fx>", "exec"), space)
    return space


def render(planned, functions, frames, positions, mapping_at, show_end, fps, table=None, tell=None):
    """Colours of the drones: uint8 [frames, drones, 3].

    planned      the effects from plan_effects, lowest first
    functions    fx_functions(fx)
    frames       the frames wanted
    positions    [frames, drones, 3] where the drones are on those frames
    mapping_at   frame -> place of every drone in the formation that counts on that frame
    table        stored colours from bake_colour_table (or None)
    """
    positions = np.asarray(positions, dtype=np.float64)
    n = positions.shape[1]
    black = np.zeros((n, 4), dtype=np.float32)
    black[:, 3] = 1
    effects = []
    for item in planned:
        effects.append((item["start"], item["duration"], item["fade_in"], item["fade_out"], Ramp(item["stops"]), item["blend"],
                        functions[item["fn"] + "__all"] if item["fn"] else None))
    out = np.zeros((len(frames), n, 3), dtype=np.uint8)
    value = np.empty(n, dtype=np.float32)
    for fi, frame in enumerate(frames):
        frame = int(frame)
        back = np.ones((n, 4), dtype=np.float32)
        if 1 <= frame < 1 + show_end + fps:                    # "All Black": the lowest effect, the whole show long
            back[:] = black
        if table is not None and 1 <= frame < show_end + 2 and frame < len(table):
            stored = table[frame].astype(np.float32) / np.float32(255.0)
            lay_over(stored, back, "NORMAL")
        where, mapping = None, None
        for start, duration, fade_in, fade_out, ramp, mode, fn in effects:
            if not 0 <= frame - start < duration:
                continue
            strength = 1.0
            if fade_in > 0 and frame - start + 1 < fade_in:
                strength *= (frame - start + 1) / fade_in
            if fade_out > 0 and (start + duration - 1) - frame < fade_out:
                strength *= ((start + duration - 1) - frame) / fade_out
            strength = min(max(strength, 0.0), 1.0)
            if strength <= 0:
                continue
            if fn is None:
                colours = np.broadcast_to(ramp(np.ones(1, dtype=np.float32)), (n, 4)).copy()
            else:
                if where is None:
                    where = positions[fi].tolist()
                    mapping = mapping_at(frame)
                fn(frame, (frame - start) / max(duration - 1, 1), where, mapping, value)
                colours = ramp(value)
            colours[:, 3] *= np.float32(strength)
            lay_over(colours, back, mode)
        out[fi] = np.clip(np.rint(back[:, :3] * np.float32(255.0)), 0, 255).astype(np.uint8)
        if tell and fi % 100 == 0:
            tell(fi / len(frames))
    return out
