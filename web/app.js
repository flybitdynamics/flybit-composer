/* Flybit Composer - front end (no dependencies). */
"use strict";

const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined && v !== false) node.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined) node.append(kid);
  return node;
};

const STORE_KEY = "flybit-composer-project-v1";
let LIB = { shapes: [], effects: [], palettes: [], profile: {}, drone_counts: [] };
let shapesById = {};
let effectsById = {};
let state = null;        // the project
let selected = null;     // uid of the selected scene, "takeoff", "landing", or "t:<uid>" (transition into that scene)
let sourceFilter = "All";
let lastJob = null;      // last finished export
let FORMS = null;        // takeoff formations of every style for the current fleet: { key, forms }
let takeoffView = "form"; // on the Takeoff tab: "lift" (lights on the grid) or "form" (lights on the formation)
let takeoffStage = -1;   // which formation of a multi-formation style is shown (-1 = the last one)
let screenXY = new Float32Array(0);   // where each drone of the scene on the stage is drawn (for picking)
const selSet = new Set();             // drones picked on the stage (indices into the shape)
let swapTarget = null;                // scene whose shape the next library click replaces

/* ---------------------------------------------------------------- state */

const uid = () => Math.random().toString(36).slice(2, 9);
const clone = (o) => JSON.parse(JSON.stringify(o));

function defaultParams(effectId) {
  const out = {};
  for (const p of effectsById[effectId].params) out[p.key] = p.default;
  return out;
}

function newLook(effect, colors, params = {}) {
  return { effect, params: { ...defaultParams(effect), ...params }, colors: colors.slice(), fade_in: 1.5, fade_out: 1.5, enabled: true, blend: "NORMAL" };
}

function newProject(count) {
  return {
    name: "New drone show",
    drone_count: count,
    crossfade: 1.5,
    takeoff: { altitude: LIB.profile.takeoff_altitude || 6, grid_spacing: LIB.profile.grid_spacing || 1, mode: "layers", ...padFor(count) },
    limits: { ...(LIB.profile.limits || {}) },
    takeoff_layers: [newLook("twinkle", ["#000000", "#fff1d6"])],
    takeoff_style: { id: "classic", hold: 5, spacing: LIB.takeoff_spacing || 3, altitude: stageAltitude() },
    takeoff_form_layers: [],
    landing_style: { id: "classic", hold: 4 },
    landing_form_layers: [],
    music: null,
    transition_look: newLook("sparkle", ["#1a0a00", "#ffb400"]),
    landing_layers: [newLook("breathe", ["#000000", "#fff1d6"])],
    scenes: [],
  };
}

function newScene(shape) {
  const palette = LIB.palettes[state.scenes.length % LIB.palettes.length];
  return {
    uid: uid(), shape_id: shape.id, name: shape.name,
    hold: Math.round(shape.hold_seconds || 12), extra_transition: 0,
    layers: [newLook("gradient", palette.colors, { direction: "b2t" })],
    reveal: null,
    groups: clone(shape.groups || []).map((g) => ({ ...g, uid: uid() })),
    anim: shape.animation ? { ...blankAnim(), useClip: true } : null,      // a shape imported with its motion plays it
    transition: clone((state.scenes[state.scenes.length - 1] || {}).transition || state.transition_look),
  };
}

function save() {
  const snap = JSON.stringify(state);
  try { localStorage.setItem(STORE_KEY, snap); } catch (e) { /* storage may be unavailable */ }
  historyNote(snap);
  planSoon();          // Skybrush re-plans the changed show in the background
  if (typeof liveSoon === "function") liveSoon();          // and the live safety list follows
}

/* ---------------------------------------------------------------- undo and redo */

// Every change of the project passes through save(), so the history lives there:
// the project as it was before each change, up to 150 steps. Changes that follow
// each other quickly (dragging a slider, typing) count as one step.
const HIST = { undo: [], redo: [], now: null, sel: null, open: false, timer: null, busy: false, asked: new Set() };

function historyNote(snap) {
  if (HIST.busy) return;
  if (HIST.now === null || snap === HIST.now) { HIST.now = snap; HIST.sel = selected; return; }
  if (!HIST.open) {
    HIST.undo.push({ snap: HIST.now, sel: HIST.sel });
    if (HIST.undo.length > 150) HIST.undo.shift();
    HIST.redo.length = 0;
    HIST.open = true;
  }
  HIST.now = snap; HIST.sel = selected;
  clearTimeout(HIST.timer);
  HIST.timer = setTimeout(() => { HIST.open = false; }, 700);
  historyButtons();
}

function historyButtons() {
  for (const [id, list, word] of [["btnUndo", HIST.undo, "Undo"], ["btnRedo", HIST.redo, "Redo"]]) {
    const b = $(id);
    if (b) { b.disabled = !list.length; b.title = `${word} (${id === "btnUndo" ? "Ctrl+Z" : "Ctrl+Y"})` + (list.length ? ` · ${list.length} step${list.length === 1 ? "" : "s"}` : ""); }
  }
}

async function historyGo(from, to, word) {
  if (HIST.busy) return;
  if (!from.length) return toast(`Nothing to ${word}.`, true);
  save();                                   // a change still being typed becomes its own step first
  clearTimeout(HIST.timer); HIST.open = false;
  HIST.busy = true;
  try {
    to.push({ snap: HIST.now, sel: selected });
    const step = from.pop(), next = JSON.parse(step.snap);
    if (next.drone_count !== state.drone_count) { await loadLibrary(next.drone_count); FORMS = null; renderLibrary(); }
    state = next;
    state.scenes = state.scenes.filter((sc) => shapesById[sc.shape_id]);
    HIST.now = step.snap;
    const known = (key) => !!SEGMENTS[key] || state.scenes.some((sc) => sc.uid === key || "t:" + sc.uid === key);
    selected = known(selected) ? selected : known(step.sel) ? step.sel : (state.scenes[0] || {}).uid || null;
    HIST.sel = selected;
    selSet.clear(); swapTarget = null;
    if (flight) exitFlight();
    $("showName").value = state.name;
    fillCounts(); renderShowTab(); aimCamera();
    try { localStorage.setItem(STORE_KEY, step.snap); } catch (e) { /* storage may be unavailable */ }
    const unheard = allClips().filter((c) => !SOUNDS[c.file] && !HIST.asked.has(c.file));      // a sound that came back with the step
    if (unheard.length) { unheard.forEach((c) => HIST.asked.add(c.file)); restoreMusic(); }
    refresh();
  } finally { HIST.busy = false; historyButtons(); }
}

const undo = () => historyGo(HIST.undo, HIST.redo, "undo");
const redo = () => historyGo(HIST.redo, HIST.undo, "redo");

window.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = e.key.toLowerCase(), isUndo = k === "z" && !e.shiftKey, isRedo = k === "y" || (k === "z" && e.shiftKey);
  if (!isUndo && !isRedo) return;
  if (!$("modal").hidden) return;           // dialogs and the animation window keep their own keys
  const t = e.target, typing = t && (t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && ["text", "search", "number", ""].includes(t.type || "")));
  if (typing) return;                       // text boxes undo their own typing
  e.preventDefault();
  if (t && t.blur && t.tagName === "INPUT") t.blur();
  (isUndo ? undo : redo)();
});

const scene = () => state.scenes.find((s) => s.uid === selected) || null;
const SEGMENTS = { takeoff: "Takeoff", landing: "Return + Land" };
/** Scene whose incoming transition is selected, if any. */
const transitionScene = () => (typeof selected === "string" && selected.startsWith("t:") ? state.scenes.find((s) => "t:" + s.uid === selected) || null : null);
const isOn = (look) => !!look && look.enabled !== false;
const onLooks = (list) => (list || []).filter(isOn);

/** Brings projects saved by older versions up to the current shape. */
function migrate(p) {
  for (const [list, single] of [["takeoff_layers", "takeoff_look"], ["landing_layers", "landing_look"]]) {
    if (!Array.isArray(p[list])) p[list] = p[single] ? [p[single]] : [];
    delete p[single];
  }
  if (!p.transition_look) p.transition_look = { ...newLook("sparkle", ["#1a0a00", "#ffb400"]), enabled: false };
  for (const sc of p.scenes || []) if (!sc.transition) sc.transition = clone(p.transition_look);
  p.takeoff = { altitude: LIB.profile.takeoff_altitude || 6, grid_spacing: LIB.profile.grid_spacing || 1, mode: "layers", ...(p.takeoff || {}) };
  if (!p.takeoff.columns || !p.takeoff.rows || p.takeoff.columns * p.takeoff.rows < p.drone_count) Object.assign(p.takeoff, padFor(p.drone_count));
  p.limits = p.limits || { ...(LIB.profile.limits || {}) };
  // the classic return descends at up to about 2.15 m/s: shows still on the old 2.0 limit move to the current one, once
  if (!p.limits_rev) { if (p.limits.max_velocity_z === 2 && LIB.profile.limits) p.limits.max_velocity_z = LIB.profile.limits.max_velocity_z; p.limits_rev = 2; }
  p.takeoff_style = { id: "classic", hold: 5, spacing: LIB.takeoff_spacing || 3, altitude: stageAltitude(), ...(p.takeoff_style || {}) };
  p.landing_style = { id: "classic", hold: 4, ...(p.landing_style || {}) };
  if (!styleDef(p.landing_style.id)) p.landing_style.id = "classic";
  if (!Array.isArray(p.landing_form_layers)) p.landing_form_layers = [];
  for (const sc of p.scenes || []) if (!Array.isArray(sc.groups)) sc.groups = [];
  if (!styleDef(p.takeoff_style.id)) p.takeoff_style.id = "classic";
  if (!Array.isArray(p.takeoff_form_layers)) p.takeoff_form_layers = [];
  return p;
}

/* ---------------------------------------------------------------- takeoff styles */

const stageAltitude = () => ((LIB.profile && LIB.profile.stage) || {}).centre_altitude || 88;
const styleDef = (id) => (LIB.takeoff_styles || []).find((s) => s.id === id) || null;
/** The chosen takeoff style, or null for the classic takeoff straight into the first shape. */
const takeoffStyle = () => (state.takeoff_style && state.takeoff_style.id !== "classic" ? styleDef(state.takeoff_style.id) : null);
/** Formations must be this far apart for Skybrush's transitions to keep the safety distance. */
const safeSpacing = () => Math.round(((state.limits && state.limits.min_distance) || 2) * 1.45 * 100) / 100;
const formSpacing = () => Math.max(state.takeoff_style.spacing || 3, safeSpacing());
const formTop = () => ((state.limits && state.limits.max_altitude) || 150) - 15;
const formAltitude = () => state.takeoff_style.altitude || stageAltitude();
const formsKey = () => `${state.drone_count}|${formSpacing()}|${formTop()}|${formAltitude()}`;

