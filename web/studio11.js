/* Airspace designer and failure rehearsal.

   Airspace: the flight area of the show (Show settings) seen from above and from the side, with the three
   lines an operator and an authority ask for: the show box no drone may leave, the hard fence where a
   drone that left it has its motors cut, and the keep-out zone on the ground a failed drone could still
   reach from there. The audience must stand outside the keep-out zone. Nothing here changes the flight.

   Rehearsal: runs web/rehearse.js on the exported flight and shows what it found. */

/* ---------------------------------------------------------------- airspace: the numbers */

function airspaceOf() {
  const d = { buffer: 10, react: 1, top_speed: 10, wind: 5, terminal: 18, gps: 1.5, rule: 0, audience_width: 100 };
  state.airspace = { ...d, ...(state.airspace || {}) };
  return state.airspace;
}

/** Every distance of the airspace plan, in metres from the middle of the launch pad. x: away from the audience, y: to its left. */
function airspaceCalc() {
  const f = fenceOf(), a = airspaceOf(), v = venueOf();
  const box = { x: f.depth / 2, y: f.width / 2, top: f.height };
  const hard = { x: box.x + a.buffer, y: box.y + a.buffer, top: box.top + a.buffer };
  const fall = REHEARSE.fallCarry(hard.top, 0, Math.max(5, a.terminal)).time;       // the longest a drone falls: from the top of the hard fence
  const run = a.top_speed * a.react;                                                // until the fence has cut its motors
  const carry = (a.top_speed + a.wind) * fall;                                      // it keeps its speed sideways all the way down, with the wind behind it
  const ground = run + carry + a.gps;
  const beyond = Math.max(ground, a.rule || 0);
  const keep = { x: hard.x + beyond, y: hard.y + beyond };
  const audience = { x: -(v.distance || 150), y: -(v.side || 0), half: a.audience_width / 2 };
  // how far the nearest point of the audience line is outside the keep-out zone (negative: inside)
  const dx = -audience.x - keep.x, dy = Math.max(0, Math.abs(audience.y) - audience.half) - keep.y;
  const margin = Math.max(dx, dy);
  return { f, a, box, hard, fall, run, carry, ground, beyond, keep, audience, margin, on: !!f.on };
}

/** Corners of the hard fence, in metres and, when the place of the pad and of the audience is known, as coordinates. */
function airspaceCorners(c = airspaceCalc()) {
  const site = venueOf().site, known = site && site.alat !== undefined;
  let heading = 0;
  if (known) {
    const toRad = Math.PI / 180, dLng = (site.lng - site.alng) * toRad, la = site.alat * toRad, lb = site.lat * toRad;
    heading = Math.atan2(Math.sin(dLng) * Math.cos(lb), Math.cos(la) * Math.sin(lb) - Math.sin(la) * Math.cos(lb) * Math.cos(dLng));       // the way the audience looks
  }
  return [[1, 1, "far left"], [1, -1, "far right"], [-1, -1, "near right"], [-1, 1, "near left"]].map(([sx, sy, name]) => {
    const x = sx * c.hard.x, y = sy * c.hard.y, row = { name, x, y };
    if (known) {
      const east0 = -y, north = x * Math.cos(heading) - east0 * Math.sin(heading), east = x * Math.sin(heading) + east0 * Math.cos(heading);
      row.lat = site.lat + north / 111320; row.lng = site.lng + east / (111320 * Math.cos(site.lat * Math.PI / 180));
    }
    return row;
  });
}

/* ---------------------------------------------------------------- airspace: the window */

const AIR = { map: null, mapOf: null, drag: null };

/** Fits the box to the show, the motion of the shapes and the planned flight included where they are known. */
function fitAirspace() {
  fitFence();
  const f = fenceOf(), up = (v) => Math.ceil(v / 5) * 5, report = currentReport(), e = report && report.check.envelope;
  let x = 0, y = 0, z = 0;
  for (const sc of state.scenes) { const r = liveReach(sc); x = Math.max(x, r.x); y = Math.max(y, r.y); z = Math.max(z, r.z); }
  if (e) { x = Math.max(x, -e.lo[0], e.hi[0]); y = Math.max(y, -e.lo[1], e.hi[1]); z = Math.max(z, e.hi[2]); }
  f.width = Math.max(f.width, up(y * 2 + 30)); f.depth = Math.max(f.depth, up(x * 2 + 30)); f.height = Math.max(f.height, up(z + 15));
}

