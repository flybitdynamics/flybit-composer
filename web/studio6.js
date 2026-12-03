/* Flybit Composer - safety and real flight times.

   1. Make safe: brings a shape up to the minimum distance without changing
      its design, shows exactly what moved, and keeps the original shape.
   2. Flight area: a box over the launch pad that no drone may leave.
   3. Live planning: while you edit, Skybrush plans the show in Blender in the
      background, so the timeline shows real flight times and the flight check
      is known before any export.
   Uses the helpers of app.js. */
"use strict";

const TOL = 1.05;       // a value within 5% of a limit counts as within it, as in the export check

/* ---------------------------------------------------------------- make a shape safe */

const isTight = (sc) => { const sh = shapesById[sc.shape_id]; return !!sh && sh.min_spacing < state.limits.min_distance - 0.005; };
const tightScenes = () => state.scenes.filter(isTight);
const SAFE_COPY = {};     // "shape id|mode|distance" -> id of the safe copy made in this session

/** Before and after, as the audience sees the shape: grey = was, amber = now, a line where a drone moved. */
function drawCompare(canvas, before, after) {
  const w = canvas.width = 440, h = canvas.height = 400, c = canvas.getContext("2d");
  c.fillStyle = "#07080c"; c.fillRect(0, 0, w, h);
  const all = before.concat(after), flat = (p) => [-p[1], p[2]];       // right of the audience is -Y, up is Z
  let lo = [1e9, 1e9], hi = [-1e9, -1e9];
  for (const p of all) { const q = flat(p); for (let k = 0; k < 2; k++) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); } }
  const s = Math.min((w - 40) / Math.max(hi[0] - lo[0], 1), (h - 40) / Math.max(hi[1] - lo[1], 1));
  const at = (p) => { const q = flat(p); return [w / 2 + (q[0] - (lo[0] + hi[0]) / 2) * s, h / 2 - (q[1] - (lo[1] + hi[1]) / 2) * s]; };
  c.strokeStyle = "rgba(255,255,255,0.35)"; c.lineWidth = 1;
  before.forEach((p, i) => {
    const a = at(p), b = at(after[i]);
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1.2) { c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.stroke(); }
  });
  c.fillStyle = "rgba(150,160,185,0.55)";
  for (const p of before) { const a = at(p); c.beginPath(); c.arc(a[0], a[1], 2.2, 0, 6.283); c.fill(); }
  c.fillStyle = "#ffc247";
  for (const p of after) { const a = at(p); c.beginPath(); c.arc(a[0], a[1], 2.2, 0, 6.283); c.fill(); }
}

const safeSummary = (o) => o.mode === "enlarge"
  ? `design identical · ${Math.round((o.growth - 1) * 100)}% bigger`
  : `${o.moved} drone${o.moved === 1 ? "" : "s"} move, at most ${o.max_move} m` + (o.growth > 1.02 ? ` · ${Math.round((o.growth - 1) * 100)}% bigger` : " · same size");

/** Stores the safe copy in the library and puts it on the scene (and on every scene that uses the same shape). */
async function applySafe(sc, data, option) {
  const key = `${data.shape_id}|${option.mode}|${data.target}`, old = sc.shape_id;
  if (!SAFE_COPY[key] || !shapesById[SAFE_COPY[key]]) {
    const label = data.target > state.limits.min_distance + 0.05 ? "flight-safe" : "safe";
    const saved = await api("/api/shapes", { drone_count: state.drone_count, name: `${data.name.replace(/ (flight-)?safe( \d+)?$/, "")} ${label}`, points: option.points,
      groups: (sc.groups || []).map((g) => ({ name: g.name, indices: g.indices, layers: g.layers, enabled: g.enabled })),
      hold_seconds: (shapesById[old] || {}).hold_seconds,
      clip_from: data.animated ? { id: data.shape_id, scale: option.scale, centre: data.centre } : null });
    SAFE_COPY[key] = saved.id;
    await loadLibrary(state.drone_count);
    if (data.animated && typeof CLIPS !== "undefined") delete CLIPS[saved.id];
  }
  let used = 0;
  for (const other of state.scenes) if (other.shape_id === old) { if (other.blender && other.blender.shape === old) other.blender.shape = SAFE_COPY[key]; other.shape_id = SAFE_COPY[key]; used++; }
  return { id: SAFE_COPY[key], used, spacing: (shapesById[SAFE_COPY[key]] || {}).min_spacing };
}

