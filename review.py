"""Flybit Composer - client review links.

A share is a frozen copy of one exported show (its flight preview, the venue
photo and map, the music) with a page where the client watches it, leaves
comments tied to moments of the show, and approves it or asks for changes.

The review page and its data are the only things a share link can reach:
`handle()` serves exactly these routes, to the composer's own server and to
the separate review-only server that can be opened to the network.
"""

import json
import os
import re
import secrets
import shutil
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, "web")
SHARES = os.path.join(ROOT, "shares")
SETTINGS = os.path.join(SHARES, "settings.json")

TOKEN = re.compile(r"^[A-Za-z0-9_-]{16,40}$")
LOCK = threading.RLock()
STATIC = {"review.js", "review.css", "skyview.js", "environments.js", "flybit-logo-light.png", "flybit-logo.png"}
MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
        ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
        ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".flac": "audio/flac", ".aac": "audio/aac"}
PICTURES = (".jpg", ".jpeg", ".png", ".webp")
VENUE_NUMBERS = {"fov": (20, 120), "horizon": (0, 1), "distance": (10, 2000), "side": (-1000, 1000), "eye": (0.5, 100), "pan": (-60, 60),
                 "night": (0, 1), "map_width": (10, 5000), "map_rot": (-360, 360), "map_x": (-2000, 2000), "map_y": (-2000, 2000), "map_strength": (0, 1)}
MAX_COMMENTS = 300
NET = {"server": None, "port": None, "bind": None}


# ------------------------------------------------------------------ storage

def _folder(token):
    if not TOKEN.match(token or ""):
        raise ValueError("Unknown link")
    return os.path.join(SHARES, token)


def load(token):
    path = os.path.join(_folder(token), "share.json")
    if not os.path.isfile(path):
        raise ValueError("This link does not exist any more.")
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def store(meta):
    path = os.path.join(_folder(meta["token"]), "share.json")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=1)
    os.replace(tmp, path)