function airspaceRows(c) {
  const worst = state.scenes.map((sc) => { const r = liveReach(sc); return [sc.name, Math.max(r.x - c.f.depth / 2, r.y - c.f.width / 2, r.z - c.f.height)]; }).sort((p, q) => q[1] - p[1])[0];
  const report = currentReport(), r1 = (v) => Math.round(v * 10) / 10;
  let measured = report && report.check.fence;
  if (!measured && report && report.check.envelope) {            // the box is switched off: measure the planned flight against it here
    const e = report.check.envelope, out = Math.max(-e.lo[0], e.hi[0]) - c.f.depth / 2, side = Math.max(-e.lo[1], e.hi[1]) - c.f.width / 2, up = e.hi[2] - c.f.height, most = r1(Math.max(out, side, up));
    measured = { outside: Math.max(0, most), margin: Math.max(0, -most) };
  }
  const rows = [
    ["Show box", `${c.f.width} m wide · ${c.f.depth} m deep · ceiling ${c.f.height} m`, ""],
    ["Shapes", !worst ? "no shapes yet" : worst[1] > 0.05 ? `“${worst[0]}” reaches ${worst[1].toFixed(1)} m outside` : `all inside, ${(-worst[1]).toFixed(1)} m spare`, !worst ? "" : worst[1] > 0.05 ? "bad" : "good"],
    ["Whole flight", measured ? (measured.outside > 0.05 ? `${measured.outside} m outside the box` : `inside, ${measured.margin} m spare`) : "known when the flight is planned", measured ? (measured.outside > 0.05 ? "bad" : "good") : ""],
    ["Hard fence (motors cut)", `${r1(c.hard.y * 2)} m wide · ${r1(c.hard.x * 2)} m deep · ${r1(c.hard.top)} m high`, ""],
    ["A drone can still travel", `${r1(c.ground)} m beyond the hard fence`, ""],
    ["   until the motors are cut", `${r1(c.run)} m  (${c.a.top_speed} m/s for ${c.a.react} s)`, "sub"],
    ["   while it falls", `${r1(c.carry)} m  (${r1(c.fall)} s from ${r1(c.hard.top)} m, ${c.a.top_speed} m/s + ${c.a.wind} m/s wind)`, "sub"],
    ["   position error", `${c.a.gps} m`, "sub"],
    ["   for comparison: 1 m out for 1 m up", `${r1(c.hard.top)} m`, "sub"],
  ];
  if (c.a.rule > c.ground) rows.push(["Your authority's minimum", `${c.a.rule} m (larger, so it is used)`, ""]);
  rows.push(["Keep-out zone on the ground", `${r1(c.keep.x)} m in front of and behind the pad, ${r1(c.keep.y)} m to each side`, ""]);
  rows.push(["Audience", `${-c.audience.x} m from the pad: ` + (c.margin >= 0 ? `${r1(c.margin)} m outside the keep-out zone` : `${r1(-c.margin)} m inside the keep-out zone`), c.margin >= 0 ? "good" : "bad"]);
  const fallen = REHEARSAL.result && REHEARSAL.result.fall && REHEARSAL.job === (lastJob && lastJob.id) ? REHEARSAL.result.fall : null;
  if (fallen && fallen.hull.length) {
    const out = Math.max(fallen.x_max - c.keep.x, -fallen.x_min - c.keep.x, fallen.y_max - c.keep.y);
    rows.push(["Rehearsed falls", out > 0 ? `one lands ${r1(out)} m outside the keep-out zone` : `all ${fallen.impacts} land inside the keep-out zone (farthest ${r1(fallen.reach)} m from the pad)`, out > 0 ? "bad" : "good"]);
  }
  return rows;
}