async function makeSafeDialog(sc, target = state.limits.min_distance) {
  showModal(el("h1", {}, "Working out the safest change…"), el("div", { class: "muted" }, "Measuring the shape."));
  let data;
  try { data = await api("/api/respace", { shape_id: sc.shape_id, drone_count: state.drone_count, target }); }
  catch (e) { hideModal(); return toast(e.message); }
  const inFlight = target > state.limits.min_distance + 0.01;
  // two levels of safety: while the shape holds, or also on the flights in and out
  const levels = el("div", { class: "chips" },
    el("button", { class: "chip" + (inFlight ? "" : " active"), onclick: () => makeSafeDialog(sc) }, `Safe while holding · ${state.limits.min_distance} m`),
    el("button", { class: "chip" + (inFlight ? " active" : ""), onclick: () => makeSafeDialog(sc, safeSpacing()) }, `Safe in flight too · ${safeSpacing()} m`));
  const why = el("div", { class: "note" }, `On the way between two shapes drones cross each other's paths and come closer than they stand in either shape. With ${safeSpacing()} m in both shapes, Skybrush's flight between them keeps your ${state.limits.min_distance} m.`);
  if (data.already_safe) {
    showModal(el("h1", {}, `“${sc.name}” already has this much room`), levels, el("div", { class: "muted" }, `Its closest drones are ${data.min_spacing} m apart.`), why,
      el("div", { class: "actions" }, el("button", { class: "btn primary", onclick: hideModal }, "Close")));
    return;
  }
  let pick = data.recommended;
  const canvas = el("canvas", { class: "compare" }), list = el("div", { class: "safe-options" }), go = el("button", { class: "btn primary" }, "Apply");
  const draw = () => {
    const o = data.options.find((x) => x.mode === pick);
    drawCompare(canvas, data.before, o.points);
    list.replaceChildren(...data.options.map((x) => el("button", { class: "safe-option" + (x.mode === pick ? " active" : ""), onclick: () => { pick = x.mode; draw(); } },
      el("div", { class: "top" }, el("b", {}, x.label), x.mode === data.recommended ? el("span", { class: "rec-badge" }, "Recommended") : null),
      el("div", { class: "what" }, x.note),
      el("div", { class: "facts" }, el("span", { class: "good" }, `closest ${x.min_spacing} m`), el("span", {}, safeSummary(x))),
      x.top > state.limits.max_altitude ? el("div", { class: "warn" }, `Top of the shape would be at ${x.top} m, above your ${state.limits.max_altitude} m limit.`) : null)));
  };
  go.onclick = async () => {
    go.disabled = true;
    try {
      const o = data.options.find((x) => x.mode === pick), done = await applySafe(sc, data, o);
      hideModal(); renderLibrary(); refresh();
      toast(`“${sc.name}” is now ${done.spacing} m apart (${safeSummary(o)}). The original shape is still in the library.`, true);
    } catch (e) { go.disabled = false; toast(e.message); }
  };
  showModal(
    el("h1", {}, `Make “${sc.name}” safe`), levels, inFlight ? why : null,
    el("div", { class: "muted" }, `The closest drones are ${data.min_spacing} m apart; this level needs ${target} m. Pick how to open it up. Grey is the shape now, amber is the result, a line shows each drone that moves.` +
      (data.animated ? " This shape carries its own animation, so it can only be enlarged as a whole: its motion is enlarged with it." : "")),
    el("div", { class: "safe-body" }, canvas, list),
    el("div", { class: "note" }, "A safe copy is added to your library and put on the timeline. Looks, paint groups, motion and timing stay as they are; the original shape is not changed."),
    el("div", { class: "actions" }, el("button", { class: "btn", onclick: hideModal }, "Cancel"), go));
  $("modalCard").classList.add("wide");
  draw();
}

/** Every shape under the limit, each with the change that alters its design least. */
async function fixAllShapes() {
  const todo = tightScenes();
  if (!todo.length) return toast("Every shape already keeps the minimum distance.", true);
  const rows = [], msg = el("div", { class: "muted" }, "");
  showModal(el("h1", {}, "Making every shape safe…"), msg);
  try {
    for (const sc of todo) {
      if (!isTight(sc)) continue;                       // a scene with the same shape was just handled
      msg.textContent = `Working on “${sc.name}”…`;
      const data = await api("/api/respace", { shape_id: sc.shape_id, drone_count: state.drone_count, target: state.limits.min_distance });
      if (data.already_safe) continue;
      const o = data.options.find((x) => x.mode === data.recommended), done = await applySafe(sc, data, o);
      rows.push([sc.name, data.min_spacing, done.spacing, o.label, safeSummary(o)]);
    }
  } catch (e) { toast(e.message); }
  renderLibrary(); refresh();
  showModal(
    el("h1", {}, rows.length ? `${rows.length} shape${rows.length === 1 ? "" : "s"} made safe` : "Nothing needed changing"),
    el("table", { class: "safe-table" }, el("tr", {}, ...["Shape", "Was", "Now", "How", "What changed"].map((t) => el("th", {}, t))),
      ...rows.map((r) => el("tr", {}, el("td", {}, r[0]), el("td", { class: "bad" }, r[1] + " m"), el("td", { class: "good" }, r[2] + " m"), el("td", {}, r[3]), el("td", {}, r[4])))),
    el("div", { class: "note" }, "Each shape got the change that alters its design least. Not happy with one? Press Ctrl+Z, select that shape and use Make safe to choose another way. The original shapes are still in your library."),
    el("div", { class: "actions" }, el("button", { class: "btn primary", onclick: hideModal }, "Done")));
  $("modalCard").classList.add("wide");
}