/** Loads the formations of every takeoff style for this fleet size (the server caches them). */
async function loadForms() {
  const key = formsKey();
  if (FORMS && FORMS.key === key) return FORMS;
  if (loadForms.pending === key) return null;
  loadForms.pending = key;
  try {
    const data = await api(`/api/takeoff-forms?count=${state.drone_count}&spacing=${formSpacing()}&top=${formTop()}&altitude=${formAltitude()}`);
    if (formsKey() === key) FORMS = { key, forms: data.forms };
  } catch (e) { toast(e.message); }
  loadForms.pending = null;
  if (FORMS && FORMS.key === key) { renderTimeline(); if (SEGMENTS[selected]) renderSceneTab(); }
  return FORMS;
}
const formStages = (id) => (FORMS && FORMS.key === formsKey() && FORMS.forms[id]) || null;

function chooseTakeoffStyle(id) {
  state.takeoff_style.id = id;
  const def = styleDef(id);
  // every style brings its own colours; they stay fully editable afterwards
  state.takeoff_form_layers = def ? def.looks.map((l) => ({ ...newLook(l.effect, l.colors, l.params), blend: l.blend || "NORMAL" })) : [];
  takeoffView = def ? "form" : "lift";
  takeoffStage = -1;
  aimCamera();
  refresh();
}

/** Camera that suits what the stage shows: 3D forms a little from the side, the grid from above. */
function aimCamera() {
  if ((selected === "takeoff" && takeoffStyle() && takeoffView === "form") || (selected === "landing" && landingStyle() && landingView === "form")) { cam.yaw = 0.45; cam.pitch = 0.22; }
  else if (SEGMENTS[selected]) { cam.yaw = 0; cam.pitch = 0.75; }
  else { cam.yaw = 0; cam.pitch = 0; }
}

function select(key) {
  const changed = !!SEGMENTS[selected] !== !!SEGMENTS[key] || !!SEGMENTS[key] || !!SEGMENTS[selected];
  if (selected !== key) selSet.clear();
  selected = key;
  if (changed) aimCamera();
  exitFlight(); refresh();
}

/* ---------------------------------------------------------------- colour */

const hexToRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const toLin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const toSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

/** Blender colour ramps interpolate in linear light; do the same so the preview matches. */
function makeRamp(colors) {
  const stops = (colors.length === 1 ? [colors[0], colors[0]] : colors).map((c) => hexToRgb(c).map(toLin));
  const table = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const x = (i / 255) * (stops.length - 1);
    const a = Math.min(Math.floor(x), stops.length - 2);
    const t = x - a;
    for (let k = 0; k < 3; k++) {
      table[i * 3 + k] = Math.round(255 * toSrgb(stops[a][k] + (stops[a + 1][k] - stops[a][k]) * t));
    }
  }
  return table;
}

const rampCss = (colors) => `linear-gradient(90deg, ${(colors.length > 1 ? colors : [colors[0], colors[0]]).join(",")})`;

/* ---------------------------------------------------------------- api */

async function api(path, body) {
  const res = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error || "Request failed");
  return data;
}

function toast(message, ok = false) {
  const t = $("toast");
  t.className = "toast" + (ok ? " ok" : "");
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 6000);
}

async function loadLibrary(count) {
  LIB = await api("/api/library" + (count ? "?count=" + count : ""));
  shapesById = Object.fromEntries(LIB.shapes.map((s) => [s.id, s]));
  effectsById = Object.fromEntries(LIB.effects.map((e) => [e.id, e]));
}

/* ---------------------------------------------------------------- thumbnails */

function drawThumb(canvas, points, color = "#ffc247", turn = 0) {
  const size = 150;
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#07080c";
  ctx.fillRect(0, 0, size, size);
  // front view, or (turn > 0) seen a little from the side and above so 3D forms read as 3D
  const cy = Math.cos(turn), sy = Math.sin(turn), tip = turn ? 0.3 : 0, cp = Math.cos(tip), sp = Math.sin(tip);
  const flat = points.map((p) => {
    const right = -p[1] * cy + p[0] * sy, depth = p[1] * sy + p[0] * cy;
    return [right, p[2] * cp - depth * sp];
  });
  let lo = [1e9, 1e9], hi = [-1e9, -1e9];
  for (const p of flat) {
    lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1])];
    hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1])];
  }
  const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], 1);
  const k = (size - 24) / span;
  const ox = (size - (hi[0] - lo[0]) * k) / 2, oy = (size - (hi[1] - lo[1]) * k) / 2;
  const dot = points.length > 1500 ? 0.7 : points.length > 500 ? 1.0 : points.length > 220 ? 1.3 : 1.7;
  ctx.fillStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = points.length > 500 ? 0 : 4;
  for (const p of flat) {
    ctx.beginPath();
    ctx.arc(ox + (p[0] - lo[0]) * k, size - oy - (p[1] - lo[1]) * k, dot, 0, 6.283);
    ctx.fill();
  }
}

/* ---------------------------------------------------------------- library panel */

function renderLibrary() {
  const sources = ["All", ...new Set(LIB.shapes.map((s) => s.source))];
  if (!sources.includes(sourceFilter)) sourceFilter = "All";
  $("shapeSources").replaceChildren(...sources.map((src) =>
    el("button", { class: "chip" + (src === sourceFilter ? " active" : ""), onclick: () => { sourceFilter = src; renderLibrary(); } }, src)));
  const query = $("shapeSearch").value.trim().toLowerCase();
  const limit = (state.limits && state.limits.min_distance) || 2;
  const grid = $("shapeGrid");
  grid.replaceChildren();
  for (const shape of LIB.shapes) {
    if (sourceFilter !== "All" && shape.source !== sourceFilter) continue;
    if (query && !shape.name.toLowerCase().includes(query)) continue;
    const canvas = el("canvas");
    const tight = shape.min_spacing < limit;
    const card = el("button", { class: "shape", title: `${shape.name} - closest drones ${shape.min_spacing} m apart`, onclick: () => addScene(shape) },
      canvas,
      el("span", { class: "badge" + (tight ? " warn" : "") }, `${shape.min_spacing} m`),
      shape.animation ? el("span", { class: "badge anim", title: `Animated in Blender: ${shape.animation.duration.toFixed(1)} s of motion comes with this shape` }, "▶") : null,
      el("div", { class: "label" }, shape.name));
    grid.append(card);
    drawThumb(canvas, shape.points);
  }
  if (!grid.children.length) grid.append(el("div", { class: "empty", style: "grid-column:1/-1" }, "No shapes match."));
}

function addScene(shape) {
  const swap = swapTarget && state.scenes.find((s) => s.uid === swapTarget);
  swapTarget = null;
  if (swap) {     // replace the shape of a scene, keeping its timing and looks
    swap.shape_id = shape.id; swap.name = shape.name;
    swap.groups = clone(shape.groups || []).map((g) => ({ ...g, uid: uid() }));
    swap.anim = shape.animation ? { ...blankAnim(), useClip: true } : (swap.anim ? { ...swap.anim, useClip: false } : null);
    selected = swap.uid; selSet.clear();
    return refresh();
  }
  const sc = newScene(shape);
  state.scenes.push(sc);
  selected = sc.uid;
  refresh();
}

/* ---------------------------------------------------------------- timeline */

let dragUid = null;

function renderTimeline() {
  const tl = $("timeline");
  tl.replaceChildren();
  const fixed = (key, title, layers) => {
    const on = onLooks(layers);
    return el("div", { class: "tl-fixed" + (selected === key ? " active" : ""), title: "Flight planned by Skybrush. Click to edit the lights.", onclick: () => select(key) },
      el("b", {}, title), on.length ? `${on.length} look${on.length > 1 ? "s" : ""}` + (blenderSegmentOn(key) ? " on Blender colors" : "") : blenderSegmentOn(key) ? "Blender colors" : "lights off",
      el("div", { class: "tl-ramp", style: `width:70%;background:${on.length ? rampCss(on[on.length - 1].colors) : "#222"}` }));
  };
  // with a takeoff style the Takeoff block shows the formation the fleet flies into
  const takeoffBlock = () => {
    const style = takeoffStyle();
    if (!style) return fixed("takeoff", "Takeoff", state.takeoff_layers);
    const on = onLooks(state.takeoff_form_layers), stages = formStages(style.id), canvas = el("canvas");
    const block = el("div", { class: "tl-scene tl-takeoff" + (selected === "takeoff" ? " active" : ""), style: "width:230px",
      title: "Takeoff style: Skybrush lifts the fleet off the grid and flies it into this formation. Click to change it.", onclick: () => select("takeoff") },
      canvas,
      el("div", { class: "tl-info" },
        el("div", { class: "name" }, `Takeoff · ${style.label}`),
        el("div", { class: "meta" }, `${state.takeoff_style.hold}s hold` + (style.stages.length > 1 ? ` · ${style.stages.length} formations` : "")),
        el("div", { class: "tl-ramp", style: `background:${on[0] ? rampCss(on[0].colors) : "#222"}` })));
    if (stages) drawThumb(canvas, stages[stages.length - 1].points, on[0] ? on[0].colors[on[0].colors.length - 1] : "#888", 0.5);
    else loadForms();
    return block;
  };
  // gap before scene `sc`: the first one belongs to the takeoff, the one after the last shape to the landing
  const gap = (text, key, look) => el("div", { class: "tl-gap" + (selected === key ? " active" : "") + (!look || isOn(look) ? "" : " off"),
    title: "Flight planned automatically by Skybrush. Click to edit the lights of this part.", onclick: () => select(key) },
    look && isOn(look) ? el("div", { class: "tl-ramp", style: `width:30px;background:${rampCss(look.colors)}` }) : null, text);
  tl.append(takeoffBlock());
  const styled = !!takeoffStyle();
  state.scenes.forEach((sc, i) => {
    // after a takeoff formation the first gap is a real transition with its own look
    const own = i > 0 || styled;
    tl.append(gap(travelLabel(sc), own ? "t:" + sc.uid : "takeoff", own ? sc.transition : null));
    const shape = shapesById[sc.shape_id];
    const canvas = el("canvas");
    const on = onLooks(sc.layers);
    const onScreen = screenOn(sc), fromBlender = !onScreen && blenderColorsOn(sc), strip = on.length ? null : onScreen ? screenRampCss(sc) : fromBlender ? blenderRampCss(sc) : null;
    const block = el("div", {
      class: "tl-scene" + (sc.uid === selected ? " active" : ""), draggable: "true",
      style: `width:${Math.max(220, 150 + sc.hold * 6)}px`,
      onclick: () => select(sc.uid),
      ondragstart: () => { dragUid = sc.uid; },
      ondragover: (e) => { e.preventDefault(); block.classList.add("dragover"); },
      ondragleave: () => block.classList.remove("dragover"),
      ondrop: (e) => {
        e.preventDefault();
        const from = state.scenes.findIndex((s) => s.uid === dragUid);
        if (from < 0 || from === i) return;
        const [moved] = state.scenes.splice(from, 1);
        state.scenes.splice(i, 0, moved);
        refresh();
      },
    },
      canvas,
      el("div", { class: "tl-info" },
        el("div", { class: "name" }, `${i + 1}. ${sc.name}`),
        el("div", { class: "meta" }, `${Math.round(sc.hold * 10) / 10}s hold` + (isOn(sc.reveal) ? " · reveal" : "") + (hasMotion(sc) ? " · animated" : "") + (onScreen ? " · " + (sc.screen.frames > 1 ? "video" : "picture") + " on drones" : fromBlender ? " · Blender colors" : "") + (on.length > 1 ? ` · ${on.length} layers` : on.length || fromBlender || onScreen ? "" : " · lights off")),
        el("div", { class: "tl-ramp", style: `background:${strip || (on[0] ? rampCss(on[0].colors) : "#222")}` })),
      el("button", { class: "tl-x", title: "Remove", onclick: (e) => { e.stopPropagation(); removeScene(sc.uid); } }, "×"));
    tl.append(block);
    if (shape) drawThumb(canvas, shape.points, on[0] ? on[0].colors[on[0].colors.length - 1] : (onScreen && "#dfe9ff") || (fromBlender && blenderThumbColor(sc)) || "#555");
  });
  tl.append(gap("auto", "landing", null), landingBlock(fixed));
  if (typeof liveDecorate === "function") liveDecorate();
}