function drawAirspace(top, side, c) {
  const dpr = window.devicePixelRatio || 1, t = state.takeoff, pad = { x: (t.rows - 1) * t.grid_spacing / 2 + 1, y: (t.columns - 1) * t.grid_spacing / 2 + 1 };
  const v = venueOf(), ink = "#cfd6ea";
  const fit = (canvas) => { const w = canvas.clientWidth, h = canvas.clientHeight; canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); const g = canvas.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h); return [g, w, h]; };

  /* from above: the audience at the bottom, as it looks at the show */
  {
    const [g, w, h] = fit(top);
    const far = c.keep.x + 12, near = Math.max(c.keep.x, -c.audience.x) + 16, halfY = Math.max(c.keep.y, Math.abs(c.audience.y) + c.audience.half) + 12;
    const s = Math.min(w / (2 * halfY), h / (far + near)), cx = w / 2, cy = 8 + far * s + (h - (far + near) * s) / 2 - 8;
    const X = (y) => cx - y * s, Y = (x) => cy - x * s;
    AIR.view = { s, cx, cy };
    g.fillStyle = "#070910"; g.fillRect(0, 0, w, h);
    if (AIR.map && v.map) {                                   // the map of the site, where the flight preview lays it
      const mw = Math.max(10, v.map_width || 300), mh = mw * AIR.map.naturalHeight / AIR.map.naturalWidth;
      g.save(); g.translate(X(-(v.map_y || 0)), Y(v.map_x || 0)); g.rotate(-(v.map_rot || 0) * Math.PI / 180); g.globalAlpha = 0.55;
      g.drawImage(AIR.map, -mw * s / 2, -mh * s / 2, mw * s, mh * s); g.restore();
    }
    const step = s * 50 > 60 ? 10 : s * 50 > 24 ? 50 : 100;      // a grid to read distances from
    g.strokeStyle = "rgba(255,255,255,0.06)"; g.lineWidth = 1; g.beginPath();
    for (let m = -Math.ceil(halfY / step) * step; m <= halfY; m += step) { g.moveTo(X(m), 0); g.lineTo(X(m), h); }
    for (let m = -Math.ceil(near / step) * step; m <= far; m += step) { g.moveTo(0, Y(m)); g.lineTo(w, Y(m)); }
    g.stroke();
    const rect = (hx, hy, r = 0) => { g.beginPath(); g.roundRect(X(hy), Y(hx), 2 * hy * s, 2 * hx * s, r * s); };
    // the keep-out zone: the hard fence grown by what a failed drone can still travel
    rect(c.keep.x, c.keep.y, c.beyond); g.fillStyle = "rgba(255,93,93,0.10)"; g.fill(); g.strokeStyle = "rgba(255,93,93,0.75)"; g.lineWidth = 1.2; g.stroke();
    rect(c.hard.x, c.hard.y); g.fillStyle = "#070910"; g.globalAlpha = 0.35; g.fill(); g.globalAlpha = 1;
    g.setLineDash([6, 4]); g.strokeStyle = "#ff5d5d"; g.lineWidth = 1.5; g.stroke(); g.setLineDash([]);
    // what the show uses: every shape, and the whole flight once it is planned
    g.fillStyle = "rgba(120,170,255,0.5)";
    for (const sc of state.scenes) { const pts = shapePointsNow(sc), skip = Math.max(1, Math.floor(pts.length / 400)); for (let i = 0; i < pts.length; i += skip) g.fillRect(X(pts[i][1]) - 0.8, Y(pts[i][0]) - 0.8, 1.6, 1.6); }
    const report = currentReport(), env = report && report.check.envelope;
    if (env && env.lo) { g.strokeStyle = "rgba(120,170,255,0.9)"; g.lineWidth = 1; g.strokeRect(X(env.hi[1]), Y(env.hi[0]), (env.hi[1] - env.lo[1]) * s, (env.hi[0] - env.lo[0]) * s); }
    const fallen = REHEARSAL.result && REHEARSAL.result.fall && REHEARSAL.job === (lastJob && lastJob.id) ? REHEARSAL.result.fall.hull : null;
    if (fallen && fallen.length > 2) { g.beginPath(); fallen.forEach((p, i) => (i ? g.lineTo(X(p[1]), Y(p[0])) : g.moveTo(X(p[1]), Y(p[0])))); g.closePath(); g.fillStyle = "rgba(255,200,60,0.12)"; g.fill(); g.strokeStyle = "rgba(255,200,60,0.9)"; g.lineWidth = 1; g.stroke(); }
    rect(c.box.x, c.box.y); g.strokeStyle = c.on ? "#ff9d2e" : "rgba(255,157,46,0.45)"; g.lineWidth = 2; g.stroke();
    g.fillStyle = "rgba(255,255,255,0.14)"; g.strokeStyle = ink; g.lineWidth = 1; g.fillRect(X(pad.y), Y(pad.x), 2 * pad.y * s, 2 * pad.x * s); g.strokeRect(X(pad.y), Y(pad.x), 2 * pad.y * s, 2 * pad.x * s);
    // the audience
    g.strokeStyle = c.margin >= 0 ? "#3ddc97" : "#ff5d5d"; g.lineWidth = 4; g.lineCap = "round";
    g.beginPath(); g.moveTo(X(c.audience.y + c.audience.half), Y(c.audience.x)); g.lineTo(X(c.audience.y - c.audience.half), Y(c.audience.x)); g.stroke(); g.lineCap = "butt";
    g.font = "600 11px Segoe UI, sans-serif"; g.textBaseline = "middle";
    const label = (text, x, y, colour, align = "left") => { g.textAlign = align; g.fillStyle = "rgba(7,9,16,0.8)"; const tw = g.measureText(text).width; g.fillRect(x - (align === "center" ? tw / 2 : 0) - 3, y - 8, tw + 6, 16); g.fillStyle = colour; g.fillText(text, x, y); };
    label("Audience", X(c.audience.y), Y(c.audience.x) + 14, c.margin >= 0 ? "#3ddc97" : "#ff5d5d", "center");
    label("Show box", X(c.box.y) + 6, Y(c.box.x) + 11, "#ff9d2e");
    label("Hard fence", X(c.hard.y) + 6, Y(c.hard.x) + 11, "#ff5d5d");
    label("Keep-out zone", X(c.keep.y) + 10, Y(c.keep.x) + 13, "rgba(255,140,140,0.95)");
    label("Launch pad", X(0), Y(0), ink, "center");
    if (fallen && fallen.length > 2) label("Rehearsed falls land here", X(0), Y(-c.box.x * 0.55), "rgba(255,200,60,0.95)", "center");
    label(`${step} m grid`, 8, h - 12, "rgba(255,255,255,0.45)");
  }

  /* from the side: the audience on the left */
  {
    const [g, w, h] = fit(side);
    const left = Math.max(c.keep.x, -c.audience.x) + 14, right = c.keep.x + 10, topM = c.hard.top + 12;
    const s = Math.min(w / (left + right), (h - 22) / topM), ox = (w - (left + right) * s) / 2 + left * s, oy = h - 14;
    const X = (x) => ox + x * s, Z = (z) => oy - z * s;
    g.fillStyle = "#070910"; g.fillRect(0, 0, w, h);
    g.strokeStyle = "rgba(255,255,255,0.25)"; g.lineWidth = 1; g.beginPath(); g.moveTo(0, oy); g.lineTo(w, oy); g.stroke();
    g.fillStyle = "rgba(255,93,93,0.35)"; g.fillRect(X(-c.keep.x), oy, 2 * c.keep.x * s, 4);                     // the keep-out zone on the ground
    g.setLineDash([6, 4]); g.strokeStyle = "#ff5d5d"; g.lineWidth = 1.3; g.strokeRect(X(-c.hard.x), Z(c.hard.top), 2 * c.hard.x * s, c.hard.top * s); g.setLineDash([]);
    g.strokeStyle = "#ff9d2e"; g.lineWidth = 2; g.strokeRect(X(-c.box.x), Z(c.box.top), 2 * c.box.x * s, c.box.top * s);
    const report = currentReport(), env = report && report.check.envelope;
    if (env && env.lo) { g.strokeStyle = "rgba(120,170,255,0.9)"; g.lineWidth = 1; g.strokeRect(X(env.lo[0]), Z(env.hi[2]), (env.hi[0] - env.lo[0]) * s, (env.hi[2] - Math.max(0, env.lo[2])) * s); }
    else { g.fillStyle = "rgba(120,170,255,0.5)"; for (const sc of state.scenes) { const pts = shapePointsNow(sc), skip = Math.max(1, Math.floor(pts.length / 300)); for (let i = 0; i < pts.length; i += skip) g.fillRect(X(pts[i][0]) - 0.8, Z(pts[i][2]) - 0.8, 1.6, 1.6); } }
    // the worst case: out of the top corner towards the audience, motors cut, falling with the wind behind it
    g.strokeStyle = "rgba(255,140,140,0.95)"; g.lineWidth = 1.2; g.beginPath(); g.moveTo(X(-c.hard.x), Z(c.hard.top)); g.lineTo(X(-c.hard.x - c.run), Z(c.hard.top));
    const k = 9.81 / (c.a.terminal * c.a.terminal), vx = c.a.top_speed + c.a.wind;
    for (let z = c.hard.top, vz = 0, x = -c.hard.x - c.run, q = 0; z > 0 && q < 4000; q++) { vz -= (9.81 - k * vz * vz) * 0.02; z += vz * 0.02; x -= vx * 0.02; g.lineTo(X(x), Z(Math.max(0, z))); }
    g.stroke();
    g.fillStyle = c.margin >= 0 ? "#3ddc97" : "#ff5d5d"; g.fillRect(X(c.audience.x) - 2, oy - 9, 4, 9); g.beginPath(); g.arc(X(c.audience.x), oy - 12, 3, 0, 6.2832); g.fill();
    g.font = "11px Segoe UI, sans-serif"; g.textBaseline = "middle"; g.textAlign = "center";
    g.fillText("audience", X(c.audience.x), oy - 24);
    g.fillStyle = "#ff9d2e"; g.fillText(`ceiling ${c.f.height} m`, X(0), Z(c.box.top) + 10);
    g.fillStyle = "rgba(255,140,140,0.95)"; g.textAlign = "left"; g.fillText("a drone that leaves through the top corner", Math.min(w - 250, X(-c.hard.x) + 8), Z(c.hard.top) - 7 < 8 ? 8 : Z(c.hard.top) - 7);
  }
}

