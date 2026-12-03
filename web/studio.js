/* Flybit Composer - new show dialog, launch pad and the shape creator.
   Loaded after app.js and uses its helpers (el, api, state, LIB, ...). */
"use strict";

/* ---------------------------------------------------------------- launch pad */

/** A near-square pad for n drones. */
function padFor(n, columns) {
  const cols = Math.max(1, Math.round(columns || Math.ceil(Math.sqrt(n))));
  return { columns: cols, rows: Math.ceil(n / cols) };
}

const padNote = (t, n) => {
  const w = (t.columns - 1) * t.grid_spacing, d = (t.rows - 1) * t.grid_spacing, safe = safeSpacing();
  return `${t.rows} × ${t.columns} places for ${n} drones, ${w.toFixed(1)} × ${d.toFixed(1)} m on the ground. ` +
    (t.grid_spacing >= safe
      ? `Drones stand ${t.grid_spacing} m apart, so the fleet lifts as one sheet and can also launch straight from the floor.`
      : `Drones stand ${t.grid_spacing} m apart, closer than the ${safe} m that keeps flights safe, so Skybrush first lifts the fleet into hover layers. From ${safe} m the fleet can go straight into the first formation.`);
};

/** Rows, columns, spacing and launch type; used by the New show dialog and Show settings. */
function padEditor(t, n, onChange) {
  const box = el("div", { style: "display:flex;flex-direction:column;gap:8px" });
  const note = el("div", { class: "note" });
  const num = (value, min, max, step) => el("input", { type: "number", value, min, max, step });
  const cols = num(t.columns, 1, 500, 1), rows = num(t.rows, 1, 500, 1), gap = num(t.grid_spacing, 0.5, 10, 0.1);
  const mode = el("select", {},
    el("option", { value: "layers" }, "Lift, then fly (Skybrush takeoff)"),
    el("option", { value: "direct" }, "Straight from the floor"));
  const sync = (from) => {
    const n2 = n();
    if (from === "cols") { t.columns = Math.max(1, parseInt(cols.value, 10) || 1); t.rows = Math.ceil(n2 / t.columns); }
    else if (from === "rows") { t.rows = Math.max(1, parseInt(rows.value, 10) || 1); t.columns = Math.ceil(n2 / t.rows); }
    else if (from === "count") { const p = padFor(n2); t.columns = p.columns; t.rows = p.rows; }
    t.grid_spacing = Math.max(0.5, parseFloat(gap.value) || 1);
    const direct = t.grid_spacing >= safeSpacing();
    if (!direct) t.mode = "layers";
    else if (from === "mode") t.mode = mode.value;
    cols.value = t.columns; rows.value = t.rows; mode.value = t.mode || "layers";
    mode.options[1].disabled = !direct;
    note.textContent = padNote(t, n2) + (t.mode === "direct" ? " Straight from the floor: drones fly sideways from the first metre, below the usual minimum navigation altitude; check that your fleet allows it." : "");
    if (from) onChange();
  };
  cols.oninput = () => sync("cols"); rows.oninput = () => sync("rows"); gap.oninput = () => sync("gap"); mode.onchange = () => sync("mode");
  box.append(
    el("div", { class: "row two" }, el("label", {}, "Rows × columns"), el("div", { class: "pair" }, rows, el("span", { class: "muted" }, "×"), cols)),
    el("div", { class: "row two" }, el("label", {}, "Space between drones"), el("div", { class: "pair" }, gap, el("span", { class: "muted" }, "m"))),
    el("div", { class: "row two" }, el("label", {}, "Launch"), mode),
    note);
  box.sync = sync;
  sync(null);
  return box;
}

/* ---------------------------------------------------------------- new show */

function saveProjectFile() {
  const a = el("a", { href: URL.createObjectURL(new Blob([JSON.stringify(state, null, 1)], { type: "application/json" })),
    download: (state.name || "show").replace(/[^\w-]+/g, "_") + ".flybit.json" });
  a.click();
}