/** In the inspector of a shape: a warning with the fix, and what Skybrush planned for it. */
function safetyBanner(sc) {
  const box = el("div", { class: "safety-box" }), shape = shapesById[sc.shape_id], info = sceneFlightInfo(sc);
  if (isTight(sc)) {
    box.append(el("div", { class: "safe-banner" },
      el("div", {}, el("b", {}, `Drones ${shape.min_spacing} m apart`), el("div", {}, `Your minimum distance is ${state.limits.min_distance} m.`)),
      el("button", { class: "btn primary", onclick: () => makeSafeDialog(sc) }, "Make safe")));
  }
  const out = fenceExcess(shapePointsNow(sc));
  if (out > 0.05) box.append(el("div", { class: "safe-banner" }, el("div", {}, el("b", {}, `${out.toFixed(1)} m outside the flight area`), el("div", {}, "Move or shrink the shape, or widen the flight area in Show settings."))));
  if (hasMotion(sc) && !(sc.anim && sc.anim.useClip && !CLIPS[sc.shape_id])) {
    const load = sceneLoad(sc);
    if (overLimits(load, TOL) > 1) box.append(el("div", { class: "safe-banner" },
      el("div", {}, el("b", {}, "The motion is faster than your limits"), el("div", {}, loadWords(load) + ". The fix plays it more slowly where it has to; the motion itself stays.")),
      el("button", { class: "btn primary", onclick: () => { const r = paceToLimits(sc); save(); refresh(); toast(!r ? "Already inside the limits." : r.failed ? "It could not be slowed enough." : `Slowed where it was too fast: hold ${Math.round(r.hold0 * 10) / 10} s → ${r.hold} s.`, true); } }, "Fix speed")));
    else if (sc.pace) box.append(el("div", { class: "flight-info" }, el("b", {}, "Motion slowed to your limits"), el("span", {}, (() => { const part = ownTime(sc, sc.hold) / Math.max(sc.pace.hold0, 1e-6), all = Math.ceil(sc.pace.times[sc.pace.times.length - 1]);
        return part < 0.995 ? `${Math.round(part * 100)} % of the motion plays in ${sc.hold} s (all of it needs ${all} s)` : `hold ${sc.pace.hold0} s → ${all} s`; })()),
      el("button", { class: "btn tiny", title: "Play the motion at its own speed again", onclick: () => { removePace(sc); save(); refresh(); } }, "Undo")));
  }
  if (info) box.append(info);
  return box;
}

/* ---------------------------------------------------------------- flight area */

function fenceOf() {
  if (!state.fence) state.fence = { on: false, width: 200, depth: 120, height: Math.min(state.limits.max_altitude || 150, 130) };
  return state.fence;
}

const shapePointsNow = (sc) => (shapesById[sc.shape_id] || { points: [] }).points;

/** How far the given points reach beyond the flight area (0 = inside, or no area set). */
function fenceExcess(points) {
  const f = state.fence;
  if (!f || !f.on) return 0;
  let out = -1e9;
  for (const p of points) out = Math.max(out, Math.abs(p[0]) - f.depth / 2, Math.abs(p[1]) - f.width / 2, p[2] - f.height);
  return points.length ? out : 0;
}

/** Everything the show is known to use before an export: pad, shapes, takeoff and landing formations. */
function showExtent() {
  const t = state.takeoff, ext = { x: (t.rows - 1) * t.grid_spacing / 2, y: (t.columns - 1) * t.grid_spacing / 2, z: 0 };
  const add = (pts) => { for (const p of pts) { ext.x = Math.max(ext.x, Math.abs(p[0])); ext.y = Math.max(ext.y, Math.abs(p[1])); ext.z = Math.max(ext.z, p[2]); } };
  for (const sc of state.scenes) add(shapePointsNow(sc));
  for (const st of [takeoffStyle(), landingStyle()]) { const forms = st && formStages(st.id); if (forms) forms.forEach((f) => add(f.points)); }
  return ext;
}

