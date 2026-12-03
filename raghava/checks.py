"""Raghava flight check - Flybit Composer.

Measures a show from the places of its drones on a regular grid of frames: the closest any two
drones come (on the samples and between them), the speeds, the highest point, the flight area,
and the same per part of the show. It writes the warnings an export shows.

Nothing here needs Blender: the Blender build and the Raghava engine both measure with it.
"""

import numpy as np

# HOW THE CLOSEST DRONES ARE FOUND.  Measuring every drone against every other one is the plain way,
# and with 5000 drones it is 12 million pairs for every sample of the show. Two drones that are
# close are close along every direction, so the drones are sorted along the direction they are
# spread widest on, and only pairs that are near each other in that order are measured. The
# distance of a pair is worked out by the very same operations as before; only pairs that cannot
# be the closest are left out. The result is the same number, digit for digit.


def _sorted_along_widest(points):
    """(order, coordinate): the points in order along the axis they are spread widest on."""
    axis = int(np.argmax(points.max(axis=0) - points.min(axis=0)))
    order = np.argsort(points[:, axis], kind="stable")
    return order, points[order, axis]


def closest_two(points):
    """The smallest distance between any two of the points (at least two)."""
    order, along = _sorted_along_widest(points)
    p = points[order]
    best, best2 = np.inf, None
    for k in range(1, len(p)):                     # every point against the k-th point after it
        near = np.flatnonzero(along[k:] - along[:-k] <= best)
        if not len(near):
            break                                  # further on along the axis everything is further away than the best found
        d = p[near + k] - p[near]
        m2 = (d ** 2).sum(axis=1).min()
        if best2 is None or m2 < best2:
            best2, best = m2, np.sqrt(m2)
    return float(best)


def pairs_within(points, reach, at_most=250000):
    """Yields (i, j) index arrays, each pair once, that hold every two points within `reach` of each
    other - and some that are not: the caller measures them. In slices of about `at_most` pairs."""
    order, along = _sorted_along_widest(points)
    n = len(along)
    if not np.isfinite(reach):
        last = np.full(n, n, dtype=np.int64)
    else:                                          # a little further than `reach`, so that rounding cannot lose a pair
        last = np.searchsorted(along, along.astype(np.float64) + (float(reach) * 1.000001 + 1e-4), side="right")
    count = last - np.arange(n) - 1                # how many points after each one are within reach along the axis
    lo = 0
    while lo < n:
        hi, total = lo, 0
        while hi < n and (total == 0 or total + count[hi] <= at_most):
            total += int(count[hi])
            hi += 1
        if total:
            c = count[lo:hi]
            first = np.repeat(np.arange(lo, hi), c)
            start = np.repeat(np.cumsum(c) - c, c)
            second = first + 1 + (np.arange(total) - start)
            yield order[first], order[second]
        lo = hi