def settings():
    try:
        with open(SETTINGS, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {"network": False, "public_url": ""}


def save_settings(data):
    os.makedirs(SHARES, exist_ok=True)
    with open(SETTINGS, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1)


def clean_venue(venue):
    out = {}
    for key, (lo, hi) in VENUE_NUMBERS.items():
        try:
            if (venue or {}).get(key) is not None:
                out[key] = max(lo, min(hi, float(venue[key])))
        except (TypeError, ValueError):
            pass
    venue = venue or {}
    name = re.compile(r"^[a-z]{2,20}$")
    if isinstance(venue.get("envs"), list):                      # the environment samples the client may switch between
        out["envs"] = [e for e in venue["envs"] if isinstance(e, str) and name.match(e)][:20]
    if isinstance(venue.get("backdrop"), str) and name.match(venue["backdrop"]):
        out["backdrop"] = venue["backdrop"]
    site = venue.get("site")
    if isinstance(site, dict):
        try:
            place = {k: round(float(site[k]), 6) for k in ("lat", "lng", "alat", "alng") if site.get(k) is not None}
            if "lat" in place and "lng" in place and -90 <= place["lat"] <= 90 and -180 <= place["lng"] <= 180:
                out["site"] = place
        except (TypeError, ValueError):
            pass
    if venue.get("map_credit"):
        out["map_credit"] = str(venue["map_credit"])[:120]
    return out


def create(data, exports, music_dir, venue_dir):
    """Freezes an exported show into a new share and returns it."""
    job_id = os.path.basename(str(data.get("job") or ""))
    preview = os.path.join(exports, job_id, os.path.basename(str(data.get("preview") or "")))
    if not job_id or not preview.endswith("_preview.json") or not os.path.isfile(preview):
        raise ValueError("Export the show first: the client sees the flight exactly as it was exported.")
    token = secrets.token_urlsafe(15)
    folder = _folder(token)
    os.makedirs(folder)
    try:
        shutil.copyfile(preview, os.path.join(folder, "flight.json"))
        venue_in = data.get("venue") or {}
        files = {}
        for key in ("photo", "map"):
            name = os.path.basename(str(venue_in.get(key) or ""))
            ext = os.path.splitext(name)[1].lower()
            if name and ext in PICTURES and os.path.isfile(os.path.join(venue_dir, name)):
                files[key] = key + ext
                shutil.copyfile(os.path.join(venue_dir, name), os.path.join(folder, files[key]))
        audio, copied, total = [], {}, 0
        for clip in (data.get("audio") or [])[:60]:
            name = os.path.basename(str(clip.get("file") or ""))
            ext = os.path.splitext(name)[1].lower()
            src = os.path.join(music_dir, name)
            if ext not in MIME or not ext.startswith(".") or not os.path.isfile(src):
                continue
            if name not in copied:
                total += os.path.getsize(src)
                if total > 300 * 1024 * 1024:
                    break
                copied[name] = "audio%d%s" % (len(copied), ext)
                shutil.copyfile(src, os.path.join(folder, copied[name]))
            audio.append({"file": copied[name], **{k: max(0.0, float(clip.get(k) or 0)) for k in ("start", "in", "len", "level", "fadeIn", "fadeOut")}})
        info = data.get("info") or {}
        fence = data.get("fence")
        meta = {
            "token": token, "job": job_id, "created": time.time(),
            "name": str(data.get("name") or "Drone show")[:80], "drones": int(data.get("drones") or 0),
            "duration": float(data.get("duration") or 0),
            "client": str(info.get("client") or "")[:80], "place": str(info.get("venue") or "")[:80], "show_date": str(info.get("show_date") or "")[:40],
            "note": str(data.get("note") or "")[:400],
            "venue": clean_venue(venue_in), "files": files, "audio": audio,
            "fence": [float(v) for v in fence][:4] if isinstance(fence, list) and len(fence) == 4 else None,
            "status": "open", "decided_by": "", "decided_at": None, "comments": [], "views": 0, "last_seen": None, "studio_seen": 0,
        }
        store(meta)
    except Exception:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    return public(meta)


def remove(token):
    with LOCK:
        shutil.rmtree(_folder(token), ignore_errors=True)


def public(meta):
    out = {k: meta.get(k) for k in ("token", "job", "created", "name", "drones", "duration", "client", "place", "show_date", "note", "venue",
                                    "files", "audio", "fence", "status", "decided_by", "decided_at", "comments", "views", "last_seen", "studio_seen")}
    out["links"] = links(meta["token"])
    out["unread"] = max(0, sum(1 for c in meta["comments"] if c["who"] == "client") - int(meta.get("studio_seen") or 0))
    return out


def all_shares():
    out = []
    if os.path.isdir(SHARES):
        for token in os.listdir(SHARES):
            if TOKEN.match(token):
                try:
                    out.append(public(load(token)))
                except (OSError, ValueError):
                    pass
    return sorted(out, key=lambda m: -m["created"])


def add_comment(token, name, text, t=None, who="client", kind="comment"):
    text = re.sub(r"[\x00-\x08\x0b-\x1f]", "", str(text or "")).strip()[:1500]
    name = re.sub(r"[\x00-\x1f]", "", str(name or "")).strip()[:60]
    if not text and kind == "comment":
        raise ValueError("Write a comment first.")
    with LOCK:
        meta = load(token)
        if len(meta["comments"]) >= MAX_COMMENTS:
            raise ValueError("This review has reached its limit of comments.")
        if who == "client" and kind == "comment" and meta["comments"] and time.time() - meta["comments"][-1]["at"] < 1.0:
            raise ValueError("One moment, please try again.")
        entry = {"id": secrets.token_hex(4), "who": who, "kind": kind, "name": name or ("Studio" if who == "studio" else "Client"), "text": text, "at": time.time()}
        try:
            if t is not None and 0 <= float(t) <= max(meta["duration"], 1) + 5:
                entry["t"] = round(float(t), 1)
        except (TypeError, ValueError):
            pass
        meta["comments"].append(entry)
        store(meta)
        return meta


def decide(token, name, decision, text=""):
    if decision not in ("approved", "changes"):
        raise ValueError("Unknown decision")
    name = re.sub(r"[\x00-\x1f]", "", str(name or "")).strip()[:60]
    if not name:
        raise ValueError("Please enter your name.")
    with LOCK:
        add_comment(token, name, text or ("Approved the show." if decision == "approved" else "Asked for changes."), kind=decision)
        meta = load(token)
        meta.update(status=decision, decided_by=name, decided_at=time.time())
        store(meta)
        return meta


# ------------------------------------------------------------------ links

def lan_ip():
    """This computer's address on the local network (no data is sent)."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("10.255.255.255", 1))
            return s.getsockname()[0]
        finally:
            s.close()
    except OSError:
        return ""


def links(token):
    cfg = settings()
    out = {"local": "http://localhost:%s/r/%s" % (NET.get("main_port") or 8765, token)}
    if NET["server"] and NET["bind"] != "127.0.0.1":
        ip = lan_ip()
        if ip and not ip.startswith("127."):
            out["network"] = "http://%s:%s/r/%s" % (ip, NET["port"], token)
    base = str(cfg.get("public_url") or "").strip().rstrip("/")
    if re.match(r"^https?://[^\s/]+", base):
        out["public"] = "%s/r/%s" % (base, token)
    return out


def network_state():
    cfg = settings()
    return {"on": bool(NET["server"]), "port": NET["port"], "address": lan_ip() if NET["server"] else "", "public_url": cfg.get("public_url") or "",
            "error": NET.get("error") or ""}


# ------------------------------------------------------------------ http

def _send(handler, status, ctype, body):
    handler.send_response(status)
    handler.send_header("Content-Type", ctype)
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("X-Content-Type-Options", "nosniff")
    handler.send_header("Referrer-Policy", "no-referrer")
    handler.end_headers()
    handler.wfile.write(body)


def _json(handler, data, status=200):
    _send(handler, status, "application/json", json.dumps(data, separators=(",", ":")).encode("utf-8"))


def _file(handler, path, cache=False):
    if not os.path.isfile(path):
        return _json(handler, {"error": "Not found"}, 404)
    handler.send_response(200)
    handler.send_header("Content-Type", MIME.get(os.path.splitext(path)[1].lower(), "application/octet-stream"))
    handler.send_header("Content-Length", str(os.path.getsize(path)))
    handler.send_header("Cache-Control", "private, max-age=86400" if cache else "no-store")
    handler.send_header("X-Content-Type-Options", "nosniff")
    handler.end_headers()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 16):
            handler.wfile.write(chunk)


def client_view(meta):
    """What the client's page may know about a share."""
    return {k: meta.get(k) for k in ("name", "drones", "duration", "client", "place", "show_date", "note", "venue", "files", "audio", "fence",
                                     "status", "decided_by", "decided_at", "comments")}


def handle(handler, method):
    """Serves the review routes. Returns False when the request is not one of them."""
    path = unquote(urlparse(handler.path).path)
    if path.startswith("/r-static/"):
        name = path[len("/r-static/"):]
        if method != "GET" or name not in STATIC:
            _json(handler, {"error": "Not found"}, 404)
        else:
            _file(handler, os.path.join(WEB, name))
        return True
    if not path.startswith("/r/"):
        return False
    parts = path.split("/")[2:]
    try:
        token, rest = parts[0], parts[1:]
        folder = _folder(token)
        if method == "GET":
            if not rest:
                load(token)
                return _file(handler, os.path.join(WEB, "review.html")) or True
            if rest == ["info"]:
                with LOCK:
                    meta = load(token)
                    if "open=1" in (urlparse(handler.path).query or ""):
                        meta["views"] = int(meta.get("views") or 0) + 1
                    meta["last_seen"] = time.time()
                    store(meta)
                return _json(handler, client_view(meta)) or True
            meta = load(token)
            if rest == ["flight"]:
                return _file(handler, os.path.join(folder, "flight.json"), cache=True) or True
            if len(rest) == 1 and rest[0] in ("photo", "map") and meta["files"].get(rest[0]):
                return _file(handler, os.path.join(folder, meta["files"][rest[0]]), cache=True) or True
            if len(rest) == 2 and rest[0] == "audio" and rest[1] in {a["file"] for a in meta["audio"]}:
                return _file(handler, os.path.join(folder, rest[1]), cache=True) or True
        elif method == "POST":
            length = int(handler.headers.get("Content-Length") or 0)
            if not 0 < length <= 8192:
                raise ValueError("That message is too long.")
            data = json.loads(handler.rfile.read(length) or b"{}")
            if rest == ["comment"]:
                return _json(handler, client_view(add_comment(token, data.get("name"), data.get("text"), data.get("t")))) or True
            if rest == ["decision"]:
                return _json(handler, client_view(decide(token, data.get("name"), data.get("decision"), data.get("text")))) or True
        _json(handler, {"error": "Not found"}, 404)
    except Exception as ex:  # noqa: BLE001
        _json(handler, {"error": str(ex) if isinstance(ex, ValueError) else "Something went wrong."}, 400)
    return True


class ReviewHandler(BaseHTTPRequestHandler):
    """The review-only server: nothing of the composer is reachable through it."""
    server_version = "FlybitReview/1.0"

    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        if not handle(self, "GET"):
            _json(self, {"error": "Not found"}, 404)

    def do_POST(self):
        if not handle(self, "POST"):
            _json(self, {"error": "Not found"}, 404)


def set_network(on, port, bind="0.0.0.0"):
    """Opens or closes the review-only server for other devices."""
    NET["error"] = ""
    if NET["server"]:
        server = NET["server"]
        NET.update(server=None, port=None, bind=None)
        server.shutdown()
        server.server_close()
    if on:
        try:
            server = ThreadingHTTPServer((bind if bind == "127.0.0.1" else "0.0.0.0", int(port)), ReviewHandler)
        except OSError as ex:
            NET["error"] = "Port %s could not be opened (%s)." % (port, ex)
            return network_state()
        server.daemon_threads = True
        NET.update(server=server, port=int(port), bind=bind)
        threading.Thread(target=server.serve_forever, daemon=True).start()
    return network_state()
