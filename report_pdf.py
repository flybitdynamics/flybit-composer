"""Flybit Composer - the flight safety report as a PDF.

A small vector PDF writer (no third-party PDF library needed) and the layout
of the report: verdict, key figures, every limit against what was measured,
the flight envelope drawn to scale, charts over time, every part of the show
with its closest approach, the formations, remarks and a sign-off block.

All numbers come from the flight check that Blender ran on the planned show.
"""

import datetime
import math
import os
import zlib

try:
    from PIL import Image, ImageFont
except Exception:  # noqa: BLE001 - the report still works without it, with no logo
    Image = ImageFont = None

W, H = 595.28, 841.89          # A4 in points
M = 42                         # page margin

INK = (0.12, 0.14, 0.13)
MUTED = (0.42, 0.45, 0.50)
FAINT = (0.62, 0.65, 0.70)
LINE = (0.89, 0.90, 0.92)
PAPER = (0.965, 0.968, 0.975)
ACCENT = (0.96, 0.64, 0.04)
GREEN = (0.10, 0.60, 0.34)
GREEN_BG = (0.90, 0.97, 0.93)
RED = (0.82, 0.22, 0.17)
RED_BG = (0.99, 0.92, 0.91)
BLUE = (0.13, 0.33, 0.62)
WHITE = (1, 1, 1)

_FONTS = {}


def text_width(s, size, bold=False):
    """Width of a text in points. Arial has the metrics of Helvetica."""
    if ImageFont is not None:
        key = "arialbd.ttf" if bold else "arial.ttf"
        if key not in _FONTS:
            try:
                _FONTS[key] = ImageFont.truetype(key, 200)
            except Exception:  # noqa: BLE001
                _FONTS[key] = None
        if _FONTS[key] is not None:
            return _FONTS[key].getlength(s) * size / 200.0
    return len(s) * size * (0.56 if bold else 0.52)


def _esc(s):
    data = str(s).replace("→", "to").replace("–", "-").replace("—", "-").encode("cp1252", "replace")
    return data.replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)")