def flight_check(report, spec, pos, frames, fps, step, show_end, sample_fps, limits, board, scenes, scene_entries, launch_info, plans=None):
    """pos: [samples, drones, 3] the drones on `frames` (every `step`-th frame of the show).
    board: the parts of the show in order, each with .name, .frame_start and .frame_end.
    scene_entries: the names of those parts that are scenes of the composer, scenes: their specs.
    plans: the records of the Raghava transition planner, if it planned the flights.
    Fills report["check"], ["series"], ["launch"], ["raghava"] and ["warnings"]; returns the check."""
    dt = step / fps
    nav_alt = limits.get("min_nav_altitude", 2.5)
    min_dist, min_dist_frame = 1e9, 1
    frame_min = np.full(len(frames), np.inf)
    for fi in range(len(frames)):
        p = pos[fi]
        air = p[p[:, 2] >= nav_alt]
        if len(air) < 2:
            continue
        m = min(1e9, closest_two(air))
        frame_min[fi] = m
        if m < min_dist:
            min_dist, min_dist_frame = m, frames[fi]
    # ... and between two samples: from one sample to the next every drone is taken to fly a straight
    # line, and the closest approach of two straight flights is known exactly. A pair that passes
    # each other between two samples is found this way; looking at the samples alone would miss it.
    between = 0
    for fi in range(1, len(frames)):
        a, b = pos[fi - 1], pos[fi]
        up = (a[:, 2] >= nav_alt) & (b[:, 2] >= nav_alt)
        if up.sum() < 2:
            continue
        a, b = a[up], b[up]
        moved = float(np.sqrt(((b - a) ** 2).sum(axis=1)).max())
        if moved < 1e-4 or min(frame_min[fi - 1], frame_min[fi]) > limits["min_distance"] * 1.25 + 2.0 * moved:
            continue                # nobody moves, or everybody is too far apart for it to matter
        e = b - a
        m = np.inf
        # Only a closest approach below the closest distance already found on this sample changes
        # anything. A drone moves at most `moved` between the two samples, so two drones can come
        # that close only if they start within that distance plus twice `moved`. The exact closest
        # approach is worked out for those pairs alone (a centimetre is added for rounding).
        reach = np.float32(frame_min[fi] + 2.0 * moved + 0.01) if np.isfinite(frame_min[fi]) else np.float32(np.inf)
        for i, j in pairs_within(a, reach):
            r0 = a[i] - a[j]
            near = (r0 * r0).sum(axis=1) <= reach * reach
            if not near.any():
                continue
            r0 = r0[near]
            dd = e[i[near]] - e[j[near]]
            ee = (dd * dd).sum(axis=1)
            s = np.where(ee > 0, -(r0 * dd).sum(axis=1) / np.where(ee > 0, ee, 1.0), 0.0).clip(0.0, 1.0)
            q = r0 + dd * s[:, None]
            m = min(m, float((q * q).sum(axis=1).min()))
        m = float(np.sqrt(m))
        between += 1
        if m < frame_min[fi]:
            frame_min[fi] = m
        if m < min_dist:
            min_dist, min_dist_frame = m, frames[fi]
    vel = np.diff(pos, axis=0) / dt
    vxy = np.sqrt(vel[:, :, 0] ** 2 + vel[:, :, 1] ** 2)
    # Acceleration, measured the way the speed is: from the samples. Three samples in a row give the
    # change of speed around the middle one; `hard[k]` is the hardest any drone accelerates around
    # sample k + 1 (in any direction: speeding up, braking or turning).
    if len(pos) >= 3:
        hard = np.sqrt(((np.diff(vel, axis=0) / dt) ** 2).sum(axis=2)).max(axis=1)
    else:
        hard = np.zeros(0, dtype=np.float32)
    check = {
        "duration": round((show_end - 1) / fps, 1),
        "frames": show_end,
        "min_distance": round(min_dist, 2) if min_dist < 1e8 else None,
        "min_distance_time": round((min_dist_frame - 1) / fps, 1),
        "max_velocity_xy": round(float(vxy.max()), 2),
        "max_velocity_up": round(float(vel[:, :, 2].max()), 2),
        "max_velocity_down": round(float(-vel[:, :, 2].min()), 2),
        "max_altitude": round(float(pos[:, :, 2].max()), 1),
        "limits": limits,
    }
    check["max_acceleration"] = round(float(hard.max()), 2) if len(hard) else 0.0
    check["max_acceleration_time"] = round((frames[int(hard.argmax()) + 1] - 1) / fps, 1) if len(hard) else 0.0
    # closest approach in every part of the show: each flight and each hold
    segments, previous_end = [], 1
    farr = np.asarray(frames)
    for e in board:
        for label, a, b in (("to " + e.name, previous_end, e.frame_start), (e.name, e.frame_start, e.frame_end)):
            sel = frame_min[(farr >= a) & (farr <= b)]
            sel = sel[np.isfinite(sel)]
            if b > a and len(sel):
                segments.append({"name": label, "start": round((a - 1) / fps, 1), "end": round((b - 1) / fps, 1),
                                 "min_distance": round(float(sel.min()), 2)})
                # the top speeds and the hardest acceleration of this part: what tells the composer where a limit is passed
                moving = (farr[1:] > a) & (farr[1:] <= b)
                if moving.any():
                    segments[-1].update(max_velocity_xy=round(float(vxy[moving].max()), 2), max_velocity_up=round(max(0.0, float(vel[moving][:, :, 2].max())), 2),
                                        max_velocity_down=round(max(0.0, float(-vel[moving][:, :, 2].min())), 2))
                turning = (farr[1:-1] >= a) & (farr[1:-1] <= b) if len(hard) else np.zeros(0, dtype=bool)
                if turning.any():
                    segments[-1]["max_acceleration"] = round(float(hard[turning].max()), 2)
        previous_end = e.frame_end
    check["segments"] = segments
    check["sample_fps"] = sample_fps
    check["envelope"] = {"lo": [round(float(v), 1) for v in pos.min(axis=(0, 1))], "hi": [round(float(v), 1) for v in pos.max(axis=(0, 1))]}

    # the flight area: a box over the launch pad that no drone may leave
    fence = spec.get("fence")
    if fence:
        cx, cy = fence.get("centre", [0.0, 0.0])
        out = np.maximum(np.maximum(np.abs(pos[:, :, 0] - cx) - fence["depth"] / 2.0, np.abs(pos[:, :, 1] - cy) - fence["width"] / 2.0),
                         pos[:, :, 2] - fence["height"])
        worst = np.unravel_index(int(out.argmax()), out.shape)
        check["fence"] = {"width": fence["width"], "depth": fence["depth"], "height": fence["height"],
                          "outside": round(max(0.0, float(out.max())), 2), "margin": round(max(0.0, -float(out.max())), 2),
                          "time": round((frames[worst[0]] - 1) / fps, 1), "drones_outside": int((out.max(axis=0) > 0.05).sum())}

    # how the flight develops over time, for the charts of the safety report
    buckets = min(len(frames), 360)
    edges = np.linspace(0, len(frames), buckets + 1).astype(int)
    speed_xy = np.vstack([vxy, vxy[-1:]]).max(axis=1)
    speed_z = np.abs(np.vstack([vel[:, :, 2], vel[-1:, :, 2]])).max(axis=1)
    top = pos[:, :, 2].max(axis=1)
    accel = np.concatenate([hard[:1], hard, hard[-1:]]) if len(hard) else np.zeros(len(frames), dtype=np.float32)      # one number per sample
    series = {"t": [], "distance": [], "speed_xy": [], "speed_z": [], "altitude": [], "acceleration": []}
    for lo_i, hi_i in zip(edges[:-1], edges[1:]):
        if hi_i <= lo_i:
            continue
        d = frame_min[lo_i:hi_i]
        d = d[np.isfinite(d)]
        series["t"].append(round((frames[lo_i] - 1) / fps, 1))
        series["distance"].append(round(float(d.min()), 2) if len(d) else None)
        series["speed_xy"].append(round(float(speed_xy[lo_i:hi_i].max()), 2))
        series["speed_z"].append(round(float(speed_z[lo_i:hi_i].max()), 2))
        series["altitude"].append(round(float(top[lo_i:hi_i].max()), 1))
        series["acceleration"].append(round(float(accel[lo_i:hi_i].max()), 2))
    report["series"] = series
    first_hold = next(e.frame_start for e in board if e.name == scene_entries[0])
    rising = [fi for fi, f in enumerate(frames) if f <= first_hold]
    drift = 0.0
    if rising:
        low = (pos[rising, :, 2] > 0.3) & (pos[rising, :, 2] < nav_alt)
        side = np.sqrt(((pos[rising, :, :2] - pos[0, :, :2][None]) ** 2).sum(axis=2))
        if low.any():
            drift = float(side[low].max())
    check["takeoff_drift_below_nav"] = round(drift, 2)
    report["launch"] = launch_info
    check["between_samples"] = between
    report["check"] = check
    if plans is not None:
        report["raghava"] = plans
        for item in plans:
            if not item["enough"]:
                why = ("its flight time is taken from the Blender file, and such a flight is flown as it is: the formations are not opened for it"
                       if item.get("timed") else "the formations could not open far enough inside the altitude limits")
                report["warnings"].append("Raghava: the flight into %s comes within %.2f m (wanted %.2f m); %s." % (
                    item["name"], item["clearance"], item["wanted"], why))
        short = [item for item in plans if item.get("timed") and item["seconds"] > item["given_seconds"] * 1.02]
        for item in short[:6]:
            report["warnings"].append("The flight into %s takes %.1f s, as in the Blender file; inside your speed and acceleration limits it needs %.1f s. "
                                      "Switch off \"Flight time from Blender\" for that scene and it is planned inside the limits." % (
                                          item["name"], item["given_seconds"], item["seconds"]))
        if len(short) > 6:
            report["warnings"].append("%d more flights are shorter in the Blender file than your limits allow." % (len(short) - 6))
    tol = 1.05
    if check["min_distance"] is not None and check["min_distance"] < limits["min_distance"] / tol:
        report["warnings"].append("Drones come within %.2f m of each other at %.1f s (limit %.1f m)." % (
            check["min_distance"], check["min_distance_time"], limits["min_distance"]))
    def where_and_why(row, limit_words="The speed limits govern"):
        """Which part of the show a sample of the speed table belongs to, and what decides the speed there."""
        frame = frames[min(int(row) + 1, len(frames) - 1)]
        at = " at %.0f s" % ((frame - 1) / fps)
        before = 1
        for e in board:
            plain = e.name.replace(" (opens)", "").replace(" (gathers)", "")
            sc_ = scenes[scene_entries.index(plain)] if plain in scene_entries else None
            if before < frame < e.frame_start:
                if sc_ is not None and sc_.get("travel") is not None and scene_entries.index(plain) > 0:
                    return at + ", on the flight into %s. That flight takes %.1f s because its time is taken from the Blender file" % (plain, float(sc_["travel"]))
                if sc_ is None:
                    return at + ", on the way to %s, which Skybrush flies at its own fixed speed" % e.name.lower()
                return at + ", on the flight into %s" % plain
            if e.frame_start <= frame <= e.frame_end:
                if sc_ is not None and sc_.get("anim"):
                    return at + ", while %s holds: that is the shape's own animation, which plays as it was made. %s the flights between shapes, not an animation" % (plain, limit_words)
                return at + ", in %s" % plain
            before = e.frame_end
        return at

    if check["max_velocity_xy"] > limits["max_velocity_xy"] * tol:
        report["warnings"].append("Horizontal speed peaks at %.1f m/s (limit %.1f)%s." % (
            check["max_velocity_xy"], limits["max_velocity_xy"], where_and_why(vxy.max(axis=1).argmax())))
    if max(check["max_velocity_up"], check["max_velocity_down"]) > limits["max_velocity_z"] * tol:
        report["warnings"].append("Vertical speed peaks at %.1f m/s up / %.1f m/s down (limit %.1f)%s." % (
            check["max_velocity_up"], check["max_velocity_down"], limits["max_velocity_z"],
            where_and_why(np.abs(vel[:, :, 2]).max(axis=1).argmax())))
    if limits.get("max_acceleration") and check["max_acceleration"] > limits["max_acceleration"] * tol:
        report["warnings"].append("Acceleration peaks at %.1f m/s\u00b2 (limit %.1f)%s." % (
            check["max_acceleration"], limits["max_acceleration"], where_and_why(hard.argmax(), "The acceleration limit governs")))
    if check["max_altitude"] > limits["max_altitude"]:
        report["warnings"].append("Maximum altitude %.1f m is above the %.0f m limit." % (check["max_altitude"], limits["max_altitude"]))
    if check.get("fence") and check["fence"]["outside"] > 0.05:
        report["warnings"].append("%d drone%s leave the flight area by up to %.1f m (at %.1f s)." % (
            check["fence"]["drones_outside"], "" if check["fence"]["drones_outside"] == 1 else "s", check["fence"]["outside"], check["fence"]["time"]))
    return check
