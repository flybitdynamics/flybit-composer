"""Build small test shows for takeoff styles and print the flight check.

    python tools/test_takeoff.py <drone count> [style ...] [--jobs N] [--skyc]

Each build runs Blender + Skybrush headless like a real export. Without style
names every style is built, plus the classic takeoff for comparison.
"""
import json
import os
import sys
import threading

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import server  # noqa: E402

jobs = int(sys.argv[sys.argv.index("--jobs") + 1]) if "--jobs" in sys.argv else 4
argv = [a for i, a in enumerate(sys.argv) if not (i and sys.argv[i - 1] in ("--jobs", "--mode", "--gap", "--pad"))]
args = [a for a in argv[1:] if not a.startswith("--")]
count = int(args[0])
styles = args[1:] or ["classic"] + [s["id"] for s in server.TS.STYLES]
opt = lambda name, default: (sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default)
MODE, GAP, PAD = opt("--mode", "layers"), float(opt("--gap", 4)), float(opt("--pad", 0))
look = lambda e, c: {"effect": e, "params": {}, "colors": c}
results, lock, sem = {}, threading.Lock(), threading.Semaphore(jobs)


def run(style):
    with sem:
        show = {
            "name": "tk %d %s" % (count, style), "drone_count": count, "planner": "local",
            "takeoff_style": {"id": style, "hold": 4},
            "takeoff": dict({"mode": MODE, "salvo_gap": GAP}, **({"grid_spacing": PAD} if PAD else {})),
            "takeoff_layers": [look("altitude_bands", ["#000000", "#ffb400", "#ffffff"])],
            "takeoff_form_layers": (server.TS.BY_ID[style]["looks"] if style != "classic" else []),
            "landing_layers": [look("breathe", ["#000000", "#fff1d6"])],
            "scenes": [{"shape_id": "basic/%d/wall" % count, "name": "Wall", "hold": 4,
                        "layers": [look("gradient", ["#ff6a00", "#ffffff"])],
                        "transition": look("sparkle", ["#000000", "#ffb400"])}],
            "export": {} if "--skyc" in sys.argv else {"skip_skyc": True},
        }
        job = {"id": "tk-%d-%s-%s" % (count, style, MODE[:3]), "status": "running", "progress": 0, "message": "", "report": None}
        server.export_job(job, show)
        with lock:
            results[style] = job
            r = job.get("report") or {}
            c = r.get("check") or {}
            print("== %s: %s %s" % (style, job["status"], job["message"] if job["status"] != "done" else ""), flush=True)
            if c:
                print("   show %.0fs  build %.0fs  vxy %.1f  up %.2f  down %.2f  top %.0fm  closest %.2fm" % (
                    c["duration"], r.get("seconds", 0), c["max_velocity_xy"], c["max_velocity_up"],
                    c["max_velocity_down"], c["max_altitude"], c["min_distance"] or 0), flush=True)
                print("   launch %s  sideways drift below %.1f m altitude: %.2f m" % (
                    r.get("launch"), c["limits"].get("min_nav_altitude", 2.5), c.get("takeoff_drift_below_nav", 0)), flush=True)
                for seg in c.get("segments", []):
                    mark = "  <-- under limit" if seg["min_distance"] < c["limits"]["min_distance"] - 0.02 else ""
                    print("   %6.1f-%6.1fs  %-34s %.2f m%s" % (seg["start"], seg["end"], seg["name"], seg["min_distance"], mark), flush=True)


threads = [threading.Thread(target=run, args=(s,)) for s in styles]
for t in threads:
    t.start()
for t in threads:
    t.join()
bad = [s for s, j in results.items() if j["status"] != "done"]
print("DONE %d built, %d failed %s" % (len(results) - len(bad), len(bad), bad))