function airspaceDesigner() {
  const f = fenceOf(), a = airspaceOf(), v = venueOf();
  const top = el("canvas", { class: "air-top" }), side = el("canvas", { class: "air-side" }), table = el("table", { class: "safe-table air-table" }), corners = el("div", { class: "note" });
  if (v.map && AIR.mapOf !== v.map) { AIR.mapOf = v.map; AIR.map = null; const img = new Image(); img.onload = () => { AIR.map = img; redraw(); }; img.src = `/api/venue/${encodeURIComponent(v.map)}`; }
  if (!v.map) { AIR.map = null; AIR.mapOf = null; }
  const redraw = () => {
    if (!top.isConnected) return;
    const c = airspaceCalc();
    drawAirspace(top, side, c);
    table.replaceChildren(...airspaceRows(c).map((r) => el("tr", { class: r[2] === "sub" ? "sub" : "" }, el("td", {}, r[0]), el("td", { class: r[2] === "bad" ? "bad" : r[2] === "good" ? "good" : "" }, r[1]))));
    const cs = airspaceCorners(c);
    corners.replaceChildren(el("b", {}, "Hard fence for the ground station: "), cs.map((p) => `${p.name} ${p.x >= 0 ? "+" : ""}${Math.round(p.x)} / ${p.y >= 0 ? "+" : ""}${Math.round(p.y)} m` + (p.lat !== undefined ? ` (${p.lat.toFixed(6)}, ${p.lng.toFixed(6)})` : "")).join(" · ") + `, top ${Math.round(c.hard.top)} m. ` +
      (cs[0].lat === undefined ? "Metres ahead of / to the left of the middle of the launch pad, seen from the audience. Give the coordinates of the pad and of the audience in Venue preview to get them as GPS points." : "Metres ahead of / to the left of the pad as the audience sees it; the coordinates follow from the pad and audience positions in Venue preview."));
    if (typeof liveSoon === "function") liveSoon();
  };
  const changed = (done) => { save(); redraw(); if (done) renderSummary(); };
  const row = (label, obj, key, min, max, step, unit, title) => { const r = numberRow(label, obj[key], min, max, step, (val, done) => { obj[key] = val; changed(done); }, unit); if (title) r.title = title; return r; };
  const panel = el("div", { class: "air-panel" },
    el("div", { class: "card" },
      el("div", { class: "card-head" }, el("h3", {}, "Show box"), switchBox(f.on, (on) => { if (on && !f.fitted) { fitAirspace(); f.fitted = true; } f.on = on; save(); hideModal(); airspaceDesigner(); })),
      row("Width", f, "width", 20, 600, 5, "m"), row("Depth", f, "depth", 20, 600, 5, "m"), row("Ceiling", f, "height", 20, 300, 5, "m"),
      el("button", { class: "btn", onclick: () => { fitAirspace(); save(); hideModal(); airspaceDesigner(); } }, "Fit to this show"),
      el("div", { class: "note" }, f.on ? "Switched on: the flight check and the safety report test every moment of the show against this box. You can also drag its edges in the picture." : "Switched off: the box is only drawn here. Switch it on to have every flight tested against it.")),
    el("div", { class: "card" },
      el("div", { class: "card-head" }, el("h3", {}, "If a drone leaves the box")),
      row("Hard fence beyond the box", a, "buffer", 0, 60, 1, "m", "Where the ground station cuts the motors of a drone that left the show box."),
      row("Time until the motors are cut", a, "react", 0, 5, 0.1, "s", "From crossing the hard fence until the drone has really stopped flying."),
      row("Top speed of the drone", a, "top_speed", 1, 25, 0.5, "m/s", "The fastest your drone can fly, not the speed limit of the show: a drone that runs away is not bound by the show."),
      row("Wind", a, "wind", 0, 15, 0.5, "m/s", "The strongest wind you fly in. It is taken to blow towards the audience."),
      row("Falling speed of the drone", a, "terminal", 8, 40, 1, "m/s", "The speed your drone reaches in free fall. A lower value means a longer fall and a wider zone."),
      row("Position error", a, "gps", 0, 10, 0.5, "m"),
      row("Minimum set by your authority", a, "rule", 0, 500, 5, "m", "If your permit asks for a fixed distance between the flight area and people, enter it. The larger of the two is used.")),
    el("div", { class: "card" },
      el("div", { class: "card-head" }, el("h3", {}, "Audience")),
      row("Distance from the launch pad", v, "distance", 20, 800, 5, "m"), row("Width of the audience area", a, "audience_width", 5, 600, 5, "m"),
      el("div", { class: "note" }, "The same distance as in Venue preview. Drag the green line in the picture to move the audience.")));
  showModal(el("h1", {}, "Airspace"),
    el("div", { class: "muted" }, "The space the show flies in, the fence that stops a drone leaving it, and the ground a failed drone could still reach. The audience must stand outside the red zone."),
    el("div", { class: "air-wrap" }, el("div", { class: "air-pics" }, top, side), panel),
    table, corners,
    el("div", { class: "note" }, "How the keep-out zone is worked out: the worst case is a drone that leaves the box at its top speed straight towards the audience. It flies on until the hard fence has cut its motors, then falls from the top of the fence with the wind behind it, keeping all of its sideways speed (air drag only makes the fall longer here, so the result is on the safe side). This is a planning aid, not a permit: the distances your aviation authority asks for come first. The values above are yours to set; the starting ones are typical for small show drones, not measured on yours."),
    el("div", { class: "actions" },
      el("button", { class: "btn", onclick: () => rehearsalDialog() }, "Rehearse failures…"),
      el("button", { class: "btn", onclick: () => printAirspace(top, side) }, "Print airspace plan"),
      el("button", { class: "btn primary", onclick: () => { hideModal(); renderSceneTab(); } }, "Done")));
  $("modalCard").classList.add("wide");
  // edges of the box and the audience line can be dragged
  const grab = (e) => {
    const r = top.getBoundingClientRect(), V = AIR.view, c = airspaceCalc(), px = e.clientX - r.left, py = e.clientY - r.top;
    const wy = (V.cx - px) / V.s, wx = (V.cy - py) / V.s, near = 7 / V.s;
    if (Math.abs(wx - c.audience.x) < near * 1.5 && Math.abs(wy - c.audience.y) < c.audience.half + near) return "audience";
    if (Math.abs(Math.abs(wy) - c.box.y) < near && Math.abs(wx) < c.box.x + near) return "width";
    if (Math.abs(Math.abs(wx) - c.box.x) < near && Math.abs(wy) < c.box.y + near) return "depth";
    return null;
  };
  top.onpointermove = (e) => {
    const r = top.getBoundingClientRect(), V = AIR.view;
    if (!V) return;
    if (!AIR.drag) { const g = grab(e); top.style.cursor = g === "width" ? "ew-resize" : g ? "ns-resize" : "default"; return; }
    const wy = (V.cx - (e.clientX - r.left)) / V.s, wx = (V.cy - (e.clientY - r.top)) / V.s;
    if (AIR.drag === "width") f.width = Math.max(20, Math.min(600, Math.round(Math.abs(wy) * 2 / 5) * 5));
    else if (AIR.drag === "depth") f.depth = Math.max(20, Math.min(600, Math.round(Math.abs(wx) * 2 / 5) * 5));
    else v.distance = Math.max(20, Math.min(800, Math.round(-wx / 5) * 5));
    redraw();
  };
  top.onpointerdown = (e) => { AIR.drag = grab(e); if (AIR.drag) top.setPointerCapture(e.pointerId); };
  top.onpointerup = top.onpointercancel = () => { if (AIR.drag) { AIR.drag = null; save(); hideModal(); airspaceDesigner(); } };
  requestAnimationFrame(redraw);
}