function fitFence() {
  const f = fenceOf(), ext = showExtent(), up = (v) => Math.ceil(v / 5) * 5;
  f.width = up(ext.y * 2 + 30); f.depth = up(ext.x * 2 + 30); f.height = up(Math.max(ext.z + 15, 30));
}

function fenceCard() {
  const f = fenceOf(), card = el("div", { class: "card" });
  const draw = () => {
    const status = el("div", { class: "note" });
    if (f.on) {
      const worst = state.scenes.map((sc) => [sc.name, fenceExcess(shapePointsNow(sc))]).sort((a, b) => b[1] - a[1])[0];
      const report = currentReport(), measured = report && report.check.fence;
      status.textContent = !worst ? "Add shapes to check them against the area."
        : worst[1] > 0.05 ? `“${worst[0]}” reaches ${worst[1].toFixed(1)} m outside the area.`
        : measured ? (measured.outside > 0.05 ? `The planned flight leaves the area by ${measured.outside} m.` : `The whole planned flight stays inside, ${measured.margin} m to spare.`)
        : `Every shape is inside, ${(-worst[1]).toFixed(1)} m to spare. The flights between them are checked as soon as Skybrush has planned them.`;
      status.style.color = worst && worst[1] > 0.05 || (measured && measured.outside > 0.05) ? "var(--bad)" : "";
    }
    card.replaceChildren(
      el("div", { class: "card-head" }, el("h3", {}, "Flight area"), switchBox(f.on, (v) => { if (v && !f.fitted) { fitFence(); f.fitted = true; } f.on = v; save(); draw(); renderSceneTab(); })),
      ...(f.on ? [
        numberRow("Width", f.width, 20, 600, 5, (v, done) => { f.width = v; save(); if (done) draw(); }, "m"),
        numberRow("Depth", f.depth, 20, 600, 5, (v, done) => { f.depth = v; save(); if (done) draw(); }, "m"),
        numberRow("Ceiling", f.height, 20, 300, 5, (v, done) => { f.height = v; save(); if (done) draw(); }, "m"),
        el("button", { class: "btn", onclick: () => { fitFence(); save(); draw(); } }, "Fit to this show"),
        status] : []),
      el("button", { class: "btn accent", onclick: () => airspaceDesigner() }, "Open the airspace designer"),
      el("div", { class: "note" }, "A box centred on the launch pad that no drone may leave: width across the audience's view, depth towards and away from it. The flight check and the safety report test every moment of the show against it."));
  };
  draw();
  return card;
}

/** Hover layers of the classic takeoff: as Skybrush spaces them, or wide enough for a safe flight out of them. */
function takeoffLayersCard() {
  const wide = (state.takeoff.spacing || 0) >= safeSpacing() - 0.01, pitch = state.takeoff.grid_spacing || 1;
  const grid = (need) => { const k = need <= pitch ? 1 : Math.ceil(need / pitch - 1e-9); return k === 1 ? "one layer" : `${k * k} layers (every ${k === 2 ? "second" : k === 3 ? "third" : k + "th"} drone of a row and of a column, ${Math.round(k * pitch * 100) / 100} m apart)`; };
  return el("div", { class: "card" },
    el("div", { class: "card-head" }, el("h3", {}, "Flight-safe takeoff layers"), switchBox(wide, (v) => {
      if (v) state.takeoff.spacing = safeSpacing(); else delete state.takeoff.spacing;
      save(); })),
    el("div", { class: "note" }, `Off: after lift-off the fleet hovers in ${grid(state.limits.min_distance)}, the regular grid of the classic Skybrush takeoff. On: ${grid(safeSpacing())}, so the flight from the layers into the first shape keeps your ${state.limits.min_distance} m without opening up. The return comes back into the same layers. Speed and style of the takeoff stay the same.`));
}