function newShowDialog() {
  const hasWork = state.scenes.length > 0;
  const form = () => {
    const draft = { name: "New drone show", count: state.drone_count, takeoff: { ...state.takeoff, ...padFor(state.drone_count), mode: "layers" } };
    const name = el("input", { type: "text", value: draft.name, style: "width:100%" });
    const count = el("input", { type: "number", value: draft.count, min: 1, max: 5000, step: 1, style: "width:110px", title: "Type any number of drones, from 1 to 5000" });
    const have = el("div", { class: "note" });
    const pad = padEditor(draft.takeoff, () => draft.count, () => {});
    const tplNote = el("div", { class: "note" }, "An empty timeline: you choose every shape and colour.");
    const tpl = el("select", { onchange: () => { const t = TEMPLATES.find((x) => x.id === tpl.value); tplNote.textContent = t ? t.note + " Every shape is generated for your fleet size; swap in your own shapes afterwards." : "An empty timeline: you choose every shape and colour."; } },
      el("option", { value: "" }, "Blank show"), TEMPLATES.map((t) => el("option", { value: t.id }, t.label + " template")));
    const setCountValue = (v) => {
      draft.count = Math.max(1, Math.min(5000, parseInt(v, 10) || 1));
      if (document.activeElement !== count || String(draft.count) !== count.value.trim()) count.value = draft.count;
      pad.sync("count");
      const ready = LIB.drone_counts.includes(draft.count);
      have.textContent = ready
        ? `Any number from 1 to 5000 works. The library has your own shapes for ${draft.count} drones, plus the generated ones.`
        : `Any number from 1 to 5000 works. No shapes of your own for ${draft.count} drones yet. The library will offer the generated shapes (basic shapes and sky forms), and you can create shapes from SVG, images or text.`;
    };
    count.onchange = () => setCountValue(count.value);
    count.oninput = () => { if (parseInt(count.value, 10) >= 1) setCountValue(count.value); };      // the pad follows while you type
    const quick = el("div", { class: "chips" }, [...new Set([10, 25, 50, 100, 200, 300, 500, 1000, ...LIB.drone_counts])].sort((a, b) => a - b)
      .map((c) => el("button", { class: "chip", onclick: () => setCountValue(c) }, String(c))));
    const go = el("button", { class: "btn primary", onclick: async () => {
      go.disabled = true;
      try {
        await loadLibrary(draft.count);
        state = newProject(draft.count);
        state.name = name.value.trim() || "New drone show";
        Object.assign(state.takeoff, { columns: draft.takeoff.columns, rows: draft.takeoff.rows, grid_spacing: draft.takeoff.grid_spacing, mode: draft.takeoff.mode });
        if (tpl.value) applyTemplate(tpl.value);
        selected = (state.scenes[0] || {}).uid || null; FORMS = null; lastJob = null; $("btnFlight").hidden = true;
        restoreMusic();
        $("showName").value = state.name;
        exitFlight(); fillCounts(); renderLibrary(); renderShowTab(); refresh(); hideModal();
      } catch (e) { toast(e.message); go.disabled = false; }
    } }, "Create show");
    showModal(el("h1", {}, "New show"),
      el("div", { class: "row two" }, el("label", {}, "Show name"), name),
      el("div", { class: "row two" }, el("label", {}, "Number of drones"), el("div", { class: "pair" }, count, quick)),
      have,
      el("div", { class: "row two" }, el("label", {}, "Start from"), tpl), tplNote,
      el("h2", {}, "Launch pad"), pad,
      el("div", { class: "actions" }, el("button", { class: "btn", onclick: hideModal }, "Cancel"), go));
    setCountValue(draft.count);
  };
  if (!hasWork) return form();
  showModal(el("h1", {}, "Start a new show?"),
    el("div", {}, `“${state.name}” has ${state.scenes.length} shape${state.scenes.length > 1 ? "s" : ""} on the timeline. Save it as a file first? You can open it again later with Open.`),
    el("div", { class: "actions" },
      el("button", { class: "btn", onclick: hideModal }, "Cancel"),
      el("button", { class: "btn", onclick: form }, "Don't save"),
      el("button", { class: "btn primary", onclick: () => { saveProjectFile(); form(); } }, "Save, then new show")));
}

/* ---------------------------------------------------------------- shape creator */

const CREATOR_FONTS = ["Nirmala UI", "Shruti", "Noto Sans Gujarati", "Mangal", "Segoe UI", "Arial Black", "Impact", "Georgia", "Times New Roman", "Segoe Script"];