/** The plan on paper: the two pictures and the numbers, for the file and for the authority. */
function printAirspace(top, side) {
  const c = airspaceCalc(), info = state.report_info || {}, esc = (t) => String(t).replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[ch]);
  const rows = airspaceRows(c).map((r) => `<tr><td style="${r[2] === "sub" ? "padding-left:22px;color:#555" : "font-weight:600"}">${esc(r[0].trim())}</td><td style="color:${r[2] === "bad" ? "#b00020" : r[2] === "good" ? "#0a7a44" : "#111"}">${esc(r[1])}</td></tr>`).join("");
  const cs = airspaceCorners(c).map((p) => `<tr><td>${p.name}</td><td>${Math.abs(Math.round(p.x))} m ${p.x < 0 ? "towards the audience" : "away from the audience"}, ${Math.abs(Math.round(p.y))} m ${p.y < 0 ? "right" : "left"}</td><td>${p.lat !== undefined ? p.lat.toFixed(6) + ", " + p.lng.toFixed(6) : "-"}</td></tr>`).join("");
  const w = window.open("", "_blank");
  if (!w) return toast("The browser blocked the print window. Allow pop-ups for this page.");
  w.document.write(`<!doctype html><title>Airspace plan</title><style>img{background:#0b0e16;-webkit-print-color-adjust:exact;print-color-adjust:exact}body{font:13px Segoe UI,Arial,sans-serif;color:#111;margin:28px}h1{font-size:20px;margin:0 0 2px}h2{font-size:13px;margin:18px 0 6px}table{border-collapse:collapse;width:100%}td{padding:4px 8px;border-bottom:1px solid #ddd}img{width:100%;border:1px solid #999;margin-top:8px}.s{color:#555}</style>
<h1>Airspace plan: ${esc(state.name || "Drone show")}</h1><div class="s">${esc([info.client, info.venue, info.show_date, state.drone_count + " drones", "printed " + new Date().toLocaleDateString()].filter(Boolean).join(" · "))}</div>
<img src="${top.toDataURL("image/png")}"><img src="${side.toDataURL("image/png")}">
<h2>Distances</h2><table>${rows}</table>
<h2>Hard fence, seen from the audience (top ${Math.round(c.hard.top)} m)</h2><table>${cs}</table>
<p class="s">Worst case used for the keep-out zone: a drone leaves the show box at ${c.a.top_speed} m/s towards the audience, its motors are cut ${c.a.react} s after it crosses the hard fence, and it falls from ${Math.round(c.hard.top)} m with ${c.a.wind} m/s of wind behind it, keeping its sideways speed. A planning aid: the distances required by the aviation authority come first. Prepared with Flybit Composer.</p>`);
  w.document.close(); w.focus(); setTimeout(() => w.print(), 400);
}