function reportCard() {
  if (!state.report_info) state.report_info = {};
  const info = state.report_info;
  const field = (label, key, hint) => { const input = el("input", { type: "text", value: info[key] || "", placeholder: hint, oninput: () => { info[key] = input.value; save(); } }); return el("div", { class: "row two" }, el("label", {}, label), input); };
  return el("div", { class: "card" },
    el("div", { class: "card-head" }, el("h3", {}, "Safety report"), switchBox(state.live_plan !== false, (v) => { state.live_plan = v; save(); if (v) planSoon(); renderSummary(); })),
    el("div", { class: "note" }, state.engine === "raghava"
      ? "Switch on: the Raghava engine plans the show in the background while you edit, so the timeline shows real flight times and the flight check is known before you export."
      : "Switch on: Skybrush plans the show in Blender in the background while you edit, so the timeline shows real flight times and the flight check is known before you export."),
    field("Client", "client", "who the show is for"), field("Venue", "venue", "where it flies"), field("Show date", "show_date", "e.g. 12 Dec 2026"),
    field("Pilot in command", "pilot", "name"), field("Prepared by", "prepared_by", "name"),
    el("div", { class: "note" }, "These details are printed on the safety report (PDF) that every export produces."));
}

/* ---------------------------------------------------------------- live planning */

const PLANNER = { key: null, struct: null, report: null, holds: null, pending: null, error: null, timer: null };

const planParts = (withTiming) => [state.planner || "", state.engine || "", state.drone_count, state.takeoff, state.limits, state.takeoff_style.id, state.takeoff_style.hold, state.landing_style.id, state.landing_style.hold,
  formSpacing(), formAltitude(), state.fence && state.fence.on ? [state.fence.width, state.fence.depth, state.fence.height] : 0,
  state.scenes.map((s) => [s.shape_id, s.anim || 0, s.pace ? [s.pace.hold0, s.pace.times.length, s.pace.ease || 0] : 0, withTiming ? [s.hold, s.extra_transition || 0] : (s.anim ? s.hold : 0), s.travel || 0])];
const planKey = () => JSON.stringify(planParts(true));
const structKey = () => JSON.stringify(planParts(false));

function planSoon() {
  clearTimeout(PLANNER.timer);
  if (state.live_plan === false || !state.scenes.length) return;
  PLANNER.timer = setTimeout(runPlan, 1400);
}

async function runPlan() {
  const key = planKey();
  if (key === PLANNER.key || key === PLANNER.pending || !$("modal").hidden && PLANNER.pending) return;
  if (lastJob && lastJob.planKey === key) return;            // an export already measured this very show
  PLANNER.pending = key; PLANNER.error = null;
  planChanged();
  try {
    const payload = { ...state, landing_style: { ...state.landing_style, spacing: formSpacing(), altitude: formAltitude() }, scenes: await scenesForExport() };
    const holds = state.scenes.map((s) => [s.hold, s.extra_transition || 0]), struct = structKey();
    let res = await api("/api/plan", payload), report = res.report;
    while (!report) {
      await new Promise((r) => setTimeout(r, 700));
      if (PLANNER.pending !== key) return;                    // the show changed again; a newer plan is on its way
      const job = await api("/api/jobs/" + res.job);
      if (job.status === "done") report = job.report;
      else if (job.status !== "running") throw new Error(job.message);
    }
    if (PLANNER.pending !== key) return;
    Object.assign(PLANNER, { key, struct, report, holds, pending: null });
  } catch (e) {
    if (PLANNER.pending === key) { PLANNER.pending = null; if (e.message !== "superseded") PLANNER.error = e.message; }
  }
  planChanged();
  if (planKey() !== key) planSoon();
}

/** Redraws what depends on the plan: the timeline row, the summary chip, the inspector. */
function planChanged() {
  renderSummary();
  if (typeof drawAudio === "function") { drawAudio(); updateTime(); }
  const box = document.querySelector(".safety-box"), sc = scene();
  if (box && sc) box.replaceWith(safetyBanner(sc));
  if (typeof liveSoon === "function") liveSoon();
}

/** The measured show as it is now: from the last export if nothing changed since, else from the background plan. */
function currentReport() {
  if (lastJob && lastJob.report && lastJob.planKey === planKey()) return lastJob.report;
  if (PLANNER.report && PLANNER.key === planKey()) return PLANNER.report;
  return null;
}

/** Timeline entries for the schedule: exact when the plan is of this very show; when only holds changed
    since, the planned flights are kept and the holds follow the sliders at once. */
function plannedTimeline() {
  const r = PLANNER.report;
  if (!r || !r.timeline) return null;
  if (PLANNER.key === planKey()) return { timeline: r.timeline, end: r.check.duration, exact: true };
  if (PLANNER.struct !== structKey() || PLANNER.holds.length !== state.scenes.length) return null;
  let shift = 0, k = 0;
  const timeline = r.timeline.map((e) => {
    if (!/^\d+ /.test(e.name) || k >= state.scenes.length) return { ...e, start: e.start + shift, end: e.end + shift };
    const sc = state.scenes[k], was = PLANNER.holds[k++], extra = (sc.extra_transition || 0) - was[1];
    const start = e.start + shift + extra, end = start + sc.hold;
    shift += extra + sc.hold - (e.end - e.start);
    return { ...e, start, end };
  });
  return { timeline, end: r.check.duration + shift, exact: false };
}