function removeScene(id) {
  const i = state.scenes.findIndex((s) => s.uid === id);
  state.scenes.splice(i, 1);
  if (selected === id || selected === "t:" + id) selected = (state.scenes[Math.min(i, state.scenes.length - 1)] || {}).uid || null;
  refresh();
}

/* ---------------------------------------------------------------- inspector widgets */

function numberRow(label, value, min, max, step, onChange, unit = "") {
  const val = el("span", { class: "val" }, value + unit);
  const input = el("input", { type: "range", min, max, step, value,
    oninput: () => { val.textContent = input.value + unit; onChange(parseFloat(input.value), false); },
    onchange: () => onChange(parseFloat(input.value), true) });
  return el("div", { class: "row" }, el("label", {}, label), input, val);
}

function selectRow(label, value, options, onChange) {
  const select = el("select", { onchange: () => onChange(select.value) });
  for (const opt of options) {
    if (opt.group) {
      const group = el("optgroup", { label: opt.group });
      for (const o of opt.items) group.append(el("option", { value: o[0], selected: o[0] === value }, o[1]));
      select.append(group);
    } else select.append(el("option", { value: opt[0], selected: opt[0] === value }, opt[1]));
  }
  return el("div", { class: "row two" }, el("label", {}, label), select);
}

function effectOptions(kind, allowNone) {
  const groups = {};
  for (const e of LIB.effects) if (e.kind === kind) (groups[e.group] = groups[e.group] || []).push([e.id, e.label]);
  const opts = Object.entries(groups).map(([group, items]) => ({ group, items }));
  if (allowNone) opts.unshift(["", allowNone]);
  return opts;
}

/** Editor for one look (effect + params + colours). `commit(structural)` re-renders when needed. */
function lookEditor(look, { kind = "look", colors = true, fades = false, blend = false, commit }) {
  const box = el("div", { style: "display:flex;flex-direction:column;gap:8px" });
  box.append(selectRow("Effect", look.effect, effectOptions(kind), (v) => {
    look.effect = v;
    look.params = defaultParams(v);
    commit(true);
  }));
  const def = effectsById[look.effect];
  if (def.description) box.append(el("div", { class: "note" }, def.description));
  for (const p of def.params) {
    const value = look.params[p.key] ?? p.default;
    if (p.type === "number") box.append(numberRow(p.label, value, p.min, p.max, p.step, (v) => { look.params[p.key] = v; commit(false); }));
    else if (p.type === "choice") box.append(selectRow(p.label, value, p.options, (v) => { look.params[p.key] = v; commit(false); }));
    else if (p.type === "bool") {
      const cb = el("input", { type: "checkbox", checked: !!value, onchange: () => { look.params[p.key] = cb.checked; commit(false); } });
      box.append(el("div", { class: "row two" }, el("label", {}, p.label), el("div", {}, cb)));
    }
  }
  if (colors) {
    const ramp = el("div", { class: "ramp", style: `background:${rampCss(look.colors)}` });
    const wrap = el("div", { class: "colors" });
    look.colors.forEach((c, i) => {
      const input = el("input", { type: "color", value: c, title: i === 0 ? "Colour at 0 (dark end of the effect)" : "Colour stop",
        oninput: () => { look.colors[i] = input.value; ramp.style.background = rampCss(look.colors); commit(false); } });
      wrap.append(input);
    });
    if (look.colors.length < 6) wrap.append(el("button", { class: "btn tiny", title: "Add colour stop", onclick: () => { look.colors.push("#ffffff"); commit(true); } }, "+"));
    if (look.colors.length > 1) wrap.append(el("button", { class: "btn tiny", title: "Remove last colour", onclick: () => { look.colors.pop(); commit(true); } }, "−"));
    const pal = el("select", { title: "Palette", onchange: () => { if (pal.value !== "") { look.colors = LIB.palettes[pal.value].colors.slice(); commit(true); } } },
      el("option", { value: "" }, "Palette…"), LIB.palettes.map((p, i) => el("option", { value: i }, p.name)));
    wrap.append(pal);
    box.append(el("div", { class: "row two" }, el("label", {}, "Colours"), wrap), ramp);
  }
  if (blend) box.append(selectRow("Blend", look.blend || "NORMAL",
    [["NORMAL", "Normal (covers layers below)"], ["SCREEN", "Add glow (screen)"], ["LIGHTEN", "Lighten"], ["MULTIPLY", "Multiply (tint / mask)"]],
    (v) => { look.blend = v; commit(false); }));
  if (fades === true || fades === "in") box.append(numberRow("Fade in", look.fade_in ?? 1.5, 0, 6, 0.25, (v) => { look.fade_in = v; commit(false); }, "s"));
  if (fades === true || fades === "out") box.append(numberRow("Fade out", look.fade_out ?? 1.5, 0, 6, 0.25, (v) => { look.fade_out = v; commit(false); }, "s"));
  return box;
}

const switchBox = (checked, onChange) => {
  const sw = el("input", { type: "checkbox", class: "switch", checked, title: "Turn this light effect on or off", onchange: () => onChange(sw.checked) });
  return sw;
};

/** Cards for a stack of looks (bottom layer first), each with an on/off switch. */
function layerCards(list, { title = "Look", fades = true, commit }) {
  const cards = list.map((layer, i) => {
    const on = isOn(layer);
    return el("div", { class: "card" + (on ? "" : " off") },
      el("div", { class: "card-head" },
        el("h3", {}, list.length > 1 ? `${title} · layer ${i + 1}${i === list.length - 1 ? " (top)" : ""}` : title),
        el("div", { class: "card-tools" },
          i > 0 ? el("button", { class: "btn tiny", title: "Move down", onclick: () => { list.splice(i - 1, 0, list.splice(i, 1)[0]); commit(true); } }, "↓") : null,
          el("button", { class: "btn tiny danger", title: "Remove this layer", onclick: () => { list.splice(i, 1); commit(true); } }, "Remove"),
          switchBox(on, (v) => { layer.enabled = v; commit(true); }))),
      on ? lookEditor(layer, { fades, blend: i > 0, commit }) : el("div", { class: "note" }, "Off: left out of the show. Its settings are kept."));
  });
  if (!onLooks(list).length) cards.push(el("div", { class: "note" }, "No light effect is on here, so the drones stay dark."));
  cards.push(el("button", { class: "btn", onclick: () => { list.push(newLook("twinkle", ["#000000", "#ffffff"])); commit(true); } }, "+ Add look layer"));
  return cards;
}

function renderTransitionTab(body, sc, soft) {
  const i = state.scenes.indexOf(sc), prev = state.scenes[i - 1], style = takeoffStyle();
  if (!prev && !style) { selected = "takeoff"; return renderSegmentTab(body, "takeoff", soft); }
  const look = sc.transition, on = isOn(look);
  body.append(el("div", { class: "card" + (on ? "" : " off") },
    el("div", { class: "card-head" }, el("h3", {}, prev ? `Transition ${i}: ${prev.name} → ${sc.name}` : `From takeoff: ${style.label} → ${sc.name}`), switchBox(on, (v) => { look.enabled = v; soft(true); })),
    on ? lookEditor(look, { commit: soft }) : el("div", { class: "note" }, "Off: drones travel dark in this transition. Its settings are kept."),
    el("div", { class: "note" }, "Lights while the drones fly from one shape to the next. Every transition has its own look. The flight itself is planned only by Skybrush inside Blender. The stage shows the lights on the shape the drones leave, without any movement; watch the real transition in the flight preview after an export.")));
  body.append(el("button", { class: "btn", title: "Copy this look, and its on/off state, to every other transition", onclick: () => {
    for (const other of state.scenes) if (other !== sc) other.transition = clone(look);
    state.transition_look = clone(look);
    soft(true);
  } }, "Use this look for all transitions"));
}