/* ---------------------------------------------------------------- failure rehearsal */

const REHEARSAL = { job: null, result: null, worker: null };

function rehearsalOf() {
  const d = { strike: 0.5, hover: true, hover_seconds: 60, land: true, land_speed: 1, fall: true, late: true, lag: 0.5 };
  state.rehearsal = { ...d, ...(state.rehearsal || {}) };
  return state.rehearsal;
}

async function rehearsalFlight() {
  const data = await (await fetch(`/api/files/${lastJob.id}/${lastJob.report.files.preview}`)).json();
  return { count: data.count, frames: data.frames, fps: data.fps, P: Float32Array.from(data.positions, (val) => val / 100) };
}

function rehearsalDialog() {
  const o = rehearsalOf(), a = airspaceOf();
  if (!lastJob || !lastJob.report || !lastJob.report.files || !lastJob.report.files.preview) {
    showModal(el("h1", {}, "Failure rehearsal"),
      el("div", { class: "muted" }, "The rehearsal plays failures on the flight exactly as it was exported. Export the show first, then come back here."),
      el("div", { class: "actions" }, el("button", { class: "btn primary", onclick: hideModal }, "Close")));
    return;
  }
  if (REHEARSAL.result && REHEARSAL.job === lastJob.id) return rehearsalResults();
  const tick = (label, key, extra) => { const box = el("input", { type: "checkbox" }); box.checked = !!o[key]; box.onchange = () => { o[key] = box.checked; save(); }; return el("label", { class: "reh-opt" }, box, el("span", {}, el("b", {}, label), el("div", { class: "note" }, extra))); };
  const num = (label, obj, key, min, max, step, unit) => numberRow(label, obj[key], min, max, step, (val) => { obj[key] = val; save(); }, unit);
  const bar = el("div", { class: "reh-bar" }, el("i", {})), status = el("div", { class: "note" }, "About 20 seconds for 1000 drones, longer on battery. You can keep the window open; the composer stays usable.");
  const run = el("button", { class: "btn primary", onclick: async () => {
    run.disabled = true; run.textContent = "Rehearsing…";
    try {
      const fl = await rehearsalFlight(), job = lastJob.id;
      const opt = { strike: o.strike, step: 1, airborne: 1, hover: { on: o.hover, seconds: o.hover_seconds }, land: { on: o.land, speed: o.land_speed }, fall: { on: o.fall, terminal: a.terminal }, late: { on: o.late, lags: [o.lag, o.lag * 2], reach: state.limits.min_distance } };
      if (REHEARSAL.worker) REHEARSAL.worker.terminate();
      const worker = REHEARSAL.worker = new Worker("rehearse.js");
      worker.onmessage = (e) => {
        if (e.data.progress !== undefined) { bar.firstChild.style.width = Math.round(e.data.progress * 100) + "%"; status.textContent = `Playing failures through the show: ${Math.round(e.data.progress * 100)} %`; }
        if (e.data.error) { toast("The rehearsal failed: " + e.data.error); run.disabled = false; run.textContent = "Rehearse"; }
        if (e.data.result) { worker.terminate(); REHEARSAL.worker = null; Object.assign(REHEARSAL, { job, result: e.data.result, opt, segments: (lastJob.report.check.segments || []).map((g) => ({ name: g.name, start: g.start, end: g.end })) }); if (!$("modal").hidden && bar.isConnected) rehearsalResults(); else toast("Failure rehearsal finished: open the safety check to see it.", true); }
      };
      worker.onerror = (e) => { toast("The rehearsal failed: " + (e.message || "worker error")); run.disabled = false; run.textContent = "Rehearse"; };
      worker.postMessage({ flight: fl, opt }, [fl.P.buffer]);
    } catch (e) { toast("The exported flight could not be read: " + e.message); run.disabled = false; run.textContent = "Rehearse"; }
  } }, "Rehearse");
  showModal(el("h1", {}, "Failure rehearsal"),
    el("div", { class: "muted" }, "One drone at a time stops doing its part, at every second of the show, while all the others fly on as planned. The rehearsal finds every case where another drone would then fly into it."),
    el("div", { class: "card" },
      tick("It stops and hovers", "hover", "The drone holds its place, for example after losing the show signal."),
      num("…and stays there for", o, "hover_seconds", 5, 600, 5, " s"),
      tick("It lands where it is", "land", "The drone comes straight down, as most show drones do on a low battery or a lost link."),
      num("…descending at", o, "land_speed", 0.3, 5, 0.1, " m/s"),
      tick("It loses power and falls", "fall", `Gravity and air drag (falling speed ${a.terminal} m/s, set in Airspace). Also shows where on the ground it comes down.`),
      tick("It runs late or early", "late", "The drone flies its own path, but out of time with the others."),
      num("…by this much, and by twice as much", o, "lag", 0.1, 3, 0.1, " s"),
      num("Two drones touch at", o, "strike", 0.2, 2, 0.05, " m")),
    bar, status,
    el("div", { class: "note" }, "What it does not know: your drone's own failsafe (set the cases above to what your drones really do), wind gusts, and several drones failing at once. The other drones do not avoid anything, because in a show no drone sees its neighbours."),
    el("div", { class: "actions" }, el("button", { class: "btn", onclick: hideModal }, "Close"), run));
  $("modalCard").classList.add("wide");
}

