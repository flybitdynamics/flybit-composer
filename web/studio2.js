/* Flybit Composer - picking drones on the stage, paint groups, landing styles,
   shape tools and show templates. Uses the helpers of app.js. */
"use strict";

/* ---------------------------------------------------------------- picking drones */

let selTool = "orbit";      // "orbit" | "rect" | "lasso"
let marquee = null;         // the box or lasso being dragged: { kind, pts, add, sub }

function setSelTool(tool) {
  selTool = tool;
  for (const [id, t] of [["toolOrbit", "orbit"], ["toolRect", "rect"], ["toolLasso", "lasso"]]) $(id).classList.toggle("active", t === tool);
  stage.style.cursor = tool === "orbit" ? "grab" : "crosshair";
}

const pickable = () => !!scene() && !flight && preview && preview.uid === selected;

function insidePolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Box and Lasso take over the stage; Orbit keeps the camera drag of app.js. */
function installSelection() {
  const orbit = { down: stage.onpointerdown, move: stage.onpointermove, up: stage.onpointerup };
  const at = (e) => { const r = stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  stage.onpointerdown = (e) => {
    if (selTool === "orbit" || !pickable()) return orbit.down(e);
    stage.setPointerCapture(e.pointerId);
    marquee = { kind: selTool, pts: [at(e)], add: e.shiftKey, sub: e.altKey || e.ctrlKey };
  };
  stage.onpointermove = (e) => {
    if (!marquee) return orbit.move(e);
    if (marquee.kind === "rect") marquee.pts[1] = at(e); else marquee.pts.push(at(e));
  };
  stage.onpointerup = (e) => {
    if (!marquee) return orbit.up(e);
    const m = marquee, n = screenXY.length / 2, a = m.pts[0], b = m.pts[m.pts.length - 1] || a;
    marquee = null;
    const hit = [];
    if (m.pts.length < 2 || (m.kind === "rect" && Math.hypot(b[0] - a[0], b[1] - a[1]) < 5) || (m.kind === "lasso" && m.pts.length < 6)) {
      let best = 14, pick = -1;                              // a click: the nearest drone
      for (let i = 0; i < n; i++) { const d = Math.hypot(screenXY[i * 2] - a[0], screenXY[i * 2 + 1] - a[1]); if (d < best) { best = d; pick = i; } }
      if (pick >= 0) {
        if (m.add && selSet.has(pick)) { selSet.delete(pick); return selectionChanged(); }
        hit.push(pick);
      }
    } else if (m.kind === "rect") {
      const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
      for (let i = 0; i < n; i++) { const x = screenXY[i * 2], y = screenXY[i * 2 + 1]; if (x >= x0 && x <= x1 && y >= y0 && y <= y1) hit.push(i); }
    } else {
      for (let i = 0; i < n; i++) if (insidePolygon(screenXY[i * 2], screenXY[i * 2 + 1], m.pts)) hit.push(i);
    }
    if (!m.add && !m.sub) selSet.clear();
    for (const i of hit) m.sub ? selSet.delete(i) : selSet.add(i);
    selectionChanged();
  };
}

function selectionChanged() { if (scene()) renderSceneTab(); }

/** Rings around picked drones and the box / lasso while it is dragged. */
function drawSelectionOverlay() {
  if (!pickable()) return;
  if (selSet.size) {
    ctx.strokeStyle = "rgba(255,255,255,0.95)"; ctx.lineWidth = 1.4;
    for (const i of selSet) {
      if (i * 2 + 1 >= screenXY.length) continue;
      ctx.beginPath(); ctx.arc(screenXY[i * 2], screenXY[i * 2 + 1], 7, 0, 6.283); ctx.stroke();
    }
  }
  if (marquee && marquee.pts.length > 1) {
    ctx.strokeStyle = "#ffc247"; ctx.fillStyle = "rgba(255,194,71,0.10)"; ctx.lineWidth = 1; ctx.setLineDash([5, 4]);
    ctx.beginPath();
    if (marquee.kind === "rect") { const [a, b] = marquee.pts; ctx.rect(a[0], a[1], b[0] - a[0], b[1] - a[1]); }
    else { ctx.moveTo(marquee.pts[0][0], marquee.pts[0][1]); for (const p of marquee.pts) ctx.lineTo(p[0], p[1]); ctx.closePath(); }
    ctx.fill(); ctx.stroke(); ctx.setLineDash([]);
  }
}

/* ---------------------------------------------------------------- paint groups */

const GROUP_COLOURS = ["#ff3b30", "#00c8ff", "#ffd000", "#34c759", "#ff6fae", "#a040ff", "#ff8a1f", "#ffffff"];

/** Inspector cards: the selection, and every group of drones with its own looks. */
function paintGroupCards(sc, soft) {
  sc.groups = sc.groups || [];
  const shape = shapesById[sc.shape_id], total = shape ? shape.points.length : 0, n = selSet.size;
  const act = (label, title, on, off) => el("button", { class: "btn tiny", title, disabled: !!off, onclick: on }, label);
  const head = el("div", { class: "card" },
    el("div", { class: "card-head" }, el("h3", {}, "Paint groups"), el("span", { class: "muted" }, n ? `${n} of ${total} drones picked` : "")),
    el("div", { class: "note" }, selTool === "orbit"
      ? "Give some drones of this shape their own colours and effects, a face or clothes for example. Choose Box or Lasso above the stage and drag over the drones."
      : "Drag over drones to pick them. Shift adds to the selection, Alt removes, a click picks one drone. Switch back to Orbit to turn the view."),
    el("div", { class: "chips" },
      act("New group from selection", "Give the picked drones their own look", () => {
        sc.groups.push({ uid: uid(), name: "Group " + (sc.groups.length + 1), indices: [...selSet].sort((a, b) => a - b), enabled: true,
          layers: [newLook("solid", [GROUP_COLOURS[sc.groups.length % GROUP_COLOURS.length]])] });
        soft(true);
      }, !n),
      act("All", "Pick every drone", () => { for (let i = 0; i < total; i++) selSet.add(i); selectionChanged(); }),
      act("Invert", "Pick the drones that are not picked", () => { for (let i = 0; i < total; i++) selSet.has(i) ? selSet.delete(i) : selSet.add(i); selectionChanged(); }),
      act("Ungrouped", "Pick the drones that are in no group yet", () => {
        const used = new Set(sc.groups.flatMap((g) => g.indices)); selSet.clear();
        for (let i = 0; i < total; i++) if (!used.has(i)) selSet.add(i);
        selectionChanged();
      }),
      act("Clear", "Drop the selection", () => { selSet.clear(); selectionChanged(); }, !n)));
  const cards = [head];
  sc.groups.forEach((g, gi) => {
    const on = g.enabled !== false;
    const name = el("input", { type: "text", class: "group-name", value: g.name, oninput: () => { g.name = name.value; save(); } });
    cards.push(el("div", { class: "card" + (on ? "" : " off") },
      el("div", { class: "card-head" }, el("div", { class: "card-tools" }, name, el("span", { class: "muted" }, `${g.indices.length} drones`)),
        el("div", { class: "card-tools" },
          act(motionOn(g.anim) ? "Moving" : "Animate", "Move only these drones while the rest of the shape holds: a waving hand, a flickering flame", () => animateScene(sc, g)),
          act("Pick", "Pick the drones of this group", () => { selSet.clear(); g.indices.forEach((i) => selSet.add(i)); selectionChanged(); }),
          act("Set", "Make this group the picked drones", () => { g.indices = [...selSet].sort((a, b) => a - b); soft(true); }, !n),
          el("button", { class: "btn tiny danger", title: "Delete this group", onclick: () => { sc.groups.splice(gi, 1); soft(true); } }, "×"),
          switchBox(on, (v) => { g.enabled = v; soft(true); }))),
      ...(on ? layerCards(g.layers, { title: "Group look", commit: soft }) : [el("div", { class: "note" }, "Off: these drones wear the look of the shape.")])));
  });
  if (sc.groups.length) cards.push(el("button", { class: "btn", title: "Next time this shape is added to a show it brings these groups and their colours along", onclick: async () => {
    try {
      await api("/api/shape-groups", { shape_id: sc.shape_id, groups: sc.groups });
      if (shape) shape.groups = clone(sc.groups);
      toast(`Groups saved with “${shape ? shape.name : sc.name}”.`, true);
    } catch (e) { toast(e.message); }
  } }, "Save groups with this shape"));
  return cards;
}

/* ---------------------------------------------------------------- landing styles */

let landingView = "form";   // on the Return + Land tab: "form" (lights on the formation) or "land" (lights of the return)

const landingStyle = () => (state.landing_style && state.landing_style.id !== "classic" ? styleDef(state.landing_style.id) : null);

function chooseLandingStyle(id) {
  state.landing_style.id = id;
  const def = styleDef(id);
  state.landing_form_layers = def ? def.looks.map((l) => ({ ...newLook(l.effect, l.colors, l.params), blend: l.blend || "NORMAL" })) : [];
  landingView = def ? "form" : "land";
  aimCamera(); refresh();
}

function landingBlock(fixed) {
  const style = landingStyle();
  if (!style) return fixed("landing", "Return + Land", state.landing_layers);
  const on = onLooks(state.landing_form_layers), stages = formStages(style.id), canvas = el("canvas");
  const block = el("div", { class: "tl-scene tl-takeoff" + (selected === "landing" ? " active" : ""), style: "width:230px",
    title: "Landing style: the fleet gathers into this formation, then Skybrush flies it home. Click to change it.", onclick: () => select("landing") },
    canvas,
    el("div", { class: "tl-info" },
      el("div", { class: "name" }, `Landing · ${style.label}`),
      el("div", { class: "meta" }, `${state.landing_style.hold}s hold, then return`),
      el("div", { class: "tl-ramp", style: `background:${on[0] ? rampCss(on[0].colors) : "#222"}` })));
  if (stages) drawThumb(canvas, stages[stages.length - 1].points, on[0] ? on[0].colors[on[0].colors.length - 1] : "#888", 0.5);
  else loadForms();
  return block;
}

function landingTab(body, soft, lightsOnly) {
  const ls = state.landing_style, style = landingStyle();
  const grid = el("div", { class: "style-grid" });
  const tile = (id, label, title, points, color) => {
    const canvas = el("canvas");
    grid.append(el("button", { class: "style-tile" + (ls.id === id ? " active" : ""), title, onclick: () => chooseLandingStyle(id) }, canvas, el("span", {}, label)));
    if (points) drawThumb(canvas, points, color, id === "classic" ? 0 : 0.5); else canvas.width = canvas.height = 150;
  };
  const last = state.scenes.length && shapesById[state.scenes[state.scenes.length - 1].shape_id];
  tile("classic", "Classic", "Fly home straight from the last shape.", last ? last.points : null, "#8b93a7");
  let ready = true;
  for (const def of LIB.takeoff_styles || []) {
    const stages = formStages(def.id);
    if (!stages) ready = false;
    tile(def.id, def.label, def.description, stages ? stages[stages.length - 1].points : null, def.looks[0].colors[def.looks[0].colors.length - 1]);
  }
  if (!ready) loadForms();
  const card = el("div", { class: "card" }, el("div", { class: "card-head" }, el("h3", {}, "Landing style")), grid);
  if (!style) {
    card.append(el("div", { class: "note" }, "Classic: the fleet flies home straight from the last shape. Pick a style to have it gather into a formation first, the mirror image of a takeoff style. Skybrush plans all of the flying."));
    body.append(card);
  } else {
    card.append(el("div", { class: "note" }, style.description + (style.stages.length > 1 ? " Played backwards for the landing, so the show closes as it opened." : "")),
      numberRow("Hold in the sky", ls.hold, 0, 30, 1, (v, done) => { ls.hold = v; save(); if (done) renderTimeline(); }, "s"),
      el("div", { class: "note" }, "Uses the drone spacing and height set for takeoff formations."));
    body.append(card);
    const chip = (label, view) => el("button", { class: "chip" + (landingView === view ? " active" : ""), onclick: () => { landingView = view; aimCamera(); refresh(); } }, label);
    body.append(el("div", { class: "chips" }, chip("Formation lights", "form"), chip("Return lights", "land")));
    if (landingView === "form") {
      body.append(el("div", { class: "note" }, "Lights on the landing formation. The stage shows them on the still formation; no flight is simulated."));
      body.append(...layerCards(state.landing_form_layers, { title: "Formation look", commit: soft }));
      return;
    }
  }
  body.append(el("div", { class: "card" },
    el("div", { class: "card-head" }, el("h3", {}, "Return + Land lights")),
    el("div", { class: "note" }, "These looks play from the last formation until touchdown. " + lightsOnly)));
  body.append(...layerCards(state.landing_layers, { title: "Landing look", fades: "out", commit: soft }));
}

/* ---------------------------------------------------------------- shape tools */

/** Scale, rotate, mirror, tilt or mix the shape of a scene, saved as a new library shape. */
function shapeTools(sc) {
  const src = shapesById[sc.shape_id];
  if (!src) return;
  const n = src.points.length, tilt0 = ((LIB.profile.stage || {}).tilt_deg || 30) * Math.PI / 180;
  const o = { scale: 100, roll: 0, tilt: 0, turn: 0, mirror: false, raise: 0, mix: "", share: 50, keep: true };
  const view = el("canvas", { class: "plan" }), info = el("div", { class: "note" });
  let result = null;
  const rotate = (p, axis, a) => {            // Rodrigues rotation about a unit axis through the origin
    const c = Math.cos(a), s = Math.sin(a), d = axis[0] * p[0] + axis[1] * p[1] + axis[2] * p[2];
    const cr = [axis[1] * p[2] - axis[2] * p[1], axis[2] * p[0] - axis[0] * p[2], axis[0] * p[1] - axis[1] * p[0]];
    return [0, 1, 2].map((k) => p[k] * c + cr[k] * s + axis[k] * d * (1 - c));
  };
  const centreOf = (pts) => [0, 1, 2].map((k) => (Math.min(...pts.map((p) => p[k])) + Math.max(...pts.map((p) => p[k]))) / 2);
  function compute() {
    let pts = src.points.map((p) => p.slice());
    const other = o.mix && shapesById[o.mix];
    if (other) {                                // a blend of two shapes: part of the drones in each
      const take = Math.round(n * (100 - o.share) / 100);
      const a = take >= 1 ? spreadPoints(src.points, Math.max(1, take), 4) : [], b = n - a.length > 0 ? spreadPoints(other.points, n - a.length, 4) : [];
      pts = a.concat(b).map((p) => p.slice());
    }
    const c = centreOf(pts), normal = [Math.cos(tilt0), 0, Math.sin(tilt0)];     // the picture plane faces the audience
    pts = pts.map((p) => {
      let q = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
      if (o.mirror) q[1] = -q[1];
      q = q.map((v) => v * o.scale / 100);
      if (o.roll) q = rotate(q, normal, o.roll * Math.PI / 180);
      if (o.tilt) q = rotate(q, [0, 1, 0], -o.tilt * Math.PI / 180);
      if (o.turn) q = rotate(q, [0, 0, 1], o.turn * Math.PI / 180);
      return [q[0] + c[0], q[1] + c[1], q[2] + c[2] + o.raise];
    });
    let d = closestPair(pts, 1e9);
    const want = Math.min(src.min_spacing, other ? other.min_spacing : 1e9);
    if (o.keep && d < want && d > 0) {          // never closer together than the original
      const k = want / d, c2 = centreOf(pts);
      pts = pts.map((p) => [0, 1, 2].map((i) => (p[i] - c2[i]) * k + c2[i]));
      d = want;
    }
    const lowest = Math.min(...pts.map((p) => p[2]));
    if (lowest < 12) pts = pts.map((p) => [p[0], p[1], p[2] + 12 - lowest]);
    result = pts.map((p) => p.map((v) => Math.round(v * 1000) / 1000));
    const lo = [0, 1, 2].map((k) => Math.min(...result.map((p) => p[k]))), hi = [0, 1, 2].map((k) => Math.max(...result.map((p) => p[k])));
    info.textContent = `Closest drones ${d.toFixed(2)} m. ${(hi[1] - lo[1]).toFixed(0)} m wide, flying at ${lo[2].toFixed(0)}–${hi[2].toFixed(0)} m.` +
      (hi[2] > (state.limits.max_altitude || 150) ? ` Above your ${state.limits.max_altitude} m altitude limit.` : "");
    drawThumb(view, result, "#ffc247", 0);
  }
  const slider = (label, key, min, max, step, unit) => numberRow(label, o[key], min, max, step, (v) => { o[key] = v; compute(); }, unit);
  const mirror = el("input", { type: "checkbox", onchange: () => { o.mirror = mirror.checked; compute(); } });
  const keep = el("input", { type: "checkbox", checked: true, onchange: () => { o.keep = keep.checked; compute(); } });
  const mix = el("select", { onchange: () => { o.mix = mix.value; compute(); } }, el("option", { value: "" }, "Nothing"),
    LIB.shapes.filter((s) => s.id !== src.id).map((s) => el("option", { value: s.id }, s.name)));
  const name = el("input", { type: "text", value: src.name + " edit", style: "width:100%" });
  const saveBtn = el("button", { class: "btn primary", onclick: async () => {
    saveBtn.disabled = true;
    try {
      const saved = await api("/api/shapes", { drone_count: n, name: name.value, points: result });
      await loadLibrary(n);
      if (sc.blender && sc.blender.shape === sc.shape_id && !o.mix) sc.blender.shape = saved.id;      // the drones keep their places, so Blender's colours stay
      sc.shape_id = saved.id; sc.name = saved.name; sc.groups = o.mix ? [] : sc.groups; selSet.clear();
      renderLibrary(); hideModal(); refresh();
      toast(`“${saved.name}” saved to the library and used in this scene.`, true);
    } catch (e) { toast(e.message); saveBtn.disabled = false; }
  } }, "Save as new shape");
  showModal(el("h1", {}, `Shape tools: ${src.name}`),
    el("div", { class: "creator-canvases" },
      el("div", { style: "display:flex;flex-direction:column;gap:8px" },
        slider("Size", "scale", 40, 250, 1, "%"), slider("Rotate", "roll", -180, 180, 1, "°"),
        slider("Lean back / forward", "tilt", -60, 60, 1, "°"), slider("Turn sideways", "turn", -90, 90, 1, "°"),
        slider("Raise / lower", "raise", -60, 60, 1, "m"),
        el("div", { class: "row two" }, el("label", {}, "Mirror"), el("div", {}, mirror)),
        el("div", { class: "row two" }, el("label", {}, "Mix with"), mix),
        slider("Share of the other shape", "share", 10, 90, 5, "%"),
        el("label", { class: "check" }, keep, "Keep drones at least as far apart as now")),
      el("div", {}, view, info)),
    el("div", { class: "row two" }, el("label", {}, "Name"), name),
    el("div", { class: "note" }, "The original shape stays in the library. Paint groups are kept, except when two shapes are mixed."),
    el("div", { class: "actions" }, el("button", { class: "btn", onclick: hideModal }, "Cancel"), saveBtn));
  $("modalCard").classList.add("wide");
  compute();
}

/* ---------------------------------------------------------------- show templates */

const TEMPLATES = [
  { id: "diwali", label: "Diwali", note: "Warm golds and festival colours: lotus takeoff, starburst, galaxy, pyramid, crown.",
    takeoff: "lotus", landing: "wings", transition: ["sparkle", ["#1a0a00", "#ffb400"]],
    scenes: [["starburst", 0, 10, "fireworks", ["#1a0500", "#ff2a00", "#ffd000", "#ffffff"]], ["galaxy", 0, 12, "mandala", ["#3a0010", "#ff6a00", "#ffd000"]],
      ["pyramid", 0, 10, "gradient", ["#5a2600", "#ffb400", "#fff6dc"]], ["crown", 0, 10, "twinkle", ["#ff8a1f", "#fff6dc"]]] },
  { id: "wedding", label: "Wedding", note: "Rose, white and gold: heart takeoff, rainbow gate, diamond, wings.",
    takeoff: "heart", landing: "lotus", transition: ["twinkle", ["#1a0010", "#ffd6e0"]],
    scenes: [["rainbow", 0, 10, "gradient_radial", ["#ffffff", "#ff6fae", "#c2185b"]], ["diamond", 0, 12, "sparkle", ["#7fe7ff", "#ffffff"]],
      ["wings", 1, 12, "gradient_radial", ["#fff6dc", "#ffb400", "#ff6fae"]], ["globe", 0, 10, "breathe", ["#3a0010", "#ff6fae", "#ffffff"]]] },
  { id: "corporate", label: "Corporate", note: "Clean blues and white: sky tower takeoff, globe, double helix, diamond, wave.",
    takeoff: "cylinder", landing: "vortex", transition: ["wipe", ["#000814", "#00c8ff"]],
    scenes: [["globe", 0, 12, "plasma", ["#001a40", "#00a0ff", "#ffffff"]], ["helix", 0, 10, "gradient_flow", ["#00c8ff", "#ffffff", "#0a3cff", "#00c8ff"]],
      ["diamond", 0, 10, "gradient", ["#0a3cff", "#7fe7ff", "#ffffff"]], ["wave", 2, 10, "wave", ["#001a40", "#00c8ff", "#ffffff"]]] },
  { id: "national", label: "National day", note: "Saffron, white and green: a waving takeoff, globe, starburst and wings.",
    takeoff: "wave", landing: "rainbow", transition: ["sparkle", ["#000000", "#ffffff"]],
    scenes: [["globe", 0, 12, "gradient", ["#138808", "#ffffff", "#ff9933"]], ["starburst", 0, 10, "ripple", ["#ff9933", "#ffffff", "#138808"]],
      ["wings", 1, 12, "gradient", ["#138808", "#ffffff", "#ff9933"]], ["pyramid", 0, 10, "gradient", ["#138808", "#ffffff", "#ff9933"]]] },
];

/** Fills a fresh show with the shapes, colours and pacing of a template (all shapes fit any fleet). */
function applyTemplate(id) {
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) return;
  const n = state.drone_count, dir = { gradient: { direction: "b2t" }, wave: { direction: "l2r" }, gradient_flow: { direction: "b2t" } };
  const looks = (def) => def.looks.map((l) => ({ ...newLook(l.effect, l.colors, l.params), blend: l.blend || "NORMAL" }));
  state.takeoff_style.id = t.takeoff; state.takeoff_form_layers = looks(styleDef(t.takeoff));
  state.landing_style.id = t.landing; state.landing_form_layers = looks(styleDef(t.landing));
  state.takeoff.blackout = state.takeoff.mode !== "direct";
  state.transition_look = newLook(t.transition[0], t.transition[1]);
  state.takeoff_layers = [newLook("altitude_bands", ["#000000", t.transition[1][1]])];
  state.scenes = [];
  for (const [style, stage, hold, effect, colors] of t.scenes) {
    const shape = shapesById[`form/${n}/${style}/${stage}`] || shapesById[`form/${n}/${style}/0`];
    if (!shape) continue;
    const sc = newScene(shape);
    sc.hold = hold; sc.layers = [newLook(effect, colors, dir[effect] || {})]; sc.transition = clone(state.transition_look);
    state.scenes.push(sc);
  }
}

/* ---------------------------------------------------------------- start-up */

function studioInit() {
  installSelection();
  $("toolOrbit").onclick = () => { setSelTool("orbit"); selectionChanged(); };
  $("toolRect").onclick = () => { setSelTool("rect"); selectionChanged(); };
  $("toolLasso").onclick = () => { setSelTool("lasso"); selectionChanged(); };
  musicInit();
  $("btnRecord").onclick = recordVideo;
}