/** Gallery of takeoff styles: the classic takeoff plus every formation style, drawn for this fleet size. */
function takeoffStyleCard(soft) {
  const ts = state.takeoff_style, style = takeoffStyle();
  const grid = el("div", { class: "style-grid" });
  const tile = (id, label, title, points, color) => {
    const canvas = el("canvas");
    const b = el("button", { class: "style-tile" + (ts.id === id ? " active" : ""), title, onclick: () => chooseTakeoffStyle(id) }, canvas, el("span", {}, label));
    grid.append(b);
    if (points) drawThumb(canvas, points, color, id === "classic" ? 0 : 0.5);
    else { canvas.width = canvas.height = 150; }
  };
  const first = state.scenes[0] && shapesById[state.scenes[0].shape_id];
  tile("classic", "Classic", "Lift off and fly straight into the first shape, exactly as before.", first ? first.points : null, "#8b93a7");
  let ready = true;
  for (const def of LIB.takeoff_styles || []) {
    const stages = formStages(def.id);
    if (!stages) ready = false;
    tile(def.id, def.label, def.description, stages ? stages[stages.length - 1].points : null, def.looks[0].colors[def.looks[0].colors.length - 1]);
  }
  if (!ready) loadForms();
  const card = el("div", { class: "card" }, el("div", { class: "card-head" }, el("h3", {}, "Takeoff style")), grid);
  if (!style) {
    card.append(el("div", { class: "note" }, "Classic: the fleet lifts off the grid and flies straight into the first shape. Pick a style to have it rise into a formation first. In every style Skybrush plans all of the flying; the composer only supplies where the drones should end up."));
    return card;
  }
  const stages = formStages(style.id), last = stages && stages[stages.length - 1];
  card.append(el("div", { class: "note" }, style.description),
    numberRow("Hold in the sky", ts.hold, 0, 30, 1, (v, done) => { ts.hold = v; save(); if (done) renderTimeline(); }, "s"),
    numberRow("Drone spacing", formSpacing(), safeSpacing(), 6, 0.1, (v, done) => { ts.spacing = v; save(); if (done) { loadForms(); refresh(); } }, "m"),
    numberRow("Height in the sky", formAltitude(), 25, 120, 1, (v, done) => { ts.altitude = v; save(); if (done) { loadForms(); refresh(); } }, "m"));
  if (last) card.append(el("div", { class: "stats" },
    el("div", { class: "stat" }, el("div", { class: "k" }, "Closest drones"), el("div", { class: "v" }, last.min_spacing + " m")),
    el("div", { class: "stat" }, el("div", { class: "k" }, "Width"), el("div", { class: "v" }, Math.round(Math.max(last.size.width, last.size.depth)) + " m")),
    el("div", { class: "stat" }, el("div", { class: "k" }, "Height"), el("div", { class: "v" }, `${Math.round(last.size.bottom)}–${Math.round(last.size.top)} m`))));
  card.append(el("div", { class: "note" }, `Made for ${state.drone_count} drones; it re-fits itself to any fleet size. ` +
    `Skybrush lifts the fleet off the grid and flies it into ${style.stages.length > 1 ? "these " + style.stages.length + " formations, one after the other" : "this formation"}, then on to your first shape. ` +
    `With ${formSpacing()} m between drones, the transitions between takeoff formations cannot bring two drones closer than ${(formSpacing() / Math.SQRT2).toFixed(2)} m. Every export is still checked.`));
  return card;
}

/** Blackout lift-off: the fleet climbs unlit, the lights come up as it flies into the first formation. */
function blackoutCard(soft) {
  const on = !!state.takeoff.blackout, lifts = state.takeoff.mode !== "direct";
  return el("div", { class: "card" + (on && lifts ? "" : " off") },
    el("div", { class: "card-head" }, el("h3", {}, "Blackout lift-off"), switchBox(on, (v) => { state.takeoff.blackout = v; soft(true); })),
    el("div", { class: "note" }, lifts
      ? "On: the fleet climbs into its hover layers with the lights off and lights up as it leaves them. The audience sees the drones appear in the air and stream straight into the first formation, with the full safety of the Skybrush lift."
      : "Not needed: this show launches straight from the floor."));
}

function renderSegmentTab(body, key, soft) {
  const lightsOnly = "The flight is planned by Skybrush and is not changed here: only the lights are. The stage shows the lights on the takeoff grid; watch the real flight in the flight preview after an export.";
  const fromBlender = blenderSegmentCard(key, soft);
  if (fromBlender) body.append(fromBlender);
  if (key === "takeoff") {
    const style = takeoffStyle();
    body.append(takeoffStyleCard(soft), blackoutCard(soft));
    if (!style) {
      body.append(el("div", { class: "card" },
        el("div", { class: "card-head" }, el("h3", {}, "Takeoff lights")),
        el("div", { class: "note" }, "These looks play from lift-off until the first shape. " + lightsOnly)));
      body.append(...layerCards(state.takeoff_layers, { title: "Takeoff look", fades: "in", commit: soft }));
    } else {
      // two sets of lights: on the way up, and on the formation itself
      const stages = style.stages, shown = takeoffStage < 0 ? stages.length - 1 : Math.min(takeoffStage, stages.length - 1);
      const chip = (label, active, go) => el("button", { class: "chip" + (active ? " active" : ""), onclick: () => { go(); aimCamera(); refresh(); } }, label);
      body.append(el("div", { class: "chips" },
        chip("Lift-off lights", takeoffView === "lift", () => { takeoffView = "lift"; }),
        stages.map((name, i) => chip(stages.length > 1 ? name : "Formation lights", takeoffView === "form" && shown === i, () => { takeoffView = "form"; takeoffStage = i; }))));
      if (takeoffView === "lift") {
        body.append(el("div", { class: "note" }, "From lift-off until the fleet reaches the formation. " + lightsOnly));
        body.append(...layerCards(state.takeoff_layers, { title: "Lift-off look", fades: "in", commit: soft }));
      } else {
        body.append(el("div", { class: "note" }, "Lights on the takeoff formation" + (stages.length > 1 ? "s (all " + stages.length + " share them)" : "") + ". The stage shows them on the still formation; no flight is simulated."));
        body.append(...layerCards(state.takeoff_form_layers, { title: "Formation look", commit: soft }));
        body.append(el("button", { class: "btn", title: "Bring back the colours this style comes with", onclick: () => chooseTakeoffStyle(style.id) }, "Reset to the style's colours"));
      }
    }
  } else landingTab(body, soft, lightsOnly);
  if (!state.scenes.length) body.append(el("div", { class: "note" }, "Add a shape to the timeline: a show needs at least one shape after the takeoff."));
}

/* ---------------------------------------------------------------- inspector: scene */

function renderSceneTab() {
  const body = $("tab-scene");
  body.replaceChildren();
  const sc = scene();
  const soft = (structural) => { save(); if (structural) refresh(); else { renderTimelineSoon(); requestPreview(); } };
  if (!sc && transitionScene()) return renderTransitionTab(body, transitionScene(), soft);
  if (!sc && SEGMENTS[selected]) return renderSegmentTab(body, selected, soft);
  if (!sc) {
    body.append(el("div", { class: "empty" }, "Click a shape in the library to add it to the timeline, then shape its look here. Click Takeoff, a transition or Return + Land in the timeline to set their lights."));
    return;
  }
  const shape = shapesById[sc.shape_id];

  const name = el("input", { type: "text", value: sc.name, oninput: () => { sc.name = name.value; save(); renderTimelineSoon(); updateStageTitle(); } });
  const general = el("div", { class: "card" },
    el("div", { class: "row two" }, el("label", {}, "Name"), name),
    numberRow("Hold in the sky", sc.hold, 2, Math.max(60, Math.ceil(sc.hold), sc.pace ? Math.ceil(sc.pace.times[sc.pace.times.length - 1]) : 0), 1, (v, done) => {
      // keyframes keep their place in the hold: a longer hold plays the same motion more slowly
      if (sc.pace) {
        // the motion was slowed to the limits: it keeps that pace, the hold decides how much of it plays
        const part = setPacedHold(sc, v, done);
        save();
        if (done) { refresh(); if (part < 0.995) toast(`The motion keeps its safe speed: ${Math.round(part * 100)} % of it plays in ${v} s and it comes to rest there. Undo (below) plays all of it at its own speed.`, true); }
        return;
      }
      if (sc.anim && sc.anim.keys) sc.anim.keys.forEach((k) => { k.t = Math.round(k.t * v / Math.max(sc.hold, 0.1) * 10) / 10; });
      sc.hold = v; save(); if (done) refresh();
    }, "s"),
    numberRow("Extra travel time", sc.extra_transition, 0, 20, 1, (v, done) => { sc.extra_transition = v; save(); if (done) renderTimeline(); }, "s"),
    el("div", { class: "note" }, `Skybrush works out the fastest safe transition into this shape; extra travel time slows it down for a calmer move.`));
  body.append(general, screenCard(sc, soft), ...blenderCards(sc, soft), safetyBanner(sc), animateCard(sc));

  // reveal
  const revealOn = isOn(sc.reveal);
  const revealCard = el("div", { class: "card" });
  revealCard.append(el("div", { class: "card-head" }, el("h3", {}, "Reveal"), switchBox(revealOn, (v) => {
    if (sc.reveal) sc.reveal.enabled = v;
    else sc.reveal = { effect: "reveal_wipe", params: defaultParams("reveal_wipe"), duration: 2.5, enabled: true };
    soft(true);
  })));
  if (revealOn) {
    revealCard.append(lookEditor(sc.reveal, { kind: "reveal", colors: false, commit: soft }),
      numberRow("Duration", sc.reveal.duration, 0.5, 10, 0.25, (v) => { sc.reveal.duration = v; soft(false); }, "s"));
  } else revealCard.append(el("div", { class: "note" }, "Off: the look fades in as the drones arrive. On: drones arrive dark and the shape is revealed."));
  body.append(revealCard);

  body.append(...layerCards(sc.layers, { commit: soft }), ...paintGroupCards(sc, soft),
    el("button", { class: "btn", title: "Scale, rotate, mirror or tilt this shape, or mix it with another one", onclick: () => shapeTools(sc) }, "Shape tools"),
    el("button", { class: "btn", title: "Keep the timing and looks, change the shape", onclick: () => { swapTarget = sc.uid; toast("Now click a shape in the library to put it here.", true); } }, "Swap shape"),
    el("button", { class: "btn", onclick: () => {
      const copy = clone(sc); copy.uid = uid();
      state.scenes.splice(state.scenes.indexOf(sc) + 1, 0, copy); selected = copy.uid; refresh();
    } }, "Duplicate scene"));
}