/** Which part of the show a moment belongs to. */
function rehearsalPart(t) {
  const g = (REHEARSAL.segments || []).find((seg) => t >= seg.start && t <= seg.end);
  return g ? (g.name.startsWith("to ") ? "flight " + g.name : g.name) : "";
}

async function rehearsalShow(row) {
  hideModal();
  if (!flight) await enterFlight();
  if (!flight) return;
  flight.t = Math.max(0, Math.min(flight.duration - 0.01, row.t0));
  playing = false; $("btnPlay").textContent = "Play";
  if (SKY.ok) { SKY.selected = row.drone; setTimeout(() => { SKY.selected = row.drone; }, 200); }
  if (row.drone >= 0) toast(`Drone ${row.drone + 1} at ${fmt(row.t0)}` + (row.by >= 0 && row.t > row.t0 ? `: drone ${row.by + 1} reaches it ${(row.t - row.t0).toFixed(1)} s later.` : ".") + " Press Z to look at it, then Play.", true);
}

function rehearsalResults() {
  const R = REHEARSAL.result, o = REHEARSAL.opt, pct = (x) => (x * 100 < 0.1 && x > 0 ? "<0.1" : (x * 100).toFixed(x * 100 < 10 ? 1 : 0)) + " %";
  const names = { hover: "It stops and hovers", land: "It lands where it is", fall: "It loses power and falls" }, colours = { hover: "#ff9d2e", land: "#6aa9ff", fall: "#ff5d5d" };
  const kinds = ["hover", "land", "fall"].filter((k) => R[k]);
  // which part of the show is the most exposed, per kind
  const worstPart = (k) => {
    const sum = new Map();
    R[k].series.forEach((v, i) => { if (v) { const p = rehearsalPart(i * R.step) || "the show"; sum.set(p, (sum.get(p) || 0) + v); } });
    const top = [...sum.entries()].sort((p, q) => q[1] - p[1])[0];
    return top ? `${top[0]} (${Math.round(top[1] / R[k].struck * 100)} % of them)` : "";
  };
  const cards = kinds.map((k) => el("div", { class: "reh-card" },
    el("i", { style: `background:${colours[k]}` }), el("b", {}, names[k]),
    el("div", { class: "reh-big " + (R[k].struck ? "bad" : "good") }, R[k].struck ? pct(R[k].share) : "no strike"),
    el("div", { class: "note" }, R[k].struck ? `${R[k].struck.toLocaleString()} of ${R[k].cases.toLocaleString()} failures end with another drone flying into it. Most of them in: ${worstPart(k)}.` : `None of ${R[k].cases.toLocaleString()} failures leads to a strike.`)));
  const chart = el("canvas", { class: "reh-chart", title: "Click to go to that moment in the flight preview" });
  const drawChart = () => {
    const dpr = window.devicePixelRatio || 1, w = chart.clientWidth, h = chart.clientHeight, g = chart.getContext("2d");
    chart.width = w * dpr; chart.height = h * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = "#070910"; g.fillRect(0, 0, w, h);
    const X = (t) => 6 + (t / R.duration) * (w - 12), top = Math.max(1, ...kinds.flatMap((k) => R[k].series)), Y = (v) => h - 18 - (v / top) * (h - 30);
    (REHEARSAL.segments || []).forEach((seg, i) => { g.fillStyle = i % 2 ? "rgba(255,255,255,0.035)" : "rgba(255,255,255,0.07)"; g.fillRect(X(seg.start), 0, X(seg.end) - X(seg.start), h - 16); });
    g.font = "10px Segoe UI, sans-serif"; g.fillStyle = "rgba(255,255,255,0.45)"; g.textBaseline = "alphabetic";
    for (let t = 0; t <= R.duration; t += R.duration > 600 ? 120 : 60) g.fillText(fmt(t), X(t) - 8, h - 4);
    g.fillText(`${top} drones`, 8, 11);
    for (const k of kinds) { g.strokeStyle = colours[k]; g.lineWidth = 1.4; g.beginPath(); R[k].series.forEach((v, i) => (i ? g.lineTo(X(i * R.step), Y(v)) : g.moveTo(X(0), Y(v)))); g.stroke(); }
  };
  chart.onclick = (e) => { const r = chart.getBoundingClientRect(), t = Math.max(0, Math.min(R.duration, (e.clientX - r.left - 6) / (r.width - 12) * R.duration)); rehearsalShow({ t0: t, drone: -1, by: -1, t }); };
  const list = (k) => el("details", { class: "segments", open: k === kinds.find((q) => R[q].struck) }, el("summary", {}, `${names[k]}: the failures that leave the least time`),
    R[k].worst.length ? el("table", {}, el("tr", {}, ...["Fails at", "Part of the show", "Drone", "Hit by", "After", ""].map((t) => el("th", {}, t))),
      ...R[k].worst.slice(0, 12).map((r) => el("tr", {}, el("td", {}, fmt(r.t0)), el("td", {}, rehearsalPart(r.t0)), el("td", {}, "#" + (r.drone + 1)), el("td", {}, "#" + (r.by + 1)), el("td", {}, (r.t - r.t0).toFixed(1) + " s"),
        el("td", {}, el("button", { class: "btn tiny", onclick: () => rehearsalShow(r) }, "Show")))))
      : el("div", { class: "note" }, "Nothing to list."));
  const late = (R.late || []).filter((L) => L.lag > 0).map((L) => {
    const early = R.late.find((q) => q.lag === -L.lag), both = [L, early].filter(Boolean), drones = both.reduce((sum, q) => sum + q.drones, 0), closest = Math.min(...both.map((q) => (q.closest === null ? Infinity : q.closest)));
    const w = both.filter((q) => q.closest !== null).sort((p, q) => p.closest - q.closest)[0];
    return el("tr", {}, el("td", {}, `${L.lag} s late or early`),
      el("td", { class: drones ? "bad" : "good" }, drones ? `${drones} drone${drones === 1 ? "" : "s"} would touch another` : "no drone touches another"),
      el("td", {}, isFinite(closest) ? `closest ${closest.toFixed(2)} m` + (w ? ` at ${fmt(w.time)} (#${w.drone + 1} and #${w.by + 1})` : "") : `never closer than ${state.limits.min_distance} m`),
      el("td", {}, w ? el("button", { class: "btn tiny", onclick: () => rehearsalShow({ t0: Math.max(0, w.time - 2), drone: w.drone, by: w.by, t: w.time }) }, "Show") : null));
  });
  const check = lastJob && lastJob.report && lastJob.report.check, room = check && check.min_distance !== null && check.min_distance !== undefined ? (check.min_distance - R.strike) / 2 : null;
  showModal(el("h1", {}, "Failure rehearsal"),
    el("div", { class: "muted" }, `${R.count} drones, a failure tried every ${R.step === 1 ? "second" : R.step + " seconds"} of the ${fmt(R.duration)} show. Two drones touch at ${R.strike} m.`),
    el("div", { class: "reh-cards" }, ...cards),
    kinds.length ? el("div", { class: "note" }, "How many drones would be flown into, if they failed at that moment:") : null, kinds.length ? chart : null,
    ...kinds.map(list),
    late.length ? el("table", { class: "safe-table" }, el("tr", {}, ...["Out of time", "", "", ""].map((t) => el("th", {}, t))), ...late) : null,
    room !== null ? el("div", { class: "note" }, room > 0 ? `Position error: at the closest moment of the show two drones are ${check.min_distance} m apart, so each may be ${room.toFixed(2)} m off its place, towards the other, before they touch.` : `Position error: at the closest moment two drones are only ${check.min_distance} m apart; there is no room for position error there.`) : null,
    R.fall ? el("div", { class: "note" }, `Falls: the farthest a falling drone comes down from the middle of the launch pad is ${R.fall.reach.toFixed(0)} m; the longest fall takes ${R.fall.fall_time.toFixed(1)} s and carries ${R.fall.carry.toFixed(1)} m sideways in still air. Airspace draws where they land.`) : null,
    el("div", { class: "note" }, "Read it as a map of where the show has no margin, not as a forecast: a failure is rare, and this counts what would follow if one happened at each moment. A hovering or landing drone in the path of a later formation is normal in dense shows; the parts and moments listed first are where to add height, spacing or time. Your drones' own failsafe decides which case applies."),
    el("div", { class: "actions" },
      el("button", { class: "btn", onclick: () => { REHEARSAL.result = null; rehearsalDialog(); } }, "Change the cases…"),
      el("button", { class: "btn", onclick: airspaceDesigner }, "Airspace…"),
      el("button", { class: "btn primary", onclick: hideModal }, "Close")));
  $("modalCard").classList.add("wide");
  if (kinds.length) requestAnimationFrame(drawChart);
}