/** Closest pair in a 2D/3D point list (spatial hash, exact below `cell`). */
function closestPair(pts, cell) {
  const grid = new Map(), key = (a, b, c) => a + "," + b + "," + c, inv = 1 / cell;
  pts.forEach((p, i) => {
    const k = key(Math.floor(p[0] * inv), Math.floor(p[1] * inv), Math.floor((p[2] || 0) * inv));
    (grid.get(k) || grid.set(k, []).get(k)).push(i);
  });
  let best = cell;
  pts.forEach((p, i) => {
    const cx = Math.floor(p[0] * inv), cy = Math.floor(p[1] * inv), cz = Math.floor((p[2] || 0) * inv);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const other = grid.get(key(cx + dx, cy + dy, cz + dz));
      if (!other) continue;
      for (const j of other) if (j > i) {
        const d = Math.hypot(p[0] - pts[j][0], p[1] - pts[j][1], (p[2] || 0) - (pts[j][2] || 0));
        if (d < best) best = d;
      }
    }
  });
  return best;
}

/**
 * Picks n evenly spread points from candidate points (2D or 3D):
 * farthest-point sampling, then a few rounds that move every point to the
 * middle of the candidates nearest to it, snapped back onto the artwork.
 */
function spreadPoints(cand, n, rounds = 8) {
  const m = cand.length, dim = cand[0].length;
  if (m < n) return null;
  const dist = new Float64Array(m).fill(Infinity), owner = new Int32Array(m);
  let c = [0, 0, 0];
  for (const p of cand) for (let k = 0; k < dim; k++) c[k] += p[k] / m;
  let next = 0, far = -1;
  for (let i = 0; i < m; i++) { const d = Math.hypot(cand[i][0] - c[0], cand[i][1] - c[1], (cand[i][2] || 0) - c[2]); if (d > far) { far = d; next = i; } }
  let chosen = [];
  for (let s = 0; s < n; s++) {
    chosen.push(next);
    const q = cand[next];
    let best = -1;
    for (let i = 0; i < m; i++) {
      const d = (cand[i][0] - q[0]) ** 2 + (cand[i][1] - q[1]) ** 2 + ((cand[i][2] || 0) - (q[2] || 0)) ** 2;
      if (d < dist[i]) { dist[i] = d; owner[i] = s; }
      if (dist[i] > best) { best = dist[i]; next = i; }
    }
  }
  for (let r = 0; r < rounds; r++) {
    // candidates -> nearest chosen point, through a grid so big fleets stay fast
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of cand) for (let k = 0; k < 3; k++) { const v = p[k] || 0; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
    const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-6);
    const cell = Math.max(span / Math.max(4, Math.sqrt(n)), 1e-6), inv = 1 / cell;
    const grid = new Map(), key = (a, b, d) => a + "," + b + "," + d;
    chosen.forEach((ci, s) => {
      const p = cand[ci], k = key(Math.floor(p[0] * inv), Math.floor(p[1] * inv), Math.floor((p[2] || 0) * inv));
      (grid.get(k) || grid.set(k, []).get(k)).push(s);
    });
    const sum = Array.from({ length: n }, () => [0, 0, 0, 0]);
    for (let i = 0; i < m; i++) {
      const p = cand[i], cx = Math.floor(p[0] * inv), cy = Math.floor(p[1] * inv), cz = Math.floor((p[2] || 0) * inv);
      let best = Infinity, own = owner[i];
      for (let reach = 1; reach <= 3 && best === Infinity; reach++) {
        for (let dx = -reach; dx <= reach; dx++) for (let dy = -reach; dy <= reach; dy++) for (let dz = (dim > 2 ? -reach : 0); dz <= (dim > 2 ? reach : 0); dz++) {
          const list = grid.get(key(cx + dx, cy + dy, cz + dz));
          if (!list) continue;
          for (const s of list) {
            const q = cand[chosen[s]], d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + ((p[2] || 0) - (q[2] || 0)) ** 2;
            if (d < best) { best = d; own = s; }
          }
        }
      }
      owner[i] = own;
      const a = sum[own]; a[0] += p[0]; a[1] += p[1]; a[2] += p[2] || 0; a[3]++;
    }
    const bestD = new Float64Array(n).fill(Infinity), pick = chosen.slice();
    for (let i = 0; i < m; i++) {
      const a = sum[owner[i]], p = cand[i];
      const d = (p[0] - a[0] / a[3]) ** 2 + (p[1] - a[1] / a[3]) ** 2 + ((p[2] || 0) - a[2] / a[3]) ** 2;
      if (d < bestD[owner[i]]) { bestD[owner[i]] = d; pick[owner[i]] = i; }
    }
    chosen = pick;
  }
  return chosen.map((i) => cand[i]);
}