/* ---------------------------------------------------------------- inspector: show settings */

function renderShowTab() {
  const body = $("tab-show");
  body.replaceChildren();
  body.append(
    el("div", { class: "note" }, "Lights for takeoff, each transition and return + land: click those parts in the timeline. The takeoff style is chosen on the Takeoff block; the launch pad is set below."),
    el("div", { class: "card" },
      el("div", { class: "card-head" }, el("h3", {}, "Timing")),
      numberRow("Crossfade", state.crossfade, 0, 5, 0.25, (v) => { state.crossfade = v; save(); }, "s"),
      el("div", { class: "note" }, "How long one look blends into the next around each transition."),
      numberRow("Takeoff altitude", state.takeoff.altitude, 3, 30, 1, (v) => { state.takeoff.altitude = v; save(); }, "m")),
    el("div", { class: "card" },
      el("div", { class: "card-head" }, el("h3", {}, "Launch pad")),
      padEditor(state.takeoff, () => state.drone_count, () => { save(); fillCounts(); if (SEGMENTS[selected]) requestPreview(); }),
      el("div", { class: "note" }, "Return to home brings the fleet back above the pad into the same hover layers it took off into, then lands it. Where the last shape is too far or too tight to fly straight into them, the fleet opens up first and gathers above the pad (Raghava planner; Skybrush's own planner uses wider layers instead)."),
      el("button", { class: "btn", onclick: sitePlan }, "Site plan and flight time")),
    el("div", { class: "card" },
      el("div", { class: "card-head" }, el("h3", {}, "Safety limits")),
      numberRow("Min distance", state.limits.min_distance, 1, 5, 0.1, (v, done) => { state.limits.min_distance = v; save(); if (done) renderLibrary(); }, "m"),
      numberRow("Max speed (horiz.)", state.limits.max_velocity_xy, 2, 15, 0.5, (v) => { state.limits.max_velocity_xy = v; save(); }, ""),
      numberRow("Max speed (vert.)", state.limits.max_velocity_z, 0.5, 6, 0.05, (v) => { state.limits.max_velocity_z = v; save(); }, ""),
      numberRow("Max acceleration", state.limits.max_acceleration, 1, 8, 0.5, (v) => { state.limits.max_acceleration = v; save(); }, ""),
      numberRow("Max altitude", state.limits.max_altitude, 30, 300, 5, (v, done) => { state.limits.max_altitude = v; save(); if (done && takeoffStyle()) loadForms(); }, "m"),
      el("div", { class: "note" }, "New shows start with the house defaults: 1.8 m apart, 2.5 m/s sideways and up or down, 2.5 m/s² acceleration, 120 m high. Flights between shapes are planned inside these limits and every export is checked against them.")),
    engineCard(), plannerCard(), exportCard(), fenceCard(), takeoffLayersCard(), reportCard(), venueCard());
  const imported = blenderShowCard(() => { save(); refresh(); });
  if (imported) body.children[0].after(imported);
}

/* ---------------------------------------------------------------- stage (canvas preview) */

const stage = $("stage");
const ctx = stage.getContext("2d");
const cam = { yaw: 0, pitch: 0 };
let playing = true;
let preview = null;       // { fps, layers:[frames], reveal:frames|null, ramps, points, geo }
let flight = null;        // { fps, count, frames, positions, colors, geo, t, duration }
let clock = 0, lastTick = performance.now();

function geoOf(points) {
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (const p of points) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
  const c = lo.map((v, k) => (v + hi[k]) / 2);
  let r = 1;
  for (const p of points) r = Math.max(r, Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]));
  return { c, r };
}

function project(x, y, z, geo, w, h) {
  // audience looks along +X: right = -Y, up = +Z, depth = +X
  let right = -(y - geo.c[1]), up = z - geo.c[2], depth = x - geo.c[0];
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
  [right, depth] = [right * cy + depth * sy, -right * sy + depth * cy];
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  [up, depth] = [up * cp - depth * sp, up * sp + depth * cp];
  const f = geo.r * 4.5;
  const k = (f / (f + depth)) * (Math.min(w, h) * 0.42 / geo.r);
  return [w / 2 + right * k, h / 2 - up * k, k];
}

function drawDot(x, y, radius, r, g, b, plain) {
  if (r + g + b < 6) {
    ctx.fillStyle = "rgba(120,130,160,0.16)";
    ctx.beginPath(); ctx.arc(x, y, radius * 0.45, 0, 6.283); ctx.fill();
    return;
  }
  if (plain) {   // big fleets: a flat dot per drone keeps the stage smooth
    ctx.fillStyle = `rgba(${r},${g},${b},0.9)`;
    ctx.beginPath(); ctx.arc(x, y, radius * 1.15, 0, 6.283); ctx.fill();
    return;
  }
  const glow = ctx.createRadialGradient(x, y, 0, x, y, radius * 3.2);
  glow.addColorStop(0, `rgba(${r},${g},${b},0.95)`);
  glow.addColorStop(0.25, `rgba(${r},${g},${b},0.55)`);
  glow.addColorStop(1, `rgba(${r},${g},${b},0)`);
  ctx.fillStyle = glow;
  ctx.beginPath(); ctx.arc(x, y, radius * 3.2, 0, 6.283); ctx.fill();
  ctx.fillStyle = `rgba(${Math.min(255, r + 90)},${Math.min(255, g + 90)},${Math.min(255, b + 90)},0.9)`;
  ctx.beginPath(); ctx.arc(x, y, radius * 0.5, 0, 6.283); ctx.fill();
}

