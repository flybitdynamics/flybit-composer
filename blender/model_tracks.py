"""Flybit Composer - an animated 3D model as point tracks.

Run by the composer inside Blender:
    blender -b --disable-autoexec --python model_tracks.py -- spec.json

Opens a model file (glTF/GLB, FBX, Alembic, USD, OBJ or .blend), scatters a few
thousand candidate points evenly over its surface and follows every one of
them through the animation: each point is fixed to a spot on a triangle, so it
moves exactly as the model's skin does. The composer then chooses which of the
points become drones and makes their motion safe to fly.

Writes  <out>.bin   float32: positions [frames][points][3], then normals [points][3]
        <out>.json  what was read
Axes are the composer's: x away from the audience, y to the audience's left, z up.
"""

import json
import os
import sys

import bpy
import numpy as np


def progress(pct, message):
    print("PROGRESS %d %s" % (pct, message), flush=True)


def fail(message):
    print("MODEL_RESULT " + json.dumps({"ok": False, "error": message}), flush=True)
    sys.exit(0)


def open_model(path):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".blend":
        bpy.ops.wm.open_mainfile(filepath=path, use_scripts=False)
        return
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=path)
    elif ext == ".abc":
        bpy.ops.wm.alembic_import(filepath=path)
    elif ext in (".usd", ".usdz", ".usdc", ".usda"):
        bpy.ops.wm.usd_import(filepath=path)
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=path)
    else:
        fail("This kind of file cannot be read. Use GLB, FBX, Alembic, USD, OBJ or a .blend.")


def pick_action(name):
    """Plays the named animation on everything that has it (a file can hold several)."""
    if not name:
        return
    for obj in bpy.data.objects:
        data = obj.animation_data
        if not data:
            continue
        for action in bpy.data.actions:
            if action.name != name:
                continue
            try:
                data.action = action
                slots = getattr(action, "slots", None)
                if slots and len(slots) and hasattr(data, "action_slot"):
                    data.action_slot = slots[0]
                for track in data.nla_tracks:
                    track.mute = True
            except Exception:  # noqa: BLE001 - an action that does not fit this object
                pass


def animation_range(scene, ext):
    """First and last frame of the motion in the file."""
    lo, hi = None, None
    for obj in bpy.data.objects:
        data = obj.animation_data
        ranges = []
        if data and data.action:
            ranges.append(tuple(data.action.frame_range))
        if data:
            for track in data.nla_tracks:
                if not track.mute:
                    ranges.extend((s.frame_start, s.frame_end) for s in track.strips)
        key = getattr(getattr(obj, "data", None), "shape_keys", None)
        if key and key.animation_data and key.animation_data.action:
            ranges.append(tuple(key.animation_data.action.frame_range))
        for a, b in ranges:
            lo = a if lo is None else min(lo, a)
            hi = b if hi is None else max(hi, b)
    if lo is None or hi - lo < 0.5:
        if ext in (".abc", ".usd", ".usdz", ".usdc", ".usda", ".blend") and scene.frame_end - scene.frame_start >= 1:
            return float(scene.frame_start), float(scene.frame_end)
        return float(scene.frame_current), float(scene.frame_current)
    return float(lo), float(hi)


def mesh_objects(scene):
    # helper meshes an importer adds to draw bones are not part of the model
    helpers = set()
    for rig in bpy.data.objects:
        if rig.type == "ARMATURE" and rig.pose:
            helpers.update(pb.custom_shape for pb in rig.pose.bones if pb.custom_shape)
    out = []
    for obj in scene.objects:
        if obj.type == "MESH" and obj not in helpers and not obj.hide_render and not obj.hide_viewport and len(obj.data.polygons):
            out.append(obj)
    return out


def snapshot(objects, depsgraph, with_triangles=False):
    """World positions of every vertex of every object right now (and its triangles)."""
    verts, tris, offset = [], [], 0
    for obj in objects:
        ev = obj.evaluated_get(depsgraph)
        mesh = ev.to_mesh()
        n = len(mesh.vertices)
        co = np.empty(n * 3, dtype=np.float32)
        mesh.vertices.foreach_get("co", co)
        m = np.array(ev.matrix_world, dtype=np.float64)
        world = co.reshape(-1, 3).astype(np.float64) @ m[:3, :3].T + m[:3, 3]
        verts.append(world)
        if with_triangles:
            mesh.calc_loop_triangles()
            idx = np.empty(len(mesh.loop_triangles) * 3, dtype=np.int32)
            mesh.loop_triangles.foreach_get("vertices", idx)
            tris.append(idx.reshape(-1, 3) + offset)
        offset += n
        ev.to_mesh_clear()
    return (np.concatenate(verts), np.concatenate(tris) if with_triangles else None)