const planStatus = () => PLANNER.pending ? (state.planner === "raghava" ? "Raghava is planning the real flight times…" : "Skybrush is planning the real flight times…") : PLANNER.error ? "could not be planned: " + PLANNER.error : state.live_plan === false ? "estimated until the show is exported" : "estimated";

/** What Skybrush planned for one shape: the flight into it and the closest approach. */
function sceneFlightInfo(sc) {
  const r = currentReport(), n = state.scenes.indexOf(sc) + 1;
  if (!r || !r.check.segments) return null;
  const tag = String(n).padStart(2, "0") + " ", fly = r.check.segments.find((g) => g.name.startsWith("to " + tag)), hold = r.check.segments.find((g) => g.name.startsWith(tag));
  if (!fly && !hold) return null;
  const limit = state.limits.min_distance / TOL, bit = (label, g) => g ? el("span", { class: g.min_distance < limit ? "bad" : "good" }, `${label} ${g.min_distance} m`) : null;
  const shape = shapesById[sc.shape_id], cramped = fly && fly.min_distance < limit && shape && shape.min_spacing < safeSpacing() - 0.02;
  return el("div", { class: "flight-info" }, el("b", {}, "Planned by Skybrush"),
    fly ? el("span", {}, `flight in ${Math.round(fly.end - fly.start)} s`) : null, bit("closest in flight", fly), bit("closest while holding", hold),
    cramped ? el("button", { class: "btn tiny", title: "Give the drones of this shape enough room for the flights in and out as well", onclick: () => makeSafeDialog(sc, safeSpacing()) }, "Make the flight safe") : null);
}

/* ---------------------------------------------------------------- fix speed and acceleration

   One button for every place where the planned show passes a speed or acceleration limit. It changes time
   only: an animated shape plays its motion more slowly where it has to (paceToLimits, studio4.js), a flight
   between two shapes gets more seconds. No shape, no motion and no path is altered. Takeoff, return and
   landing keep their own speeds; altitude and distance are not a matter of time and are not touched. */

/** Flights of the checked show that pass a speed or acceleration limit: [{sc, over, seconds, names}], and the parts no button can slow. */
function flightsOverLimits(report) {
  const L = state.limits, byScene = new Map(), fixed = [];
  for (const g of (report && report.check.segments) || []) {
    if (g.max_velocity_xy === undefined || !g.name.startsWith("to ")) continue;
    const over = Math.max(g.max_velocity_xy / L.max_velocity_xy, g.max_velocity_up / L.max_velocity_z, g.max_velocity_down / L.max_velocity_z, Math.sqrt((g.max_acceleration || 0) / L.max_acceleration));
    if (over <= TOL) continue;
    const m = /^to (\d\d) /.exec(g.name), sc = m ? state.scenes[+m[1] - 1] : null;
    if (!sc) { fixed.push(g.name.slice(3)); continue; }
    const row = byScene.get(sc) || { sc, over: 0, seconds: 0 };
    row.over = Math.max(row.over, over); row.seconds += g.end - g.start;
    byScene.set(sc, row);
  }
  return { flights: [...byScene.values()], fixed };
}

/** What "Fix speed and acceleration" would work on right now. */
function speedProblems() {
  const report = currentReport(), { flights, fixed } = flightsOverLimits(report);
  return { scenes: scenesOverLimits(), flights, fixed };
}

async function fixSpeeds() {
  for (const sc of state.scenes) if (hasMotion(sc) && sc.anim && sc.anim.useClip) await getClip(sc.shape_id);
  const todo = speedProblems(), done = [];
  for (const { sc } of todo.scenes) {
    const r = paceToLimits(sc);
    if (r && r.failed) done.push([sc.name, "could not be slowed enough", "bad"]);
    else if (r) done.push([sc.name, `motion slowed where it was too fast: hold ${Math.round(r.hold0 * 10) / 10} s → ${r.hold} s`, `${loadWords(r.before)} → ${loadWords(r.after)}`]);
  }
  for (const f of todo.flights) {
    const more = Math.max(1, Math.ceil(f.seconds * (f.over * 1.05 - 1)));
    if (f.sc.travel) f.sc.travel = Math.ceil(f.sc.travel * f.over * 1.05);
    else f.sc.extra_transition = (f.sc.extra_transition || 0) + more;
    done.push([f.sc.name, `flight into it: ${more} s more`, ""]);
  }
  if (!done.length) return toast("Nothing here can be fixed by giving it more time.", true);
  save(); refresh();
  showModal(el("h1", {}, "Speed and acceleration fixed"),
    el("div", { class: "muted" }, "Only time changed. Every shape, every motion and every path is as it was."),
    el("table", { class: "safe-table" }, ...done.map((d) => el("tr", {}, el("td", {}, d[0]), el("td", { class: d[2] === "bad" ? "bad" : "" }, d[1], d[2] && d[2] !== "bad" ? el("div", { class: "muted" }, d[2]) : null)))),
    el("div", { class: "note" }, "The show is longer now, so lights and music cues after these parts start later. The flight is being checked again: open the safety check in a moment to see the new numbers."),
    el("div", { class: "actions" }, el("button", { class: "btn primary", onclick: hideModal }, "Close")));
}