/** The drone that was clicked in the flight preview: a ring around it and what is known about it. */
function droneMark(w, h) {
  const s = SKY.spot ? SKY.spot(w, h) : null;
  if (!s || recording) return;
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  if (SKY.mode !== "focus" && s.seen) {
    const r = Math.max(10, Math.min(s.r, 400));
    ctx.strokeStyle = "rgba(255,255,255,0.9)"; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, 6.2832); ctx.stroke();
    ctx.beginPath();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(s.x + dx * (r + 3), s.y + dy * (r + 3)); ctx.lineTo(s.x + dx * (r + 9), s.y + dy * (r + 9)); }
    ctx.stroke();
  }
  const text = `Drone ${s.index + 1} of ${flight.count}   ·   height ${s.pos[2].toFixed(1)} m   ·   speed ${s.speed.toFixed(1)} m/s` + (SKY.mode === "focus" ? "" : "   ·   press Z to look at it");
  ctx.font = "600 12px Segoe UI, sans-serif";
  const tw = ctx.measureText(text).width, x = 16, y = 92;
  ctx.fillStyle = "rgba(8,10,18,0.78)"; ctx.strokeStyle = "rgba(255,255,255,0.16)"; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.roundRect(x, y, tw + 44, 28, 14); ctx.fill(); ctx.stroke();
  const c = s.colour.map((v) => Math.round(Math.min(1, v) * 255));
  ctx.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`; ctx.beginPath(); ctx.arc(x + 16, y + 14, 5.5, 0, 6.2832); ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.5)"; ctx.stroke();
  ctx.fillStyle = "rgba(255,255,255,0.9)"; ctx.textBaseline = "middle"; ctx.fillText(text, x + 30, y + 14.5);
  ctx.restore();
}

function tick(now) {
  const dt = Math.min(0.1, (now - lastTick) / 1000);
  lastTick = now;
  const dpr = window.devicePixelRatio || 1;
  const w = stage.clientWidth, h = stage.clientHeight;
  if (stage.width !== Math.round(w * dpr) || stage.height !== Math.round(h * dpr)) { stage.width = Math.round(w * dpr); stage.height = Math.round(h * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.globalCompositeOperation = "lighter";

  if (flight && SKY.ok) {
    // the exported show as the audience will see it: a night scene drawn on the graphics card
    if (playing) flight.t = (flight.t + dt) % flight.duration;
    venueFrame();
    SKY.render(flight, w, h, Math.min(dpr, 2), dt);
    ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(SKY.canvas, 0, 0, w, h);
    if (document.fullscreenElement && !recording) {          // presenting to a client: the show's name, discreetly
      ctx.fillStyle = "rgba(255,255,255,0.62)"; ctx.font = "600 16px Segoe UI, sans-serif";
      ctx.fillText(state.name || "Drone show", 22, h - 40);
      ctx.fillStyle = "rgba(255,255,255,0.38)"; ctx.font = "12px Segoe UI, sans-serif";
      ctx.fillText(`${state.drone_count} drones · ${fmt(flight.t)} / ${fmt(flight.duration)}`, 22, h - 22);
    }
    droneMark(w, h);
    ctx.globalCompositeOperation = "lighter";
    flightHooks(w, h);
    $("scrubRange").value = Math.round((flight.t / flight.duration) * 1000);
    const label = flight.timeline.filter((e) => e.start <= flight.t).pop();
    $("scrubTime").textContent = `${fmt(flight.t)} / ${fmt(flight.duration)}` + (label ? ` · ${label.name}` : "");
  } else if (flight) {
    if (playing) flight.t = (flight.t + dt) % flight.duration;
    // between two stored moments the drones are drawn part-way, so the flight looks smooth
    const exact = Math.min(flight.frames - 1, flight.t * flight.fps), f = Math.floor(exact), mix = exact - f;
    const n = flight.count, base = f * n * 3, next = Math.min(flight.frames - 1, f + 1) * n * 3;
    const P = flight.positions, C = flight.colors, plain = n > 400;
    for (let i = 0; i < n; i++) {
      const k = base + i * 3, q = next + i * 3;
      const [x, y, s] = project((P[k] + (P[q] - P[k]) * mix) / 100, (P[k + 1] + (P[q + 1] - P[k + 1]) * mix) / 100, (P[k + 2] + (P[q + 2] - P[k + 2]) * mix) / 100, flight.geo, w, h);
      drawDot(x, y, Math.max(1.2, s * 0.5), Math.round(C[k] + (C[q] - C[k]) * mix), Math.round(C[k + 1] + (C[q + 1] - C[k + 1]) * mix), Math.round(C[k + 2] + (C[q + 2] - C[k + 2]) * mix), plain);
    }
    flightHooks(w, h);
    $("scrubRange").value = Math.round((flight.t / flight.duration) * 1000);
    const label = flight.timeline.filter((e) => e.start <= flight.t).pop();
    $("scrubTime").textContent = `${fmt(flight.t)} / ${fmt(flight.duration)}` + (label ? ` · ${label.name}` : "");
  } else if (preview) {
    if (playing) clock += dt;
    const inStep = stageSyncTime();
    if (inStep !== null) clock = inStep;
    const total = preview.layers.length ? preview.layers[0].length : (preview.reveal ? preview.reveal.length : 1);
    const f = Math.floor(clock * preview.fps) % total;
    const pts = preview.points, end = preview.end, mixOf = (c, k, v, mode) => {
      c[k] = mode === "SCREEN" ? 255 - (255 - c[k]) * (255 - v) / 255 : mode === "MULTIPLY" ? c[k] * v / 255 : mode === "LIGHTEN" ? Math.max(c[k], v) : v;
    };
    if (screenXY.length !== pts.length * 2) screenXY = new Float32Array(pts.length * 2);
    const mo = preview.motion;
    let moA = null, moB = null, moU = 0;
    if (mo) {                                         // where the animated shape is right now
      const at = (clock % mo.hold) / mo.dt, i0 = Math.min(mo.frames.length - 2, Math.floor(at));
      moA = mo.frames[i0]; moB = mo.frames[i0 + 1]; moU = Math.min(1, at - i0);
    }
    let tt = end ? f / Math.max(1, total - 1) : 0;
    tt = tt * tt * (3 - 2 * tt);
    const bk = preview.baked;                         // colours this scene has in the Blender file
    const bkAt = bk ? Math.floor((clock % bk.seconds) * bk.fps) : 0;
    const bkRow = bk ? (bk.loop ? bkAt % bk.h : Math.min(bk.h - 1, bkAt)) * bk.w * 4 : 0;
    for (let i = 0; i < pts.length; i++) {
      const c = bk ? [bk.data[bkRow + i * 4], bk.data[bkRow + i * 4 + 1], bk.data[bkRow + i * 4 + 2]] : [0, 0, 0];
      for (let l = 0; l < preview.layers.length; l++) {
        const idx = Math.round(preview.layers[l][f][i] * 255) * 3, ramp = preview.ramps[l], mode = preview.blends[l];
        for (let k = 0; k < 3; k++) {
          const v = ramp[idx + k];
          c[k] = mode === "SCREEN" ? 255 - (255 - c[k]) * (255 - v) / 255 : mode === "MULTIPLY" ? c[k] * v / 255 : mode === "LIGHTEN" ? Math.max(c[k], v) : v;
        }
      }
      const mine = preview.groupOf && preview.groupOf[i];      // paint groups this drone is in
      if (mine) for (const [gi, li] of mine) {
        const G = preview.groups[gi];
        for (let l = 0; l < G.layers.length; l++) {
          const idx = Math.round(G.layers[l][f % G.layers[l].length][li] * 255) * 3;
          for (let k = 0; k < 3; k++) mixOf(c, k, G.ramps[l][idx + k], G.blends[l]);
        }
      }
      let [r, g, b] = c;
      if (preview.reveal) { const m = preview.reveal[f][i]; r *= m; g *= m; b *= m; }
      const p = mo ? [0, 1, 2].map((k) => moA[i][k] + (moB[i][k] - moA[i][k]) * moU) : end ? [0, 1, 2].map((k) => pts[i][k] + (end[i][k] - pts[i][k]) * tt) : pts[i];
      const [x, y, s] = project(p[0], p[1], p[2], preview.geo, w, h);
      drawDot(x, y, Math.min(4.5, Math.max(pts.length > 600 ? 1.0 : 1.6, s * 0.55)), Math.round(r), Math.round(g), Math.round(b), pts.length > 400);
      screenXY[i * 2] = x; screenXY[i * 2 + 1] = y;
    }
  }
  ctx.globalCompositeOperation = "source-over";
  drawSelectionOverlay(w, h);
  requestAnimationFrame(tick);
}

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

let previewTimer = null, previewSeq = 0;
function requestPreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    const sc = scene(), key = selected, n = state.scenes.length;
    let layers, body, groups = [];
    if (sc) {
      layers = onLooks(sc.layers);
      groups = (sc.groups || []).filter((g) => g.enabled !== false && g.indices.length && onLooks(g.layers).length);
      body = { shape_id: sc.shape_id, reveal: isOn(sc.reveal) ? sc.reveal : null, seconds: Math.min(Math.max(sc.hold, 4), 12),
        groups: groups.map((g) => ({ indices: g.indices, layers: onLooks(g.layers) })) };
    } else if (transitionScene()) {
      const to = transitionScene(), from = state.scenes[state.scenes.indexOf(to) - 1] || to;
      layers = onLooks([to.transition]);
      // lights only, shown on a still shape: no movement is simulated here
      body = { seconds: 8, still: true, path: [from.shape_id, to.shape_id] };
    } else if (key === "takeoff" && takeoffStyle() && takeoffView === "form") {
      // lights on the still takeoff formation
      layers = onLooks(state.takeoff_form_layers);
      body = { seconds: 8, takeoff_style: { id: state.takeoff_style.id, spacing: formSpacing(), top: formTop(), altitude: formAltitude(), stage: takeoffStage } };
    } else if (key === "landing" && landingStyle() && landingView === "form") {
      // lights on the still landing formation (the one the fleet gathers into first)
      layers = onLooks(state.landing_form_layers);
      body = { seconds: 8, takeoff_style: { id: state.landing_style.id, spacing: formSpacing(), top: formTop(), altitude: formAltitude(), stage: -1 } };
    } else if (SEGMENTS[key] && n) {
      // lights only, on the takeoff grid: the flight itself is not simulated here
      layers = onLooks(key === "takeoff" ? state.takeoff_layers : state.landing_layers);
      body = { seconds: 8, still: true, grid: { columns: state.takeoff.columns, spacing: state.takeoff.grid_spacing },
        path: ["grid", key === "takeoff" ? state.scenes[0].shape_id : state.scenes[n - 1].shape_id] };
    } else { preview = null; return; }
    // music looks hear the soundtrack at the moment of the show this part plays
    const start = previewStart(key), heard = usesMusic(layers.concat(groups.flatMap((g) => g.layers)));
    if (heard) {
      if (sc) body.seconds = Math.min(Math.max(sc.hold, 4), 30);
      body.t0 = start; body.music = musicTables(start - 4, start + body.seconds + 1);
    }
    const seq = ++previewSeq;
    try {
      const data = await api("/api/preview", { drone_count: state.drone_count, layers, fps: 12, ...body });
      if (seq !== previewSeq) return;
      const points = data.start || shapesById[sc.shape_id].points;
      const keepClock = preview && preview.uid === key && preview.points.length === points.length;
      preview = { uid: key, fps: data.fps, layers: data.layers, reveal: data.reveal, ramps: layers.map((l) => makeRamp(l.colors)),
        blends: layers.map((l) => l.blend || "NORMAL"), points, end: data.end || null, geo: geoOf(data.end ? points.concat(data.end) : points) };
      if (groups.length && data.groups) {
        preview.groups = data.groups.map((g, gi) => ({ layers: g.layers, ramps: onLooks(groups[gi].layers).map((l) => makeRamp(l.colors)), blends: onLooks(groups[gi].layers).map((l) => l.blend || "NORMAL") }));
        preview.groupOf = points.map(() => null);
        data.groups.forEach((g, gi) => g.indices.forEach((di, li) => { (preview.groupOf[di] = preview.groupOf[di] || []).push([gi, li]); }));
      }
      preview.start = start; preview.seconds = body.seconds;
      preview.motion = sc ? sceneMotion(sc) : null;
      preview.baked = sc ? screenStageColors(sc) || blenderStageColors(sc) : null;
      if (preview.motion) preview.geo = geoOf(preview.motion.frames.filter((_, i) => i % 4 === 0).flat());
      if (!keepClock) clock = 0;
    } catch (e) { toast(e.message); }
  }, 120);
}

function updateStageTitle() {
  const sc = scene();
  $("stageTitle").textContent = flight ? "Flight preview — the exported show" : sc ? sc.name : selected === "takeoff" && takeoffStyle() && takeoffView === "form" ? `Takeoff · ${takeoffStyle().label}` : selected === "landing" && landingStyle() && landingView === "form" ? `Landing · ${landingStyle().label}` : SEGMENTS[selected] ? SEGMENTS[selected] + " lights (on the takeoff grid)" : transitionScene() ? "Transition lights (no movement shown)" : "Pick a shape to start";
}

function exitFlight() {
  if (typeof stopRecording === "function") { stopRecording(); stopAudio(); }
  flight = null;
  if (document.fullscreenElement) document.exitFullscreen();
  $("scrub").hidden = true;
  stage.parentElement.classList.remove("in-flight");
  updateStageTitle();
}

async function enterFlight() {
  if (!lastJob) return;
  try {
    const data = await (await fetch(`/api/files/${lastJob.id}/${lastJob.report.files.preview}`)).json();
    const pts = [];
    for (let i = 0; i < data.positions.length; i += 3) pts.push([data.positions[i] / 100, data.positions[i + 1] / 100, data.positions[i + 2] / 100]);
    const next = { ...data, geo: geoOf(pts), t: 0, duration: data.frames / data.fps };
    const area = lastJob.report.check && lastJob.report.check.fence;
    next.fence = area ? [-area.depth / 2, -area.width / 2, area.depth / 2, area.width / 2] : null;
    if (SKY.ok) {
      SKY.load(next); $("flightCam").value = "audience";
      await syncVenue();          // with a photo of the venue, the preview opens standing there
      if (SKY.hasVenue()) { SKY.preset("venue"); $("flightCam").value = "venue"; }
    }
    flight = next;
    playing = true; $("btnPlay").textContent = "Pause";
    $("scrub").hidden = false;
    stage.parentElement.classList.add("in-flight");
    updateStageTitle();
  } catch (e) { toast("Could not load the flight preview."); }
}

/** Camera and presentation controls of the flight preview. */
function flightControls() {
  const wrap = stage.parentElement, camSel = $("flightCam");
  camSel.hidden = $("btnPresent").hidden = !SKY.ok;
  if (!SKY.ok) return;
  const flyHint = () => {
    const hint = $("flyHint");
    hint.hidden = SKY.mode !== "fly" && SKY.mode !== "focus";
    hint.textContent = SKY.mode === "focus" ? "Drag to turn around the drone · wheel to zoom · click another drone to go to it · Esc to leave"
      : "W A S D move · E up · Q down · Shift faster · drag to look · wheel forward and back · click a drone, then Z, to look at it";
  };
  camSel.onchange = () => { if (camSel.value !== "free") SKY.preset(camSel.value); flyHint(); camSel.blur(); };
  const freed = () => { if (SKY.mode !== "venue" && SKY.mode !== "fly") camSel.value = "free"; flyHint(); };
  // real aircraft near the camera, and the picture quality: remembered on this computer
  const stored = (key, fallback) => { try { return localStorage.getItem(key) ?? fallback; } catch (e) { return fallback; } };
  const store = (key, value) => { try { localStorage.setItem(key, value); } catch (e) { /* private window */ } };
  const dronesBtn = $("btnDrones"), qualSel = $("flightQuality");
  const showDrones = () => { dronesBtn.textContent = "Drones: " + (SKY.drones ? "on" : "off"); dronesBtn.classList.toggle("primary", SKY.drones); };
  SKY.setDrones(stored("flybit.drones", "on") !== "off"); showDrones();
  dronesBtn.onclick = () => { SKY.setDrones(!SKY.drones); store("flybit.drones", SKY.drones ? "on" : "off"); showDrones(); if (SKY.drones && SKY.level === "low") toast("Low quality shows points of light only. Choose Medium or higher to see the aircraft.", true); };
  qualSel.value = stored("flybit.quality", "auto"); SKY.setQuality(qualSel.value);
  const showQuality = () => { qualSel.options[0].textContent = "Quality: auto (" + ({ low: "low", medium: "medium", high: "high", ultra: "very high" })[SKY.level] + ")"; qualSel.title = "Picture quality of the flight preview. Auto chooses by your graphics card and steps down if the picture gets slow.\nGraphics card: " + (SKY.gpu || "unknown"); };
  qualSel.onchange = () => { SKY.setQuality(qualSel.value); store("flybit.quality", qualSel.value); showQuality(); qualSel.blur(); };
  showQuality(); setInterval(showQuality, 3000);
  // while the flight plays, dragging the stage moves the camera of the night scene
  let drag = null, moved = 0;
  wrap.addEventListener("pointerdown", (e) => {
    if (!flight || e.target !== stage) return;
    e.stopPropagation(); drag = [e.clientX, e.clientY]; moved = 0; stage.setPointerCapture(e.pointerId);
  }, true);
  wrap.addEventListener("pointermove", (e) => {
    if (!drag) return;
    e.stopPropagation();
    moved += Math.abs(e.clientX - drag[0]) + Math.abs(e.clientY - drag[1]);
    if (moved > 4) { SKY.drag(e.clientX - drag[0], e.clientY - drag[1]); freed(); }
    drag = [e.clientX, e.clientY];
  }, true);
  for (const type of ["pointerup", "pointercancel"]) wrap.addEventListener(type, (e) => {
    if (!drag) return;
    e.stopPropagation(); drag = null;
    if (type === "pointerup" && moved <= 4 && e.button === 0) {       // a click, not a drag: it selects the drone under the pointer
      const box = stage.getBoundingClientRect(), hit = SKY.pick(e.clientX - box.left, e.clientY - box.top, box.width, box.height);
      if (hit >= 0 && SKY.mode === "focus") SKY.focus();
    }
  }, true);
  const lookAtDrone = () => {
    if (SKY.selected < 0) { toast("Click a drone first, then press Z.", true); return; }
    if (SKY.focus()) { camSel.value = "free"; flyHint(); }
  };
  const leaveDrone = () => { SKY.unfocus(); camSel.value = ["audience", "wide", "top", "cinematic", "venue", "fly"].includes(SKY.mode) ? SKY.mode : "free"; flyHint(); };
  stage.addEventListener("wheel", (e) => { if (!flight) return; e.preventDefault(); SKY.zoom(Math.exp(e.deltaY * 0.0012)); freed(); }, { passive: false });
  stage.addEventListener("dblclick", () => { if (flight) { SKY.preset("audience"); camSel.value = "audience"; flyHint(); } });
  const present = () => { if (document.fullscreenElement) document.exitFullscreen(); else if (wrap.requestFullscreen) wrap.requestFullscreen(); };
  $("btnPresent").onclick = present;
  document.addEventListener("fullscreenchange", () => { $("btnPresent").textContent = document.fullscreenElement ? "Exit full screen" : "Full screen"; });
  window.addEventListener("keydown", (e) => {
    if (!flight || !$("modal").hidden || e.ctrlKey || e.altKey || ["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName || "")) return;
    const pick = { 1: "audience", 2: "wide", 3: "top", 4: "cinematic", 5: SKY.hasVenue() ? "venue" : "", 6: "fly" }[e.key];
    if (pick) { SKY.preset(pick); camSel.value = pick; flyHint(); } else if (e.key.toLowerCase() === "f") present();
    else if (e.key.toLowerCase() === "z") lookAtDrone();
    else if (e.key === "Escape" && SKY.mode === "focus") leaveDrone();
    else if (e.key === "Escape" && SKY.selected >= 0) SKY.pick(-1e6, -1e6, 1, 1);
  });
}

/* ---------------------------------------------------------------- export */

function showModal(...content) { $("modalCard").classList.remove("wide", "full", "about"); $("modalCard").replaceChildren(...content.filter((c) => c !== null && c !== undefined && c !== false)); $("modal").hidden = false; }
function hideModal() { $("modal").hidden = true; }

async function pollJob(id, onUpdate) {
  for (;;) {
    const job = await api("/api/jobs/" + id);
    onUpdate(job);
    if (job.status !== "running") return job;
    await new Promise((r) => setTimeout(r, 900));
  }
}

async function exportShow() {
  if (!state.scenes.length) return toast("Add at least one shape to the timeline first.");
  if (!(await confirmTightShapes())) return;
  // landing formations use the spacing and height chosen for takeoff formations
  Object.assign(state.landing_style, { spacing: formSpacing(), altitude: formAltitude() });
  const own = engineOn();
  const bar = el("div"), msg = el("div", { class: "muted" }, own ? "Starting the Raghava engine…" : "Starting Blender…");
  showModal(el("h1", {}, `Exporting “${state.name}”`), el("div", { class: "progress" }, bar), msg,
    el("div", { class: "note" }, own
      ? "The Raghava engine is building the show: takeoff, transitions, return to home, landing, light effects, flight check and the .skyc file. Blender is not started."
      : "Blender and Skybrush Studio are building the show in the background: takeoff, transitions, return to home, landing, light effects, flight check and the .skyc export. A few minutes for a long show."));
  try {
    const { job } = await api("/api/export", { ...state, scenes: await scenesForExport(),
      music_react: usesMusic(allLooks()) ? musicTables(0, showLength() + 5) : null });
    const done = await pollJob(job, (j) => { bar.style.width = j.progress + "%"; msg.textContent = j.message; });
    if (done.status !== "done") throw new Error(done.message);
    lastJob = done;
    lastJob.planKey = planKey();              // the flight check of this export is of the show as it is now
    lastJob.scheduleKey = scheduleKey();      // the timing of this export belongs to the show as it is now
    renderAudio();
    $("btnFlight").hidden = false;
    showResult(done);
  } catch (e) {
    showModal(el("h1", {}, "Export failed"), el("div", {}, e.message),
      el("div", { class: "actions" }, el("button", { class: "btn", onclick: hideModal }, "Close")));
  }
}

function showResult(job) {
  const r = job.report, c = r.check, L = c.limits;
  const stat = (k, v, bad) => el("div", { class: "stat " + (bad === undefined ? "" : bad ? "bad" : "ok") }, el("div", { class: "k" }, k), el("div", { class: "v" }, v));
  const file = (name, label) => name ? el("a", { class: "btn", href: `/api/files/${job.id}/${name}` }, label) : null;
  showModal(
    el("h1", {}, r.warnings.length ? "Show exported — check the warnings" : "Show exported"),
    el("div", { class: "stats" },
      stat("Duration", fmt(c.duration)),
      stat("Drones", String(state.drone_count)),
      stat("Light effects", String(r.light_effects)),
      stat("Closest distance", c.min_distance === null ? "—" : c.min_distance + " m", c.min_distance !== null && c.min_distance < L.min_distance / 1.05),
      stat("Top speed (horiz.)", c.max_velocity_xy + " m/s", c.max_velocity_xy > L.max_velocity_xy * 1.05),
      stat("Top speed (vert.)", Math.max(c.max_velocity_up, c.max_velocity_down) + " m/s", Math.max(c.max_velocity_up, c.max_velocity_down) > L.max_velocity_z * 1.05),
      c.max_acceleration !== undefined && L.max_acceleration ? stat("Top acceleration", c.max_acceleration + " m/s²", c.max_acceleration > L.max_acceleration * 1.05) : null,
      stat("Highest point", c.max_altitude + " m", c.max_altitude > L.max_altitude),
      c.fence ? stat("Flight area", c.fence.outside > 0.05 ? c.fence.outside + " m outside" : "inside", c.fence.outside > 0.05) : null,
      stat("Build time", fmt(r.seconds)),
      stat("Scenes", String(state.scenes.length))),
    r.built_by === "raghava" ? engineSummary(r) : null,
    r.raghava ? raghavaSummary(r) : null,
    r.skyc ? skycSummary(r) : null,
    r.planner && r.planner.used !== "raghava" ? el("div", { class: "note" }, "Movement planned by Skybrush: " + (r.planner.used === "server" ? "Skybrush Studio Server." : r.planner.requested === "server"
      ? "inside Blender. The server was asked first and refused" + (r.planner.notes[0] ? " (" + r.planner.notes[0] + ")" : "") + "."
      : "inside Blender (local planner).")) : null,
    r.warnings.length ? el("ul", { class: "warnlist" }, r.warnings.map((w) => el("li", {}, w))) : el("div", { style: "color:var(--ok)" }, c.max_acceleration !== undefined ? "Flight check passed: distance, speed, acceleration and altitude are inside your limits." : "Flight check passed: distance, speed and altitude are inside your limits."),
    c.segments && c.segments.length ? el("details", { class: "segments" }, el("summary", {}, "Closest distance in each part of the show"),
      el("table", {}, c.segments.map((g) => el("tr", { class: g.min_distance < L.min_distance / 1.05 ? "bad" : "" },
        el("td", {}, g.name.startsWith("to ") ? "Flight " + g.name : "Hold: " + g.name), el("td", {}, fmt(g.start) + "–" + fmt(g.end)), el("td", {}, g.min_distance + " m"))))) : null,
    r.files.blend ? el("div", { class: "note" }, "Open the .blend from the export folder (Open folder). Its light effects load their code from the _fx.py file there by full path, so if you move the folder, point the effects at the moved file again.") : null,
    el("div", { class: "actions" },
      r.files.safety_report ? el("a", { class: "btn accent", href: `/api/files/${job.id}/${r.files.safety_report}?view=1`, target: "_blank" }, "Safety report (PDF)") : null,
      file(r.files.skyc, "Download .skyc"), file(r.files.blend, "Download .blend"), file(r.files.fx, "Download fx .py"),
      el("button", { class: "btn", onclick: () => api("/api/open-folder", { job: job.id }) }, "Open folder"),
      el("button", { class: "btn", onclick: reviewDialog }, "Share with client"),
      el("button", { class: "btn primary", onclick: () => { hideModal(); enterFlight(); } }, "Watch flight preview")));
}

function importBlend() {
  const path = el("input", { type: "text", placeholder: "C:\\path\\to\\show.blend", style: "flex:1;min-width:0" });
  const msg = el("div", { class: "muted" });
  // the file window of Windows; the import starts as soon as a file is chosen
  const browse = el("button", { class: "btn", onclick: async () => {
    if (go.disabled) return;
    browse.disabled = true; msg.textContent = "Choose the .blend in the file window…";
    try {
      const picked = (await api("/api/pick-blend", {})).path;
      browse.disabled = false;
      if (picked) { path.value = picked; msg.textContent = ""; go.click(); }
      else msg.textContent = path.value ? "" : "No file chosen. Press Browse to choose a .blend.";
    } catch (e) { browse.disabled = false; msg.textContent = e.message; }
  } }, "Browse…");
  const go = el("button", { class: "btn primary", onclick: async () => {
    if (!path.value.trim()) return browse.click();
    go.disabled = true; browse.disabled = true; msg.textContent = "Reading formations with Blender…";
    try {
      const { job } = await api("/api/import-blend", { path: path.value });
      const done = await pollJob(job, (j) => { msg.textContent = j.message; });
      if (done.status !== "done") throw new Error(done.message);
      const count = done.report.profile.drone_count;
      await loadLibrary(count === state.drone_count ? count : state.drone_count);
      fillCounts(); renderLibrary();
      msg.textContent = `${done.message} (${count} drones). They are now in the library.`;
      const show = done.report.show;
      if (show && show.scenes && show.scenes.length) {
        const lit = show.scenes.filter((s) => s.lights).length, tick = el("input", { type: "checkbox" });
        tick.checked = lit > 0; tick.disabled = !lit;
        whole.replaceChildren(...[
          el("h3", {}, "The whole show"),
          el("div", { class: "note" }, `${show.scenes.length} scenes, ${fmt(show.duration)} long in Blender at ${show.fps} frames a second. On the timeline every scene holds as long as in Blender and every flight between two scenes takes as long as in Blender; animated formations keep their motion. Takeoff and landing are flown the composer's way.`),
          el("label", { class: "check-row" }, tick, el("span", {}, el("b", {}, "Colors from Blender"), ` — the lights of the file, frame by frame${lit < show.scenes.length ? ` (read for ${lit} of ${show.scenes.length} scenes)` : ""}. You can switch them off per scene later, or put the composer's looks on top.`)),
          show.missing_scripts && show.missing_scripts.effects ? el("div", { class: "note warn" }, `${show.missing_scripts.effects} of the ${show.light_effects} light effects in this file use a Python script that is not on this computer (${show.missing_scripts.files.slice(0, 2).join(", ")}${show.missing_scripts.files.length > 2 ? ` and ${show.missing_scripts.files.length - 2} more` : ""}). Their colours are read the way Blender shows them on this computer, without the script. Put the scripts back where the file expects them and import again to get the real colours.`) : null,
          show.skipped && show.skipped.length ? el("div", { class: "note" }, `Left out, because they do not use all ${show.drone_count} drones: ${show.skipped.join(", ")}.`) : null,
          el("button", { class: "btn primary", onclick: async () => { hideModal(); await openBlenderShow(show, tick.checked); } }, "Put the whole show on the timeline")].filter(Boolean));
      } else if (show && show.error) whole.replaceChildren(el("div", { class: "note" }, "The show itself could not be read: " + show.error));
    } catch (e) { msg.textContent = e.message; }
    go.disabled = false; browse.disabled = false;
  } }, "Import");
  const whole = el("div", { class: "import-show" });
  showModal(el("h1", {}, "Import a Skybrush .blend"),
    el("div", { class: "note" }, "Every formation in the file's storyboard becomes a library shape for its drone count, and the show itself is read too: its timing and the colour of every drone on every frame, so it can go on the timeline as it is in Blender. The file is only read, never changed. A long show takes a few minutes."),
    el("div", { style: "display:flex;gap:8px;align-items:center" }, path, browse), msg, whole, el("div", { class: "actions" }, el("button", { class: "btn", onclick: hideModal }, "Close"), go));
  browse.click();
}