/** Thins a mask down to one-pixel centre lines (Zhang-Suen), so text and logos become line art. */
function thinMask(inside, w, h) {
  const img = inside.slice();
  for (let x = 0; x < w; x++) { img[x] = 0; img[(h - 1) * w + x] = 0; }
  for (let y = 0; y < h; y++) { img[y * w] = 0; img[y * w + w - 1] = 0; }
  for (let changed = true; changed;) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      const gone = [];
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!img[i]) continue;
        const p = [img[i - w], img[i - w + 1], img[i + 1], img[i + w + 1], img[i + w], img[i + w - 1], img[i - 1], img[i - w - 1]];
        const b = p[0] + p[1] + p[2] + p[3] + p[4] + p[5] + p[6] + p[7];
        if (b < 2 || b > 6) continue;
        let a = 0;
        for (let k = 0; k < 8; k++) if (!p[k] && p[(k + 1) % 8]) a++;
        if (a !== 1) continue;
        if (pass === 0 ? (p[0] && p[2] && p[4]) || (p[2] && p[4] && p[6]) : (p[0] && p[2] && p[6]) || (p[0] && p[4] && p[6])) continue;
        gone.push(i);
      }
      for (const i of gone) img[i] = 0;
      if (gone.length) changed = true;
    }
  }
  return img;
}

/** Candidate pixels of an artwork drawn on a canvas: all of it ("fill"), its centre lines ("lines") or its edges. */
function maskCandidates(canvas, { mode, invert, threshold }) {
  const w = canvas.width, h = canvas.height, data = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  let transparent = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) transparent++;
  const useAlpha = transparent > w * h * 0.02;      // artwork on a transparent background
  const inside = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const a = data[i * 4 + 3], lum = (data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114);
    let on = useAlpha ? a > 255 * threshold : lum < 255 * threshold;   // dark ink on a light background
    if (invert) on = !on;
    inside[i] = on ? 1 : 0;
  }
  const out = [], edges = mode === "edges", keep = mode === "lines" ? thinMask(inside, w, h) : inside;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!keep[y * w + x]) continue;
    if (edges) {
      const border = x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
        !inside[y * w + x - 1] || !inside[y * w + x + 1] || !inside[(y - 1) * w + x] || !inside[(y + 1) * w + x];
      if (!border) continue;
    }
    out.push([x, y]);
  }
  return out;
}