/** The banner of the safety check that offers the fix, or null when nothing can be fixed with time. */
function speedBanner(report) {
  const p = speedProblems(), rows = report ? checkRows(report) : [], L = state.limits;
  const names = [...p.scenes.map((x) => `${x.sc.name} (its motion: ${loadWords(x.load)})`), ...p.flights.map((f) => `flight into ${f.sc.name}`)];
  const out = [];
  if (names.length) out.push(el("div", { class: "safe-banner" },
    el("div", {}, el("b", {}, "Faster than your limits"), el("div", {}, names.join(", ") + ". The fix gives these parts more time; shapes and motions stay as they are.")),
    el("button", { class: "btn primary", onclick: fixSpeeds }, "Fix speed and acceleration")));
  if (p.fixed.length) out.push(el("div", { class: "note" }, `${p.fixed.join(", ")}: over a limit, but takeoff, return and landing keep their own speeds. Raise the limit or leave them as they are.`));
  if (report && report.check.max_altitude > L.max_altitude) out.push(el("div", { class: "note" }, "Altitude is not a matter of time: lower or shrink the shape that flies too high, or raise Max altitude in Show settings."));
  return out;
}

/* ---------------------------------------------------------------- the safety chip and panel */

function checkRows(report) {
  const c = report.check, L = c.limits, rows = [];
  if (c.min_distance !== null && c.min_distance !== undefined) rows.push(["Distance between drones", `min ${L.min_distance} m`, `${c.min_distance} m`, c.min_distance >= L.min_distance / TOL]);
  rows.push(["Horizontal speed", `max ${L.max_velocity_xy} m/s`, `${c.max_velocity_xy} m/s`, c.max_velocity_xy <= L.max_velocity_xy * TOL]);
  rows.push(["Climb speed", `max ${L.max_velocity_z} m/s`, `${c.max_velocity_up} m/s`, c.max_velocity_up <= L.max_velocity_z * TOL]);
  rows.push(["Descent speed", `max ${L.max_velocity_z} m/s`, `${c.max_velocity_down} m/s`, c.max_velocity_down <= L.max_velocity_z * TOL]);
  // measured since 2026-12-02; a flight check made before that has no number for it
  if (c.max_acceleration !== undefined && L.max_acceleration) rows.push(["Acceleration", `max ${L.max_acceleration} m/s²`, `${c.max_acceleration} m/s²`, c.max_acceleration <= L.max_acceleration * TOL]);
  rows.push(["Altitude", `max ${L.max_altitude} m`, `${c.max_altitude} m`, c.max_altitude <= L.max_altitude]);
  if (c.fence) rows.push(["Flight area", "stay inside", c.fence.outside > 0.05 ? `${c.fence.outside} m outside` : `inside, ${c.fence.margin} m spare`, c.fence.outside <= 0.05]);
  return rows;
}

function safetyChip() {
  if (!state.scenes.length) return document.createTextNode("");
  const tight = tightScenes().length, report = currentReport();
  let cls = "wait", text = "Flight not checked yet";
  const live = typeof liveBad === "function" ? liveBad().length : 0;
  if (live) { cls = "bad"; text = `${live} problem${live === 1 ? "" : "s"}`; }
  else if (tight) { cls = "bad"; text = `${tight} shape${tight === 1 ? "" : "s"} too tight`; }
  else if (report) {
    const failed = checkRows(report).filter((r) => !r[3]);
    cls = failed.length ? "bad" : "good";
    text = failed.length ? `${failed.length} check${failed.length === 1 ? "" : "s"} failed` : `Flight safe · ${report.check.min_distance} m`;
  } else if (PLANNER.pending) text = "Checking the flight…";
  else if (PLANNER.error) { cls = "bad"; text = "Flight check failed"; }
  return el("button", { class: "safety-chip " + cls, title: "Open the safety check of this show", onclick: safetyPanel }, el("i", {}), text);
}