/* ---------------------------------------------------------------- wiring */

let tlTimer = null;
function renderTimelineSoon() { clearTimeout(tlTimer); tlTimer = setTimeout(renderTimeline, 250); }

function renderSummary() {
  const sched = showSchedule(), n = state.scenes.length;
  const text = el("span", {});
  text.innerHTML = `<b>${n}</b> scene${n === 1 ? "" : "s"} · <b>${fmt(sched.end)}</b> ${sched.exact ? "flight time" : "estimated"}`;
  $("summary").replaceChildren(text, safetyChip());
}

function refresh() {
  save();
  renderAudio();
  renderTimeline();
  renderSceneTab();
  renderSummary();
  updateStageTitle();
  requestPreview();
}

/** Shows the fleet of this show in the top bar and above the library. */
function fillCounts() {
  const t = state.takeoff;
  $("btnFleet").textContent = `${state.drone_count} drones · ${t.rows} × ${t.columns} pad`;
  $("libTitle").textContent = `Shapes for ${state.drone_count} drones`;
}

async function setCount(count) {
  if (state.scenes.length && !confirm(`Switch to ${count} drones? The timeline will be cleared because shapes are built for one drone count. The takeoff style is kept: it re-fits itself to the new fleet.`)) { fillCounts(); return; }
  await loadLibrary(count);
  state.drone_count = count; state.scenes = []; selected = null; FORMS = null;
  fillCounts(); renderLibrary(); refresh();
}