def main():
    spec_path = sys.argv[sys.argv.index("--") + 1]
    with open(spec_path, encoding="utf-8") as f:
        spec = json.load(f)
    path, out = spec["model"], spec["out"]
    ext = os.path.splitext(path)[1].lower()
    progress(5, "Opening the model")
    try:
        open_model(path)
    except Exception as ex:  # noqa: BLE001
        fail("Blender could not open this model: %s" % str(ex).strip()[:200])
    scene = bpy.context.scene
    actions = sorted(a.name for a in bpy.data.actions)
    pick_action(spec.get("action"))
    objects = mesh_objects(scene)
    if not objects:
        fail("This file has no mesh to place drones on. If it is an animation-only file, export the model together with its skin.")

    f0, f1 = animation_range(scene, ext)
    fps = scene.render.fps / max(scene.render.fps_base, 1e-6)
    duration = (f1 - f0) / fps
    animated = duration > 0.05
    count = 1 if not animated else int(min(int(spec.get("max_frames", 240)), max(2, round(duration * float(spec.get("rate", 12))) + 1)))

    progress(12, "Measuring the surface")
    scene.frame_set(int(f0), subframe=f0 - int(f0))
    depsgraph = bpy.context.evaluated_depsgraph_get()
    verts, tris = snapshot(objects, depsgraph, with_triangles=True)
    if len(tris) == 0:
        fail("This model has no faces to place drones on.")
    a, b, c = verts[tris[:, 0]], verts[tris[:, 1]], verts[tris[:, 2]]
    cross = np.cross(b - a, c - a)
    area = np.linalg.norm(cross, axis=1) / 2
    if not np.isfinite(area).all() or area.sum() <= 0:
        fail("The surface of this model could not be measured.")

    # candidate points, spread evenly over the surface: each is tied to one triangle
    rng = np.random.default_rng(7)
    K = int(spec.get("candidates", 3000))
    chosen = rng.choice(len(tris), size=K, p=area / area.sum())
    r1, r2 = np.sqrt(rng.random(K)), rng.random(K)
    w = np.stack([1 - r1, r1 * (1 - r2), r1 * r2], axis=1)
    tri = tris[chosen]
    normals = cross[chosen] / np.maximum(np.linalg.norm(cross[chosen], axis=1, keepdims=True), 1e-12)

    frames = np.empty((count, K, 3), dtype=np.float32)
    vertex_count = len(verts)
    for k in range(count):
        if k:
            t = f0 + (f1 - f0) * k / (count - 1)
            scene.frame_set(int(t), subframe=t - int(t))
            depsgraph = bpy.context.evaluated_depsgraph_get()
            verts, _ = snapshot(objects, depsgraph)
            if len(verts) != vertex_count:
                fail("The mesh of this model changes its number of points while it moves, so drones cannot follow it. "
                     "Bake it to an Alembic file (.abc) with a constant mesh, or remove the modifier that rebuilds it.")
        frames[k] = (verts[tri[:, 0]] * w[:, :1] + verts[tri[:, 1]] * w[:, 1:2] + verts[tri[:, 2]] * w[:, 2:3]).astype(np.float32)
        if k % 8 == 0:
            progress(15 + int(80 * k / max(1, count - 1)), "Following the motion, pose %d of %d" % (k + 1, count))

    if not np.isfinite(frames).all():
        fail("The motion of this model could not be followed (it produced invalid positions).")

    # Blender: a model faces -Y, Z up. Composer: the audience stands at -x, y to their left, z up.
    def to_stage(v):
        return np.stack([v[..., 1], -v[..., 0], v[..., 2]], axis=-1).astype(np.float32)

    frames, normals = to_stage(frames), to_stage(normals)
    lo, hi = frames.reshape(-1, 3).min(axis=0), frames.reshape(-1, 3).max(axis=0)
    if float((hi - lo).max()) < 1e-6:
        fail("This model has no size.")
    with open(out + ".bin", "wb") as f:
        f.write(frames.tobytes())
        f.write(normals.tobytes())
    info = {"ok": True, "points": K, "frames": count, "duration": round(duration, 4), "animated": animated, "fps": round(fps, 3),
            "lo": [float(v) for v in lo], "hi": [float(v) for v in hi], "actions": actions, "action": spec.get("action") or "",
            "objects": len(objects), "triangles": int(len(tris)), "vertices": int(vertex_count)}
    with open(out + ".json", "w", encoding="utf-8") as f:
        json.dump(info, f)
    progress(100, "Done")
    print("MODEL_RESULT " + json.dumps(info), flush=True)


try:
    main()
except SystemExit:
    raise
except Exception as ex:  # noqa: BLE001
    import traceback
    traceback.print_exc()
    fail("The model could not be read: %s" % str(ex).strip()[:200])