function safetyPanel() {
  const report = currentReport(), tight = tightScenes(), L = state.limits;
  const pdf = lastJob && lastJob.report && lastJob.report.files.safety_report;
  const limit = L.min_distance / TOL;
  showModal(
    el("h1", {}, "Safety check"),
    tight.length ? el("div", { class: "safe-banner" },
      el("div", {}, el("b", {}, `${tight.length} shape${tight.length === 1 ? " has" : "s have"} drones closer than ${L.min_distance} m`), el("div", {}, tight.map((s) => `${s.name} (${shapesById[s.shape_id].min_spacing} m)`).join(", "))),
      el("button", { class: "btn primary", onclick: fixAllShapes }, tight.length === 1 ? "Make it safe" : "Make all safe")) : null,
    ...speedBanner(report),
    typeof livePanelRows === "function" && LIVE.issues.length ? el("details", { class: "segments", open: true }, el("summary", {}, `Everything that needs attention right now (${LIVE.issues.length})`), ...livePanelRows()) : null,
    report ? el("table", { class: "safe-table" }, el("tr", {}, ...["Check", "Limit", "Measured", ""].map((t) => el("th", {}, t))),
      ...checkRows(report).map((r) => el("tr", {}, el("td", {}, r[0]), el("td", {}, r[1]), el("td", { class: r[3] ? "" : "bad" }, r[2]), el("td", {}, el("span", { class: "pill " + (r[3] ? "good" : "bad") }, r[3] ? "PASS" : "CHECK")))))
      : el("div", { class: "muted" }, PLANNER.pending ? "Skybrush is planning the show in Blender; the flight check follows in a few seconds." : PLANNER.error ? "The show could not be planned: " + PLANNER.error
        : state.live_plan === false ? "Live planning is switched off (Show settings, Safety report). Export the show to check the flight." : "The flight has not been checked yet."),
    report && report.check.segments ? el("details", { class: "segments", open: report.check.segments.some((g) => g.min_distance < limit) }, el("summary", {}, "Closest distance in each part of the show"),
      el("table", {}, report.check.segments.map((g) => el("tr", { class: g.min_distance < limit ? "bad" : "" },
        el("td", {}, g.name.startsWith("to ") ? "Flight " + g.name : "Hold: " + g.name), el("td", {}, fmt(g.start) + "–" + fmt(g.end)), el("td", {}, g.min_distance + " m"))))) : null,
    el("div", { class: "note" }, report ? "Measured on the show as Skybrush planned it in Blender" + (report.check.sample_fps ? `, sampled ${report.check.sample_fps} times a second` : "") + ". A value within 5% of a limit counts as within it."
      : "Shapes are checked at once; the flights between them need Skybrush's plan."),
    el("div", { class: "actions" },
      pdf ? el("a", { class: "btn", href: `/api/files/${lastJob.id}/${pdf}?view=1`, target: "_blank" }, "Open safety report (PDF)") : el("span", { class: "muted" }, "The PDF safety report comes with every export."),
      el("button", { class: "btn", title: "The show box, the hard fence and the ground a failed drone could reach", onclick: () => airspaceDesigner() }, "Airspace…"),
      el("button", { class: "btn", title: "What happens to the show when one drone stops, lands, falls or runs late", onclick: () => rehearsalDialog() }, "Rehearse failures…"),
      el("button", { class: "btn primary", onclick: hideModal }, "Close")));
}

/** Before an export: offer to fix shapes that are too tight. Resolves true to go on with the export. */
function confirmTightShapes() {
  const tight = tightScenes();
  if (!tight.length) return Promise.resolve(true);
  return new Promise((resolve) => {
    showModal(
      el("h1", {}, `${tight.length} shape${tight.length === 1 ? " is" : "s are"} under your minimum distance`),
      el("div", { class: "muted" }, tight.map((s) => `${s.name} (${shapesById[s.shape_id].min_spacing} m)`).join(", ") + `. Your limit is ${state.limits.min_distance} m.`),
      el("div", { class: "note" }, "Make them safe first: each shape gets the change that alters its design least, and you see exactly what moved."),
      el("div", { class: "actions" },
        el("button", { class: "btn", onclick: () => { hideModal(); resolve(false); } }, "Cancel"),
        el("button", { class: "btn", onclick: () => resolve(true) }, "Export as it is"),
        el("button", { class: "btn primary", onclick: async () => { await fixAllShapes(); resolve(false); } }, "Make all safe")));
  });
}