class PDF:
    def __init__(self):
        self.pages = []
        self.images = {}       # name -> (width, height, rgb bytes, alpha bytes)
        self.buf = None

    # ---- pages and primitives (origin top-left, y grows downwards)
    def page(self):
        self.buf = []
        self.pages.append(self.buf)

    def _w(self, s):
        self.buf.append(s if isinstance(s, bytes) else s.encode("latin-1"))

    def _path_rect(self, x, y, w, h, r=0):
        y = H - y - h
        if r <= 0:
            return "%.2f %.2f %.2f %.2f re" % (x, y, w, h)
        r = min(r, w / 2, h / 2)
        k = r * 0.5523
        return ("%.2f %.2f m %.2f %.2f l %.2f %.2f %.2f %.2f %.2f %.2f c %.2f %.2f l %.2f %.2f %.2f %.2f %.2f %.2f c "
                "%.2f %.2f l %.2f %.2f %.2f %.2f %.2f %.2f c %.2f %.2f l %.2f %.2f %.2f %.2f %.2f %.2f c h") % (
            x + r, y, x + w - r, y, x + w - r + k, y, x + w, y + r - k, x + w, y + r,
            x + w, y + h - r, x + w, y + h - r + k, x + w - r + k, y + h, x + w - r, y + h,
            x + r, y + h, x + r - k, y + h, x, y + h - r + k, x, y + h - r,
            x, y + r, x, y + r - k, x + r - k, y, x + r, y)

    def rect(self, x, y, w, h, fill=None, stroke=None, lw=0.6, r=0, dash=None):
        ops = ["q"]
        if fill:
            ops.append("%.3f %.3f %.3f rg" % fill)
        if stroke:
            ops.append("%.3f %.3f %.3f RG %.2f w" % (stroke + (lw,)))
            if dash:
                ops.append("[%s] 0 d" % " ".join("%.1f" % d for d in dash))
        ops.append(self._path_rect(x, y, w, h, r))
        ops.append("B" if fill and stroke else "f" if fill else "S")
        ops.append("Q")
        self._w(" ".join(ops) + "\n")

    def line(self, pts, stroke=INK, lw=0.6, dash=None, fill=None, close=False):
        if len(pts) < 2:
            return
        ops = ["q", "%.3f %.3f %.3f RG %.2f w 1 j 1 J" % (stroke + (lw,))]
        if dash:
            ops.append("[%s] 0 d" % " ".join("%.1f" % d for d in dash))
        if fill:
            ops.append("%.3f %.3f %.3f rg" % fill)
        ops.append("%.2f %.2f m" % (pts[0][0], H - pts[0][1]))
        ops.extend("%.2f %.2f l" % (x, H - y) for x, y in pts[1:])
        if close:
            ops.append("h")
        ops.append("B" if fill else "S")
        ops.append("Q")
        self._w(" ".join(ops) + "\n")

    def dots(self, pts, size, fill):
        ops = ["q", "%.3f %.3f %.3f rg" % fill]
        ops.extend("%.2f %.2f %.2f %.2f re" % (x - size / 2, H - y - size / 2, size, size) for x, y in pts)
        ops.append("f Q")
        self._w(" ".join(ops) + "\n")

    def text(self, x, y, s, size=9, bold=False, color=INK, align="left", spacing=0):
        s = str(s)
        width = text_width(s, size, bold) + spacing * max(0, len(s) - 1)
        if align == "right":
            x -= width
        elif align == "center":
            x -= width / 2
        self._w(b"BT /F%d %.2f Tf %.3f %.3f %.3f rg %.2f Tc %.2f %.2f Td (" % (
            2 if bold else 1, size, color[0], color[1], color[2], spacing, x, H - y) + _esc(s) + b") Tj ET\n")
        return width

    def wrap(self, s, size, width, bold=False):
        lines, cur = [], ""
        for word in str(s).split():
            trial = (cur + " " + word).strip()
            if text_width(trial, size, bold) <= width or not cur:
                cur = trial
            else:
                lines.append(cur)
                cur = word
        if cur:
            lines.append(cur)
        return lines

    def paragraph(self, x, y, s, size=9, width=300, color=INK, leading=1.38, bold=False):
        for ln in self.wrap(s, size, width, bold):
            self.text(x, y, ln, size, bold, color)
            y += size * leading
        return y

    def add_image(self, name, path, max_px=900):
        if Image is None or not os.path.isfile(path):
            return False
        im = Image.open(path).convert("RGBA")
        if im.width > max_px:
            im = im.resize((max_px, round(im.height * max_px / im.width)), Image.LANCZOS)
        self.images[name] = (im.width, im.height, im.convert("RGB").tobytes(), im.getchannel("A").tobytes())
        return True

    def image(self, name, x, y, w=None, h=None):
        if name not in self.images:
            return 0, 0
        iw, ih = self.images[name][:2]
        if w is None:
            w = h * iw / ih
        if h is None:
            h = w * ih / iw
        self._w("q %.2f 0 0 %.2f %.2f %.2f cm /%s Do Q\n" % (w, h, x, H - y - h, name))
        return w, h

    # ---- the file
    def save(self, path, title="Flight safety report", author="Flybit Composer"):
        objs = []

        def add(body):
            objs.append(body if isinstance(body, bytes) else body.encode("latin-1"))
            return len(objs)

        def stream(dic, data):
            packed = zlib.compress(data, 9)
            return ("<< %s /Filter /FlateDecode /Length %d >>\nstream\n" % (dic, len(packed))).encode("latin-1") + packed + b"\nendstream"

        f1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
        f2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")
        xobj = []
        for name, (iw, ih, rgb, alpha) in self.images.items():
            mask = add(stream("/Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceGray /BitsPerComponent 8" % (iw, ih), alpha))
            img = add(stream("/Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask %d 0 R" % (iw, ih, mask), rgb))
            xobj.append("/%s %d 0 R" % (name, img))
        resources = "<< /Font << /F1 %d 0 R /F2 %d 0 R >> /XObject << %s >> >>" % (f1, f2, " ".join(xobj))
        pages_id = len(objs) + 1 + 2 * len(self.pages)
        kids = []
        for buf in self.pages:
            content = add(stream("", b"".join(buf)))
            kids.append(add("<< /Type /Page /Parent %d 0 R /MediaBox [0 0 %.2f %.2f] /Resources %s /Contents %d 0 R >>" % (pages_id, W, H, resources, content)))
        assert add("<< /Type /Pages /Kids [%s] /Count %d >>" % (" ".join("%d 0 R" % k for k in kids), len(kids))) == pages_id
        catalog = add("<< /Type /Catalog /Pages %d 0 R >>" % pages_id)
        stamp = datetime.datetime.now().strftime("D:%Y%m%d%H%M%S")
        info = add(b"<< /Title (" + _esc(title) + b") /Author (" + _esc(author) + b") /Creator (Flybit Composer) /Producer (Flybit Composer) /CreationDate (" + stamp.encode() + b") >>")
        out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
        offsets = []
        for i, body in enumerate(objs, start=1):
            offsets.append(len(out))
            out += ("%d 0 obj\n" % i).encode() + body + b"\nendobj\n"
        xref = len(out)
        out += ("xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)).encode()
        out += "".join("%010d 00000 n \n" % o for o in offsets).encode()
        out += ("trailer\n<< /Size %d /Root %d 0 R /Info %d 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, catalog, info, xref)).encode()
        with open(path, "wb") as f:
            f.write(out)


# ---------------------------------------------------------------------------
# the report
# ---------------------------------------------------------------------------

COMPANY = {
    "name": "Flybit Dynamics Pvt Ltd", "email": "flybitdynamics@gmail.com", "phone": "+91 92274 28262",
    "address": "511 Satyamev Eminence, Science City Road, Sola, Ahmedabad 380060, India",
}
TOLERANCE = 1.05


def clock(seconds):
    seconds = max(0.0, float(seconds))
    return "%d:%02d" % (seconds // 60, int(seconds % 60))


def checks_of(report):
    """Every limit against what was measured: (name, limit text, measured text, margin text, passed)."""
    c = report["check"]
    lim = c["limits"]
    rows = []

    def over(name, limit, value, unit):       # value must stay under the limit
        ok = value <= limit * TOLERANCE
        rows.append((name, "max %g %s" % (limit, unit), "%.2f %s" % (value, unit), "%+.0f%%" % ((limit - value) / limit * 100), ok))

    if c.get("min_distance") is not None:
        d, limit = c["min_distance"], lim["min_distance"]
        rows.append(("Distance between drones in flight", "min %g m" % limit, "%.2f m" % d, "%+.0f%%" % ((d - limit) / limit * 100), d >= limit / TOLERANCE))
    over("Horizontal speed", lim["max_velocity_xy"], c["max_velocity_xy"], "m/s")
    over("Climb speed", lim["max_velocity_z"], c["max_velocity_up"], "m/s")
    over("Descent speed", lim["max_velocity_z"], c["max_velocity_down"], "m/s")
    if c.get("max_acceleration") is not None and lim.get("max_acceleration"):      # exports made before 2026-12-02 did not measure it
        over("Acceleration", lim["max_acceleration"], c["max_acceleration"], "m/s²")
    alt = c["max_altitude"]
    rows.append(("Altitude above the launch pad", "max %g m" % lim["max_altitude"], "%.1f m" % alt,
                 "%+.0f%%" % ((lim["max_altitude"] - alt) / lim["max_altitude"] * 100), alt <= lim["max_altitude"]))
    fence = c.get("fence")
    if fence:
        ok = fence["outside"] <= 0.05
        rows.append(("Flight area %g x %g m, ceiling %g m" % (fence["width"], fence["depth"], fence["height"]), "stay inside",
                     "inside" if ok else "%.1f m outside" % fence["outside"], ("%.1f m spare" % fence["margin"]) if ok else "%d drones" % fence["drones_outside"], ok))
    return rows


def verdict_of(report):
    failed = [r[0] for r in checks_of(report) if not r[4]]
    return (not failed), failed


def _header(pdf, report_id, page_no, pages, generated):
    if not pdf.image("logo", M, 30, h=34)[0]:
        pdf.text(M, 54, "FLYBIT DYNAMICS", 15, True)
    pdf.text(W - M, 42, "FLIGHT SAFETY REPORT", 9.5, True, INK, "right", spacing=1.4)
    pdf.text(W - M, 56, "No. %s  \xb7  %s" % (report_id, generated), 8, False, MUTED, "right")
    pdf.rect(M, 74, W - 2 * M, 1.6, fill=ACCENT)
    # footer
    pdf.rect(M, H - 46, W - 2 * M, 0.6, fill=LINE)
    pdf.text(M, H - 32, COMPANY["name"], 7.5, True, MUTED)
    pdf.text(M, H - 22, "%s  \xb7  %s  \xb7  %s" % (COMPANY["address"], COMPANY["email"], COMPANY["phone"]), 6.8, False, FAINT)
    pdf.text(W - M, H - 32, "Page %d of %d" % (page_no, pages), 7.5, True, MUTED, "right")


def _section(pdf, y, title):
    pdf.text(M, y, title.upper(), 8.5, True, INK, spacing=1.1)
    pdf.rect(M, y + 5, W - 2 * M, 0.6, fill=LINE)
    return y + 20


def _pill(pdf, x, y, ok, w=58, label=None):
    pdf.rect(x, y - 8.5, w, 12, fill=GREEN_BG if ok else RED_BG, r=6)
    pdf.text(x + w / 2, y, label or ("PASS" if ok else "CHECK"), 7, True, GREEN if ok else RED, "center", spacing=0.6)


def _table(pdf, y, columns, rows, row_h=17, bottom=H - 62, on_new_page=None):
    """columns: (title, x, align). rows: list of cell lists; a cell may be ('pill', ok) or (text, colour)."""
    def head(yy):
        pdf.rect(M, yy - 10, W - 2 * M, 15, fill=PAPER, r=3)
        for title, x, align in columns:
            pdf.text(x, yy, title.upper(), 6.6, True, MUTED, align, spacing=0.5)
        return yy + 18

    y = head(y)
    for row in rows:
        if y > bottom and on_new_page:
            y = head(on_new_page())
        for (title, x, align), cell in zip(columns, row):
            if isinstance(cell, tuple) and cell[0] == "pill":
                _pill(pdf, x - 58 if align == "right" else x, y, cell[1])
            elif isinstance(cell, tuple):
                pdf.text(x, y, cell[0], 8.6, cell[2] if len(cell) > 2 else False, cell[1], align)
            else:
                pdf.text(x, y, cell, 8.6, False, INK, align)
        pdf.rect(M, y + 5.5, W - 2 * M, 0.5, fill=LINE)
        y += row_h
    return y + 4


def _chart(pdf, x, y, w, h, title, t, series, unit, limit=None, limit_is_min=False, ymax=None, color=BLUE, second=None, marks=None):
    """A time chart. series: list of values or None. second: (values, colour, label) drawn too."""
    pdf.text(x, y, title, 8.6, True)
    y += 8
    left, top, pw, ph = x + 26, y + 4, w - 30, h - 30
    values = [v for v in series if v is not None] + ([v for v in second[0] if v is not None] if second else [])
    top_value = ymax or max(values + [limit or 0, 1e-6]) * 1.15
    step = _nice(top_value / 4)
    top_value = math.ceil(top_value / step - 1e-9) * step
    t0, t1 = t[0], max(t[-1], t[0] + 1)
    px = lambda tt: left + (tt - t0) / (t1 - t0) * pw              # noqa: E731
    py = lambda v: top + ph - min(max(v, 0), top_value) / top_value * ph   # noqa: E731
    pdf.rect(left, top, pw, ph, fill=WHITE, stroke=LINE, lw=0.5)
    if limit is not None and limit <= top_value:
        if limit_is_min:
            pdf.rect(left, py(limit), pw, top + ph - py(limit), fill=RED_BG)
        else:
            pdf.rect(left, top, pw, py(limit) - top, fill=RED_BG)
    v = 0.0
    while v <= top_value + 1e-9:
        pdf.line([(left, py(v)), (left + pw, py(v))], LINE, 0.4)
        pdf.text(left - 4, py(v) + 2.4, "%g" % round(v, 2), 6.4, False, MUTED, "right")
        v += step
    tick = _nice((t1 - t0) / 6, time=True)
    tt = math.ceil(t0 / tick) * tick
    while tt <= t1 + 1e-6:
        pdf.line([(px(tt), top + ph), (px(tt), top + ph + 3)], FAINT, 0.4)
        pdf.text(px(tt), top + ph + 11, clock(tt), 6.4, False, MUTED, "center")
        tt += tick
    for mark in marks or []:
        if t0 < mark < t1:
            pdf.line([(px(mark), top), (px(mark), top + ph)], LINE, 0.4, dash=[1.5, 2])
    for vals, col, lw in ([(second[0], second[1], 0.8)] if second else []) + [(series, color, 1.0)]:
        run = []
        for tt, vv in zip(t, vals):
            if vv is None:
                pdf.line(run, col, lw)
                run = []
            else:
                run.append((px(tt), py(vv)))
        pdf.line(run, col, lw)
    if limit is not None and limit <= top_value:
        pdf.line([(left, py(limit)), (left + pw, py(limit))], RED, 0.8, dash=[3, 2])
        pdf.text(left + pw - 3, py(limit) - 3, "limit %g %s" % (limit, unit), 6.4, True, RED, "right")
    pdf.text(left, top - 2.5, unit, 6.4, False, MUTED)
    if second:
        lx = left + pw - 4
        lx -= pdf.text(lx, top - 2.5, second[2], 6.4, False, second[1], "right") + 10
        pdf.text(lx, top - 2.5, second[3], 6.4, False, color, "right")
    return y + h


def _nice(raw, time=False):
    if time:
        for s in (5, 10, 15, 30, 60, 120, 300, 600):
            if raw <= s:
                return s
        return 900
    if raw <= 0:
        return 1
    mag = 10 ** math.floor(math.log10(raw))
    for m in (1, 2, 2.5, 5, 10):
        if raw <= m * mag:
            return m * mag
    return 10 * mag


def _envelope(pdf, x, y, w, h, spec, report, front):
    """The show drawn to scale: front (as the audience sees it) or from above."""
    c = report["check"]
    lim = c["limits"]
    env = c.get("envelope") or {"lo": [-30, -30, 0], "hi": [30, 30, c["max_altitude"]]}
    fence = c.get("fence")
    takeoff = spec.get("takeoff", {})
    pad_w = (int(takeoff.get("columns") or 10) - 1) * float(takeoff.get("grid_spacing", 1))
    pad_d = (int(takeoff.get("rows") or 10) - 1) * float(takeoff.get("grid_spacing", 1))
    pdf.text(x, y, "Seen from the audience" if front else "Seen from above", 8.6, True)
    y += 8
    box_x, box_y, bw, bh = x, y, w, h - 8
    pdf.rect(box_x, box_y, bw, bh, fill=PAPER, r=4)
    half_y = max(abs(env["lo"][1]), abs(env["hi"][1]), pad_w / 2, (fence["width"] / 2 if fence else 0)) * 1.12 + 4
    if front:
        top_m = max(env["hi"][2], lim["max_altitude"], fence["height"] if fence else 0) * 1.08
        scale = min((bw - 44) / (2 * half_y), (bh - 30) / top_m)
        ox, oy = box_x + bw / 2 + 8, box_y + bh - 16
        tx = lambda px_, py_, pz_: (ox - py_ * scale, oy - pz_ * scale)      # noqa: E731 - right of the audience is -Y
        pdf.line([(box_x + 30, oy), (box_x + bw - 8, oy)], MUTED, 0.8)
        step = _nice(top_m / 5)
        v = step
        while v <= top_m:
            yy = oy - v * scale
            pdf.line([(box_x + 30, yy), (box_x + bw - 8, yy)], LINE, 0.4)
            pdf.text(box_x + 26, yy + 2.3, "%g m" % v, 6.2, False, MUTED, "right")
            v += step
        yy = oy - lim["max_altitude"] * scale
        pdf.line([(box_x + 30, yy), (box_x + bw - 8, yy)], RED, 0.7, dash=[3, 2])
        pdf.text(box_x + bw - 10, yy - 3, "altitude limit %g m" % lim["max_altitude"], 6.2, True, RED, "right")
        if fence:
            a, b = tx(0, -fence["width"] / 2, 0), tx(0, fence["width"] / 2, fence["height"])
            pdf.rect(min(a[0], b[0]), b[1], abs(a[0] - b[0]), a[1] - b[1], stroke=ACCENT, lw=0.8, dash=[4, 2])
        a, b = tx(0, env["lo"][1], env["lo"][2]), tx(0, env["hi"][1], env["hi"][2])
        pdf.rect(min(a[0], b[0]), b[1], abs(a[0] - b[0]), a[1] - b[1], stroke=BLUE, lw=0.6)
        a, b = tx(0, -pad_w / 2, 0), tx(0, pad_w / 2, 0)
        pdf.rect(min(a[0], b[0]), oy - 1.5, abs(a[0] - b[0]), 3, fill=INK)
    else:
        half_x = max(abs(env["lo"][0]), abs(env["hi"][0]), pad_d / 2, (fence["depth"] / 2 if fence else 0)) * 1.12 + 4
        scale = min((bw - 24) / (2 * half_y), (bh - 34) / (2 * half_x))
        ox, oy = box_x + bw / 2, box_y + bh / 2 - 5
        tx = lambda px_, py_, pz_: (ox - py_ * scale, oy - px_ * scale)      # noqa: E731 - away from the audience is up
        if fence:
            pdf.rect(ox - fence["width"] / 2 * scale, oy - fence["depth"] / 2 * scale, fence["width"] * scale, fence["depth"] * scale, stroke=ACCENT, lw=0.8, dash=[4, 2])
        a, b = tx(env["lo"][0], env["lo"][1], 0), tx(env["hi"][0], env["hi"][1], 0)
        pdf.rect(min(a[0], b[0]), min(a[1], b[1]), abs(a[0] - b[0]), abs(a[1] - b[1]), stroke=BLUE, lw=0.6)
        pdf.rect(ox - pad_w / 2 * scale, oy - pad_d / 2 * scale, max(pad_w * scale, 2), max(pad_d * scale, 2), fill=WHITE, stroke=INK, lw=0.8)
        pdf.text(ox, box_y + bh - 6, "AUDIENCE", 6.4, True, MUTED, "center", spacing=1.2)
        pdf.line([(ox - 5, box_y + bh - 17), (ox, box_y + bh - 22), (ox + 5, box_y + bh - 17)], MUTED, 0.8)
        # a scale bar
        bar = _nice(half_y / 2)
        pdf.line([(box_x + 10, box_y + 12), (box_x + 10 + bar * scale, box_y + 12)], INK, 1.0)
        pdf.text(box_x + 10, box_y + 22, "%g m" % bar, 6.2, False, MUTED)
    scenes = spec.get("scenes") or []
    total = sum(len(sc["points"]) for sc in scenes) or 1
    skip = max(1, total // 5000)
    pts = [tx(*p) for sc in scenes for p in sc["points"][::skip]]
    pdf.dots(pts, 1.1, (0.30, 0.47, 0.75))
    return y + h


def build(path, spec, report, show=None, logo=None, report_id=""):
    """Writes the safety report. `spec` is what Blender built, `report` what it measured."""
    show = show or {}
    info = show.get("report_info") or {}
    c = report["check"]
    lim = c["limits"]
    passed, failed = verdict_of(report)
    generated = datetime.datetime.now().strftime("%d %b %Y, %H:%M")
    pdf = PDF()
    if logo:
        pdf.add_image("logo", logo)
    pages = {"n": 0}
    drawn = []

    def new_page():
        pdf.page()
        pages["n"] += 1
        drawn.append(pages["n"])
        return 104

    # ------------------------------------------------------------------ page 1
    y = new_page()
    name = spec.get("name") or "Drone show"
    for ln in pdf.wrap(name, 21, W - 2 * M, True)[:2]:
        pdf.text(M, y + 8, ln, 21, True)
        y += 25
    bits = ["%d drones" % spec["drone_count"], "duration %s" % clock(c["duration"])]
    for key, label in (("client", "for %s"), ("venue", "at %s"), ("show_date", "on %s")):
        if str(info.get(key) or "").strip():
            bits.append(label % str(info[key]).strip()[:60])
    pdf.text(M, y + 2, "  \xb7  ".join(bits), 9.5, False, MUTED)
    y += 18

    # verdict
    col, bg = (GREEN, GREEN_BG) if passed else (RED, RED_BG)
    pdf.rect(M, y, W - 2 * M, 58, fill=bg, r=8)
    pdf.rect(M, y, 6, 58, fill=col, r=3)
    pdf.text(M + 22, y + 26, "ALL CHECKS PASSED" if passed else "ATTENTION REQUIRED", 15, True, col, spacing=0.6)
    summary = ("The planned flight stays within every limit set for this show." if passed
               else "Outside the limits: " + "; ".join(f.lower() for f in failed) + ".")
    pdf.paragraph(M + 22, y + 42, summary, 8.8, W - 2 * M - 44, INK)
    y += 74

    # key figures
    tiles = [("Drones", "%d" % spec["drone_count"], ""), ("Duration", clock(c["duration"]), "min:sec"),
             ("Highest point", "%.0f" % c["max_altitude"], "m"),
             ("Closest approach", ("%.2f" % c["min_distance"]) if c.get("min_distance") is not None else "-", "m"),
             ("Top speed", "%.1f" % c["max_velocity_xy"], "m/s")]
    tw = (W - 2 * M - 4 * 8) / 5
    for i, (label, value, unit) in enumerate(tiles):
        tx = M + i * (tw + 8)
        pdf.rect(tx, y, tw, 50, fill=PAPER, r=6)
        pdf.text(tx + 10, y + 15, label.upper(), 6.4, True, MUTED, spacing=0.6)
        vw = pdf.text(tx + 10, y + 38, value, 17, True)
        if unit:
            pdf.text(tx + 13 + vw, y + 38, unit, 7.5, False, MUTED)
    y += 70

    y = _section(pdf, y, "Limits and what was measured")
    rows = [[name_, limit, (measured, INK, True), (margin, MUTED), ("pill", ok)] for name_, limit, measured, margin, ok in checks_of(report)]
    y = _table(pdf, y, [("Check", M + 6, "left"), ("Limit", 300, "right"), ("Measured", 385, "right"), ("Margin", 455, "right"), ("Result", W - M - 4, "right")], rows)
    y += 8

    y = _section(pdf, y, "Flight envelope, to scale")
    half = (W - 2 * M - 14) / 2
    fig_h = min(300, H - 62 - y - 30)
    _envelope(pdf, M, y, half, fig_h, spec, report, True)
    _envelope(pdf, M + half + 14, y, half, fig_h, spec, report, False)
    y += fig_h + 10
    legend = [("Formations", (0.30, 0.47, 0.75)), ("Space used by the flight", BLUE), ("Launch pad", INK)] + ([("Flight area", ACCENT)] if c.get("fence") else [])
    lx = M
    for label, colr in legend:
        pdf.rect(lx, y - 5, 8, 4, fill=colr, r=1)
        lx += 12 + pdf.text(lx + 12, y, label, 6.8, False, MUTED) + 14

    # ------------------------------------------------------------------ page 2: over time
    y = new_page()
    series = report.get("series")
    timeline = report.get("timeline") or []
    marks = [e["start"] for e in timeline]
    if series and series.get("t"):
        y = _section(pdf, y, "The flight over time")
        cw = W - 2 * M
        y = _chart(pdf, M, y, cw, 150, "Closest two drones in the air", series["t"], series["distance"], "m", limit=lim["min_distance"],
                   limit_is_min=True, ymax=max(lim["min_distance"] * 2.5, 5), marks=marks) + 6
        hw = (cw - 16) / 2
        _chart(pdf, M, y, hw, 128, "Fastest drone, horizontal", series["t"], series["speed_xy"], "m/s", limit=lim["max_velocity_xy"], marks=marks)
        y = _chart(pdf, M + hw + 16, y, hw, 128, "Fastest drone, vertical", series["t"], series["speed_z"], "m/s", limit=lim["max_velocity_z"],
                   ymax=lim["max_velocity_z"] * 1.5, marks=marks) + 6
        if series.get("acceleration") and lim.get("max_acceleration"):
            _chart(pdf, M, y, hw, 128, "Highest drone", series["t"], series["altitude"], "m", limit=lim["max_altitude"], marks=marks)
            y = _chart(pdf, M + hw + 16, y, hw, 128, "Hardest acceleration of any drone", series["t"], series["acceleration"], "m/s²",
                       limit=lim["max_acceleration"], marks=marks) + 10
        else:
            y = _chart(pdf, M, y, cw, 128, "Highest drone", series["t"], series["altitude"], "m", limit=lim["max_altitude"], marks=marks) + 10

    y = _section(pdf, y, "Every part of the show")
    cols = [("Part", M + 6, "left"), ("Start", 318, "right"), ("End", 368, "right"), ("Length", 420, "right"), ("Closest", 478, "right"), ("Result", W - M - 4, "right")]
    rows = []
    for seg in c.get("segments") or []:
        label = seg["name"]
        flying = label.startswith("to ")
        label = _part_name(label)
        ok = seg["min_distance"] >= lim["min_distance"] / TOLERANCE
        rows.append([(label[:52], INK if not flying else MUTED), clock(seg["start"]), clock(seg["end"]), "%.0f s" % (seg["end"] - seg["start"]),
                     ("%.2f m" % seg["min_distance"], INK if ok else RED, True), ("pill", ok)])
    y = _table(pdf, y, cols, rows, row_h=15.5, on_new_page=new_page)

    # ------------------------------------------------------------------ formations, remarks, sign-off
    if y > H - 300:
        y = new_page()
    y = _section(pdf, y + 6, "Formations")
    rows = []
    for sc in spec.get("scenes") or []:
        spacing = _spacing(sc["points"])
        ok = spacing >= lim["min_distance"] / TOLERANCE
        rows.append([sc["name"][:48], "%d" % len(sc["points"]), "%g s" % round(float(sc.get("hold", 0)), 1), "Animated" if sc.get("anim") else "Still",
                     ("%.2f m" % spacing, INK if ok else RED, True), ("pill", ok)])
    y = _table(pdf, y, [("Formation", M + 6, "left"), ("Drones", 300, "right"), ("Hold", 345, "right"), ("Motion", 398, "right"), ("Drone spacing", 478, "right"), ("Result", W - M - 4, "right")],
               rows, row_h=15.5, on_new_page=new_page)

    remarks = list(report.get("warnings") or [])
    if y > H - 250:
        y = new_page()
    y = _section(pdf, y + 6, "Remarks")
    if not remarks:
        y = pdf.paragraph(M + 6, y, "None.", 8.8, W - 2 * M - 12, MUTED) + 4
    for remark in remarks:
        pdf.rect(M + 6, y - 5.5, 3.2, 3.2, fill=ACCENT, r=1.6)
        y = pdf.paragraph(M + 16, y, remark, 8.8, W - 2 * M - 26) + 3

    if y > H - 215:
        y = new_page()
    y = _section(pdf, y + 8, "How this was checked")
    planner = (report.get("planner") or {}).get("used", "Skybrush")
    planned_by = ("Every movement of this show (takeoff, the flights between formations, return and landing) was planned by the Raghava engine "
                  "of Flybit Composer; the flights between formations by its transition planner, which proves every pairing of drones and places. "
                  if report.get("built_by") == "raghava" else
                  "Every movement of this show (takeoff, the flights between formations, return and landing) was planned by Skybrush Studio "
                  "inside Blender (planner: %s). " % planner)
    method = (planned_by + "The finished show was then replayed and the position of every drone sampled %g times a second. "
              "Distances count only for drones above %.1f m, where they navigate freely. A measured value within %d%% of a limit counts as within the limit." % (
                  c.get("sample_fps", 4), lim.get("min_nav_altitude", 2.5), round((TOLERANCE - 1) * 100)))
    y = pdf.paragraph(M + 6, y, method, 8.4, W - 2 * M - 12, MUTED) + 4
    y = pdf.paragraph(M + 6, y, "This report is a computed check of the planned flight paths. It does not replace the site survey, the permissions of the "
                      "aviation authority, the weather assessment or the operator's own pre-flight procedures.", 8.4, W - 2 * M - 12, MUTED) + 16

    if y > H - 150:
        y = new_page()
    y = _section(pdf, y, "Sign-off")
    bw = (W - 2 * M - 2 * 14) / 3
    for i, (label, value) in enumerate((("Prepared by", info.get("prepared_by")), ("Pilot in command", info.get("pilot")), ("Date", info.get("show_date")))):
        bx = M + i * (bw + 14)
        pdf.text(bx, y + 4, label.upper(), 6.6, True, MUTED, spacing=0.6)
        if str(value or "").strip():
            pdf.text(bx, y + 22, str(value).strip()[:34], 10, True)
        pdf.rect(bx, y + 46, bw, 0.7, fill=INK)
        pdf.text(bx, y + 57, "Name and signature" if i < 2 else "Date of the show", 6.6, False, FAINT)

    # headers and footers now that the page count is known
    total = len(pdf.pages)
    for i, buf in enumerate(pdf.pages, start=1):
        pdf.buf = buf
        _header(pdf, report_id, i, total, generated)
    pdf.save(path, title="Flight safety report - %s" % name, author=COMPANY["name"])
    return {"pages": total, "passed": passed, "failed": failed}


def _part_name(name):
    """Storyboard names as a reader expects them."""
    import re
    flying = name.startswith("to ")
    core = name[3:] if flying else name
    fixed = {"Takeoff": "Lift-off", "Return to home": "Return to the launch pad", "Landing": "Landing",
             "Return to home (opens)": "Return: the fleet opens up", "Return to home (gathers)": "Return: flight to above the launch pad"}
    if flying and core in fixed:
        return fixed[core]
    core = re.sub(r"^Takeoff - ", "takeoff formation: ", core)
    core = re.sub(r"^Landing - ", "landing formation: ", core)
    if flying:
        return "Flight to " + re.sub(r"^\d+ ", "", core)
    return core[0].upper() + core[1:]


def _spacing(points):
    try:
        import safety
        return round(safety.closest_pair(points, 4.0), 2)
    except Exception:  # noqa: BLE001
        return 0.0