async function init() {
  await loadLibrary();
  try { state = JSON.parse(localStorage.getItem(STORE_KEY) || "null"); } catch (e) { state = null; }
  if (!state) state = newProject(LIB.count);
  await loadLibrary(state.drone_count);
  migrate(state);
  state.scenes = state.scenes.filter((s) => shapesById[s.shape_id]);
  selected = (state.scenes[0] || {}).uid || null;

  $("btnReview").onclick = reviewDialog;
  $("btnModel").onclick = modelDialog;
  $("btnScreen").onclick = skyScreenDialog;
  loadShares(); syncVenue();
  $("showName").value = state.name;
  $("showName").oninput = () => { state.name = $("showName").value; save(); };
  fillCounts();
  $("btnNew").onclick = $("btnFleet").onclick = newShowDialog;
  $("btnCreate").onclick = shapeCreator;
  $("shapeSearch").oninput = renderLibrary;
  $("btnExport").onclick = exportShow;
  $("btnImport").onclick = importBlend;
  $("btnFlight").onclick = enterFlight;
  $("btnExitFlight").onclick = exitFlight;
  $("btnPlay").onclick = () => { playing = !playing; $("btnPlay").textContent = playing ? "Pause" : "Play"; };
  $("btnView").onclick = () => { if (flight && SKY.ok) { SKY.preset("audience"); $("flightCam").value = "audience"; } else { cam.yaw = 0; cam.pitch = 0; } };
  flightControls();
  $("scrubRange").oninput = () => { if (flight) flight.t = ($("scrubRange").value / 1000) * flight.duration; };
  $("btnSave").onclick = saveProjectFile;
  $("btnUndo").onclick = undo; $("btnRedo").onclick = redo; historyButtons();
  $("btnOpen").onclick = () => $("fileOpen").click();
  $("fileOpen").onchange = async () => {
    const file = $("fileOpen").files[0];
    if (!file) return;
    try {
      const project = JSON.parse(await file.text());
      if (!project.drone_count || !Array.isArray(project.scenes)) throw new Error("Not a composer project file.");
      await loadLibrary(project.drone_count);
      state = migrate(project); state.scenes = state.scenes.filter((s) => shapesById[s.shape_id]); FORMS = null; selSet.clear(); restoreMusic();
      selected = (state.scenes[0] || {}).uid || null;
      $("showName").value = state.name; fillCounts(); renderLibrary(); renderShowTab(); refresh();
    } catch (e) { toast(e.message); }
    $("fileOpen").value = "";
  };
  for (const tab of document.querySelectorAll(".tab")) {
    tab.onclick = () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
      $("tab-scene").hidden = tab.dataset.tab !== "scene";
      $("tab-show").hidden = tab.dataset.tab !== "show";
    };
  }
  let drag = null;
  stage.onpointerdown = (e) => { drag = [e.clientX, e.clientY, cam.yaw, cam.pitch]; stage.setPointerCapture(e.pointerId); };
  stage.onpointermove = (e) => {
    if (!drag) return;
    cam.yaw = drag[2] + (e.clientX - drag[0]) * 0.008;
    cam.pitch = Math.max(-1.2, Math.min(1.2, drag[3] + (e.clientY - drag[1]) * 0.008));
  };
  stage.onpointerup = () => { drag = null; };
  studioInit();

  renderLibrary();
  renderShowTab();
  refresh();
  requestAnimationFrame(tick);
}

init().catch((e) => toast("Could not start: " + e.message));