function shapeCreator() {
  const n = state.drone_count, SIZE = 840;   // artwork is sampled at 840 px for even spacing
  const art = el("canvas", { width: SIZE, height: SIZE, class: "creator-art" });      // the artwork (mask source)
  const view = el("canvas", { width: SIZE, height: SIZE, class: "creator-view" });    // the drones
  const actx = art.getContext("2d", { willReadFrequently: true });
  const opts = { source: "file", mode: "fill", extrude: 0, colours: false, invert: false, threshold: 0.5, spacing: Math.max(3, safeSpacing()), name: "", text: "ॐ", font: CREATOR_FONTS[0], bold: true };
  let result = null, raw3d = null, timer = null, fitSpacing = 0, colourGroups = [];
  /** Up to six colours of the artwork, each a paint group with that colour (near-black becomes white: a dark drone is invisible). */
  function artworkGroups(points) {
    const data = actx.getImageData(0, 0, SIZE, SIZE).data, reps = [], member = [];
    points.forEach((p, i) => {
      const k = (Math.round(p.src[1]) * SIZE + Math.round(p.src[0])) * 4;
      let c = [data[k], data[k + 1], data[k + 2]];
      if (Math.max(...c) < 70) c = [255, 255, 255];
      let best = -1, bd = 70 * 70 * 3;
      reps.forEach((r, j) => { const d = (r[0] - c[0]) ** 2 + (r[1] - c[1]) ** 2 + (r[2] - c[2]) ** 2; if (d < bd) { bd = d; best = j; } });
      if (best < 0 && reps.length < 6) { reps.push(c); best = reps.length - 1; }
      if (best < 0) { bd = Infinity; reps.forEach((r, j) => { const d = (r[0] - c[0]) ** 2 + (r[1] - c[1]) ** 2 + (r[2] - c[2]) ** 2; if (d < bd) { bd = d; best = j; } }); }
      member[i] = best;
    });
    if (reps.length < 2) return [];
    const hex = (c) => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
    return reps.map((c, j) => ({ name: "Colour " + (j + 1), enabled: true, indices: member.map((m, i) => (m === j ? i : -1)).filter((i) => i >= 0), layers: [newLook("solid", [hex(c)])] }))
      .filter((g) => g.indices.length);
  }
  const tooTallNow = (base, height, top) => base + height > top + 1e-6;
  const info = el("div", { class: "note" }, "Choose a file, type text or draw. The artwork is turned into exactly " + n + " drones.");
  const saveBtn = el("button", { class: "btn primary", disabled: true }, "Add to library");

  const clearArt = () => { actx.clearRect(0, 0, SIZE, SIZE); raw3d = null; };
  const fit = (w, h) => { const k = Math.min((SIZE - 48) / w, (SIZE - 48) / h); return [k, (SIZE - w * k) / 2, (SIZE - h * k) / 2]; };

  function compute() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      result = null; saveBtn.disabled = true;
      let pts2d = null, pts3d = null;
      if (raw3d) {                                       // a points file: keep its 3D layout
        if (raw3d.length < n) { info.textContent = `The file has ${raw3d.length} points; ${n} drones are needed.`; return draw(null); }
        pts3d = raw3d.length === n ? raw3d : spreadPoints(raw3d, n, 4);
      } else {
        let cand = maskCandidates(art, opts);
        if (cand.length > 60000) { const step = Math.ceil(cand.length / 60000); cand = cand.filter((_, i) => i % step === 0); }
        cand.forEach((p) => { p.src = [p[0], p[1]]; p[2] = 0; });
        if (opts.extrude > 0 && cand.length) {
          // 3D extrude: a second copy behind the first, shifted up and to the side so the depth
          // reads from the audience, joined by a few ribs
          const e = opts.extrude / 100 * SIZE, shift = (p, f) => { const q = [p[0] + e * 0.7 * f, p[1] - e * 0.5 * f, e * 1.1 * f]; q.src = p.src; return q; };
          const back = cand.map((p) => shift(p, 1));
          const ribs = [], anchors = spreadPoints(cand, Math.min(cand.length, Math.max(4, Math.min(24, Math.round(n / 25)))), 0) || [];
          for (const a of anchors) for (let f = 0.1; f < 0.95; f += 2.5 / Math.max(e, 2.5)) ribs.push(shift(a, f));
          cand = cand.concat(back, ribs);
        }
        if (cand.length < n) { info.textContent = cand.length ? `The artwork is too thin for ${n} drones (${cand.length} places found). Try "Filling the artwork", a bigger or bolder design, or fewer drones.` : "Nothing to place drones on yet."; return draw(null); }
        pts2d = spreadPoints(cand, n, 12);
      }
      // scale so the closest two drones are exactly `spacing` apart; x is depth, y is left/right, z is up
      let pts, flat = true;
      if (pts3d) {
        const d = closestPair(pts3d, 1e9), k = d > 0 ? Math.max(1, opts.spacing / d) : 1;
        pts = pts3d.map((p) => [p[0] * k, p[1] * k, p[2] * k]);
        flat = false;
      } else {
        const d = closestPair(pts2d, 1e9), k = opts.spacing / Math.max(d, 1e-6);
        pts = pts2d.map((p) => [p[2] * k, -p[0] * k, -p[1] * k]);
      }
      // fly it where the show flies its pictures: flat designs lean toward the audience, centred at the show altitude
      const st = LIB.profile.stage || { centre_altitude: 88, tilt_deg: 30 }, ca = Math.cos(st.tilt_deg * Math.PI / 180), sa = Math.sin(st.tilt_deg * Math.PI / 180);
      const mid = [0, 1, 2].map((i) => (Math.min(...pts.map((p) => p[i])) + Math.max(...pts.map((p) => p[i]))) / 2);
      pts = pts.map((p) => { const x = p[0] - mid[0], y = p[1] - mid[1], z = p[2] - mid[2]; return flat ? [x * ca - z * sa, y, x * sa + z * ca] : [x, y, z]; });
      const zlo = Math.min(...pts.map((p) => p[2])), zhi = Math.max(...pts.map((p) => p[2]));
      const height = zhi - zlo, width = Math.max(...pts.map((p) => p[1])) - Math.min(...pts.map((p) => p[1]));
      const top = (state.limits.max_altitude || 150) - 10;
      let z0 = st.centre_altitude;
      if (z0 + zhi > top) z0 = top - zhi;
      if (z0 + zlo < 12) z0 = 12 - zlo;
      const base = z0 + zlo;
      pts = pts.map((p) => [Math.round(p[0] * 1000) / 1000, Math.round(p[1] * 1000) / 1000, Math.round((p[2] + z0) * 1000) / 1000]);
      colourGroups = opts.colours && pts2d ? artworkGroups(pts2d) : [];
      result = pts;
      fitSpacing = Math.floor(opts.spacing * (top - 12) / Math.max(height, 1e-6) * 10) / 10;
      fitBtn.hidden = !tooTallNow(base, height, top);
      const tooTall = tooTallNow(base, height, top);
      info.textContent = (colourGroups.length ? `${colourGroups.length} colours kept as paint groups. ` : "") + `${n} drones, ${opts.spacing} m apart at the closest. ${width.toFixed(0)} m wide, ${height.toFixed(0)} m tall, flying at ${base.toFixed(0)}–${(base + height).toFixed(0)} m.` +
        (tooTall ? ` That is above your ${state.limits.max_altitude} m altitude limit: use a simpler design or a smaller spacing.` : "") +
        (width > 220 ? ` That is very wide${opts.mode !== "fill" ? ': "Filling the artwork" packs the drones closer' : ""}; a design on two lines or a smaller spacing also helps.` : "") +
        (opts.spacing < safeSpacing() ? ` Under ${safeSpacing()} m the flights into and out of this shape are not guaranteed to keep your ${state.limits.min_distance} m safety distance; the export check will tell.` : "");
      saveBtn.disabled = false;
      draw(pts);
    }, 180);
  }

  function draw(pts) {
    const c = view.getContext("2d");
    c.fillStyle = "#07080c"; c.fillRect(0, 0, SIZE, SIZE);
    if (!pts) return;
    // seen a little from the side when the shape has depth, so the extrusion shows
    const deep = opts.extrude > 0 || !!raw3d, cy = Math.cos(deep ? 0.5 : 0), sy = Math.sin(deep ? 0.5 : 0);
    const ys = pts.map((p) => -p[1] * cy + p[0] * sy), zs = pts.map((p) => p[2]);
    const lo = [Math.min(...ys), Math.min(...zs)], hi = [Math.max(...ys), Math.max(...zs)];
    const [k, ox, oy] = fit(Math.max(hi[0] - lo[0], 1), Math.max(hi[1] - lo[1], 1));
    c.fillStyle = "#ffc247"; c.shadowColor = "#ffc247"; c.shadowBlur = n > 500 ? 0 : 10;
    const r = n > 1500 ? 2 : n > 500 ? 2.8 : n > 200 ? 4 : 5.2;
    for (let i = 0; i < pts.length; i++) { c.beginPath(); c.arc(ox + (ys[i] - lo[0]) * k, SIZE - oy - (zs[i] - lo[1]) * k, r, 0, 6.283); c.fill(); }
  }

  function drawImage(img) {
    clearArt();
    const [k, ox, oy] = fit(img.width || img.naturalWidth || SIZE, img.height || img.naturalHeight || SIZE);
    actx.drawImage(img, ox, oy, (img.width || SIZE) * k, (img.height || SIZE) * k);
    compute();
  }

  function drawText() {
    clearArt();
    const lines = (opts.text || "").split("\n").filter(Boolean);
    if (!lines.length) return compute();
    let size = 600;
    actx.textAlign = "center"; actx.textBaseline = "middle"; actx.fillStyle = "#000";
    const font = () => `${opts.bold ? "bold " : ""}${size}px "${opts.font}", "Nirmala UI", sans-serif`;
    for (; size > 24; size -= 8) {
      actx.font = font();
      if (Math.max(...lines.map((l) => actx.measureText(l).width)) <= SIZE - 60 && size * 1.15 * lines.length <= SIZE - 60) break;
    }
    actx.font = font();
    lines.forEach((l, i) => actx.fillText(l, SIZE / 2, SIZE / 2 + (i - (lines.length - 1) / 2) * size * 1.15));
    compute();
  }

  async function loadFile(file) {
    if (!file) return;
    if (!opts.name) { opts.name = file.name.replace(/\.[^.]+$/, ""); nameIn.value = opts.name; }
    const ext = file.name.toLowerCase().split(".").pop();
    if (["csv", "txt", "json"].includes(ext)) {
      const text = await file.text();
      let rows;
      try { rows = ext === "json" ? (JSON.parse(text).points || JSON.parse(text)) : text.split(/\r?\n/).map((l) => l.split(/[,;\s]+/).filter((v) => v !== "").map(Number)); }
      catch (e) { return toast("Could not read the points in that file."); }
      rows = rows.filter((r) => Array.isArray(r) && r.length >= 2 && r.every((v) => Number.isFinite(v)));
      if (!rows.length) return toast("No points found. Use one point per line: x, y, z (or y, z for a flat shape).");
      clearArt();
      raw3d = rows.map((r) => (r.length >= 3 ? [r[0], r[1], r[2]] : [0, -r[0], r[1]]));
      return compute();
    }
    const img = new Image();
    img.onload = () => {
      // an SVG without a size reports 0 x 0: give it one
      if (!img.width) { img.width = SIZE; img.height = SIZE; }
      drawImage(img); URL.revokeObjectURL(img.src);
    };
    img.onerror = () => toast("That file could not be read as an image or SVG.");
    img.src = URL.createObjectURL(ext === "svg" ? new Blob([await file.text()], { type: "image/svg+xml" }) : file);
  }

  // freehand drawing straight onto the artwork canvas
  let stroke = null;
  const at = (e) => { const r = art.getBoundingClientRect(); return [(e.clientX - r.left) * SIZE / r.width, (e.clientY - r.top) * SIZE / r.height]; };
  art.onpointerdown = (e) => { if (opts.source !== "draw") return; stroke = at(e); art.setPointerCapture(e.pointerId); };
  art.onpointermove = (e) => {
    if (!stroke) return;
    const p = at(e);
    actx.strokeStyle = "#000"; actx.lineWidth = 18; actx.lineCap = "round";
    actx.beginPath(); actx.moveTo(stroke[0], stroke[1]); actx.lineTo(p[0], p[1]); actx.stroke();
    stroke = p;
  };
  art.onpointerup = () => { if (stroke) { stroke = null; compute(); } };

  const nameIn = el("input", { type: "text", placeholder: "Shape name", style: "width:100%", oninput: () => { opts.name = nameIn.value; } });
  const fileIn = el("input", { type: "file", accept: ".svg,.png,.jpg,.jpeg,.webp,.gif,.bmp,.csv,.txt,.json", onchange: () => loadFile(fileIn.files[0]) });
  const textIn = el("textarea", { rows: 2, style: "width:100%", oninput: () => { opts.text = textIn.value; drawText(); } }, opts.text);
  const fontIn = el("select", { onchange: () => { opts.font = fontIn.value; drawText(); } }, CREATOR_FONTS.map((f) => el("option", { value: f }, f)));
  const boldIn = el("input", { type: "checkbox", checked: true, onchange: () => { opts.bold = boldIn.checked; drawText(); } });
  // every font installed on this computer
  api("/api/fonts").then((d) => {
    if (!d.fonts || !d.fonts.length) return;
    const first = CREATOR_FONTS.filter((f) => d.fonts.includes(f));
    fontIn.replaceChildren(...[...first, ...d.fonts.filter((f) => !first.includes(f))].map((f) => el("option", { value: f, selected: f === opts.font }, f)));
    if (!d.fonts.includes(opts.font) && first.length) { opts.font = first[0]; fontIn.value = opts.font; }
  }).catch(() => {});
  const panes = {
    file: el("div", { class: "creator-pane" }, fileIn, el("div", { class: "note" }, "SVG, PNG, JPG and other images, or a points file (CSV, TXT or JSON with x, y, z per line). Dark artwork on a light or transparent background works best.")),
    text: el("div", { class: "creator-pane" }, textIn, el("div", { class: "row two" }, el("label", {}, "Font"), el("div", { class: "pair" }, fontIn, el("label", { class: "check" }, boldIn, "Bold"))), el("div", { class: "note" }, "Any language your computer can type, including Gujarati and Hindi. Press Enter for a second line.")),
    draw: el("div", { class: "creator-pane" }, el("div", { class: "note" }, "Draw on the left square with the mouse."), el("button", { class: "btn tiny", onclick: () => { clearArt(); compute(); } }, "Clear drawing")),
  };
  const tabs = el("div", { class: "chips" });
  const setSource = (s) => {
    opts.source = s;
    tabs.replaceChildren(...[["file", "SVG, image or points file"], ["text", "Text"], ["draw", "Draw"]].map(([id, label]) =>
      el("button", { class: "chip" + (s === id ? " active" : ""), onclick: () => setSource(id) }, label)));
    for (const [id, pane] of Object.entries(panes)) pane.hidden = id !== s;
    art.style.cursor = s === "draw" ? "crosshair" : "default";
    // small fleets read best as line art; big fleets need several drones abreast to stay compact
    opts.mode = s === "file" || n > 150 ? "fill" : "lines";
    modeIn.value = opts.mode;
    clearArt();
    if (s === "text") drawText(); else compute();
  };
  const check = (label, key) => { const cb = el("input", { type: "checkbox", onchange: () => { opts[key] = cb.checked; compute(); } }); return el("label", { class: "check" }, cb, label); };
  const modeIn = el("select", { onchange: () => { opts.mode = modeIn.value; compute(); } },
    el("option", { value: "lines" }, "On the centre lines"), el("option", { value: "fill" }, "Filling the artwork"), el("option", { value: "edges" }, "On the edges"));
  const spacing = el("input", { type: "number", value: opts.spacing, min: 1, max: 10, step: 0.1, style: "width:80px", onchange: () => { opts.spacing = Math.max(1, parseFloat(spacing.value) || 3); compute(); } });
  const depthIn = el("input", { type: "range", min: 0, max: 30, step: 1, value: 0, title: "0 is flat. Higher adds a second copy behind the first with ribs between them, like extruded 3D letters. Works best with drones on the edges.",
    oninput: () => { opts.extrude = parseFloat(depthIn.value); if (opts.extrude > 0 && !depthIn.dataset.on) { opts.mode = "edges"; modeIn.value = "edges"; } depthIn.dataset.on = opts.extrude > 0 ? "1" : ""; compute(); } });
  const fitBtn = el("button", { class: "btn tiny", hidden: true, title: "Bring the drones closer together until the shape fits under your altitude limit", onclick: () => {
    opts.spacing = Math.max(1, fitSpacing); spacing.value = opts.spacing; compute();
  } }, "Fit under the altitude limit");
  const thresh = el("input", { type: "range", min: 0.1, max: 0.9, step: 0.05, value: opts.threshold, oninput: () => { opts.threshold = parseFloat(thresh.value); compute(); } });
  saveBtn.onclick = async () => {
    if (!result) return;
    saveBtn.disabled = true;
    try {
      const saved = await api("/api/shapes", { drone_count: n, name: opts.name || (opts.source === "text" ? opts.text.split("\n")[0] : "My shape"), points: result, groups: colourGroups });
      await loadLibrary(n);
      sourceFilter = "My shapes";
      renderLibrary(); hideModal();
      toast(`“${saved.name}” is in the library for ${n} drones.`, true);
    } catch (e) { toast(e.message); saveBtn.disabled = false; }
  };

  showModal(el("h1", {}, `Create a shape for ${n} drones`), tabs, panes.file, panes.text, panes.draw,
    el("div", { class: "creator-canvases" }, el("div", {}, el("div", { class: "note" }, "Artwork"), art), el("div", {}, el("div", { class: "note" }, `As ${n} drones`), view)),
    el("div", { class: "creator-opts" }, el("label", { class: "check" }, "Place drones", modeIn), check("Invert", "invert"),
      el("label", { class: "check" }, "3D depth", depthIn), check("Keep the artwork's colours", "colours"),
      el("label", { class: "check" }, "Sensitivity", thresh), el("label", { class: "check" }, "Closest drones", spacing, "m"), fitBtn),
    info,
    el("div", { class: "row two" }, el("label", {}, "Name"), nameIn),
    el("div", { class: "actions" }, el("button", { class: "btn", onclick: hideModal }, "Cancel"), saveBtn));
  $("modalCard").classList.add("wide");
  setSource("file");
}
