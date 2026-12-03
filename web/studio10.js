/* Flybit Composer - a screen in the sky: an image or a video played on the drones.

   Every drone is a pixel. "Sky screen" lays the fleet out in rows and columns; the card
   "Picture or video on the drones" in a scene's panel then plays an image or a video on it
   (or on any other shape: the picture is laid over the shape as the audience sees it).
   The composer reads the colour of every drone on every frame of the hold and sends it to
   the server as one picture, a row per frame and a column per drone. The export puts those
   colours into the Blender file under the looks of the scene, like the colours of a show
   imported from Blender. A scene carries `screen: { file, frames, fps, loop, fit, name, shape, on }`. */

const screenRef = (sc) => (sc && sc.screen && sc.screen.file && sc.screen.shape === sc.shape_id ? sc.screen : null);
const screenOn = (sc) => { const s = screenRef(sc); return !!(s && s.on !== false); };
const showFps = () => state.fps || (LIB.profile && LIB.profile.fps) || 24;

/** Colours the stage draws under the looks of a scene that plays a picture or a video. */
function screenStageColors(sc) {
  if (!screenOn(sc)) return null;
  const s = sc.screen, pic = blenderPicture("screens", s.file, () => requestPreview());
  if (!pic || pic.w !== state.drone_count) return null;
  return { ...pic, fps: s.fps || 24, seconds: Math.max(0.5, sc.hold), loop: !!s.loop };
}

/** A strip for the timeline: the picture's colours across the screen, a third of the way in. */
function screenRampCss(sc) {
  const pic = blenderPicture("screens", sc.screen.file, () => renderTimelineSoon());
  if (!pic) return "linear-gradient(90deg,#333,#555)";
  const stops = [], row = Math.floor(pic.h / 3) * pic.w * 4, mid = Math.floor(pic.w / 2);
  for (let k = 0; k < 10; k++) {
    const i = row + ((mid + Math.floor((k - 5) * pic.w / 40) + pic.w) % pic.w) * 4;
    stops.push(`rgb(${pic.data[i]},${pic.data[i + 1]},${pic.data[i + 2]})`);
  }
  return `linear-gradient(90deg, ${stops.join(",")})`;
}

/** Where every drone of a shape sits on the picture, as the audience sees the shape:
    { w, h, at: [pixel index per drone], aspect }. A sky screen gets exactly one pixel a drone. */
function screenLayout(points) {
  let y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity, x0 = Infinity, x1 = -Infinity;
  for (const p of points) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]); }
  const wide = Math.max(y1 - y0, 0.01), high = Math.max(z1 - z0, 0.01), tall = Math.hypot(z1 - z0, x1 - x0) || 0.01;
  // how many different columns and rows the shape has: its drones' places, grouped
  const steps = (values, span) => {
    const v = values.slice().sort((a, b) => a - b), gaps = [];
    for (let i = 1; i < v.length; i++) if (v[i] - v[i - 1] > 0.05) gaps.push(v[i] - v[i - 1]);
    if (!gaps.length) return 1;
    gaps.sort((a, b) => a - b);
    return Math.max(2, Math.min(240, Math.round(span / gaps[Math.floor(gaps.length / 2)]) + 1));
  };
  let w = steps(points.map((p) => p[1]), wide), h = steps(points.map((p) => p[2]), high);
  if (w * h > points.length * 12) { const k = Math.sqrt(points.length * 12 / (w * h)); w = Math.max(2, Math.round(w * k)); h = Math.max(2, Math.round(h * k)); }
  const at = points.map((p) => {
    const u = (y1 - p[1]) / wide, v = (z1 - p[2]) / high;          // audience's left is +y, the top is +z
    return Math.min(h - 1, Math.round(v * (h - 1))) * w + Math.min(w - 1, Math.round(u * (w - 1)));
  });
  return { w, h, at, aspect: wide / tall };
}

/** Draws an image or a video frame onto the small canvas of the screen. fit: "fill" crops, "fit" shows all of it. */
function drawOnScreen(g, big, source, sw, sh, L, fit) {
  const bw = big.canvas.width, bh = big.canvas.height, want = L.aspect, have = sw / sh;
  big.fillStyle = "#000"; big.fillRect(0, 0, bw, bh);
  if (fit === "fit") {
    const k = have > want ? 1 : have / want, m = have > want ? want / have : 1;      // share of the screen the picture covers
    big.drawImage(source, 0, 0, sw, sh, bw * (1 - k) / 2, bh * (1 - m) / 2, bw * k, bh * m);
  } else {
    const cw = have > want ? sh * want : sw, ch = have > want ? sh : sw / want;
    big.drawImage(source, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, bw, bh);
  }
  g.clearRect(0, 0, L.w, L.h);
  g.drawImage(big.canvas, 0, 0, bw, bh, 0, 0, L.w, L.h);
  return g.getImageData(0, 0, L.w, L.h).data;
}

/** Reads the colours of every drone for the whole hold from an image or video file.
    Returns { bytes, frames, seconds } - `seconds` is the length of a video. */
async function readScreenMedia(file, points, fit, maxSeconds, onProgress) {
  const L = screenLayout(points), n = points.length, fps = showFps();
  const small = document.createElement("canvas"); small.width = L.w; small.height = L.h;
  const g = small.getContext("2d", { willReadFrequently: true });
  const bigC = document.createElement("canvas"); bigC.width = L.w * 4; bigC.height = L.h * 4;
  const big = bigC.getContext("2d");
  big.imageSmoothingQuality = g.imageSmoothingQuality = "high";
  const url = URL.createObjectURL(file);
  const put = (bytes, k, px) => { for (let i = 0; i < n; i++) { const s = L.at[i] * 4, d = (k * n + i) * 3; bytes[d] = px[s]; bytes[d + 1] = px[s + 1]; bytes[d + 2] = px[s + 2]; } };
  try {
    if (!/^video\//.test(file.type) && !/\.(mp4|webm|mov|m4v|ogv)$/i.test(file.name)) {
      const img = new Image();
      await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error("That image cannot be opened. Use PNG, JPG, WebP or GIF.")); img.src = url; });
      const bytes = new Uint8Array(n * 3);
      put(bytes, 0, drawOnScreen(g, big, img, img.naturalWidth, img.naturalHeight, L, fit));
      return { bytes, frames: 1, seconds: 0 };
    }
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto";
    await new Promise((ok, bad) => { v.onloadeddata = ok; v.onerror = () => bad(new Error("This browser cannot play that video. MP4 (H.264) and WebM work everywhere.")); v.src = url; });
    const seconds = Math.min(v.duration || 0, maxSeconds);
    if (!(seconds > 0.1)) throw new Error("That video has no length.");
    const frames = Math.max(2, Math.round(seconds * fps)), bytes = new Uint8Array(frames * n * 3);
    for (let k = 0; k < frames; k++) {
      await new Promise((ok) => { v.onseeked = ok; v.currentTime = Math.min(v.duration - 0.01, k / fps); });
      put(bytes, k, drawOnScreen(g, big, v, v.videoWidth, v.videoHeight, L, fit));
      if (onProgress && k % 12 === 0) onProgress(k / frames);
    }
    return { bytes, frames, seconds };
  } finally { URL.revokeObjectURL(url); }
}

const SCREEN_FILES = {};        // the file last chosen for a scene, so "Fill / Fit" can read it again without asking

/** Plays a file on the drones of a scene. */
async function playOnScreen(sc, file, soft, note) {
  const shape = shapesById[sc.shape_id];
  if (!shape) return;
  const fit = (sc.screen && sc.screen.fit) || "fill", say = (t) => { if (note) note.textContent = t; };
  try {
    say("Reading the picture…");
    const got = await readScreenMedia(file, shape.points, fit, 120, (p) => say(`Reading the video: ${Math.round(p * 100)}%`));
    say("Sending the colours…");
    const res = await fetch(`/api/screen-lights?w=${state.drone_count}&h=${got.frames}`, { method: "POST", body: got.bytes });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || "The colours could not be stored.");
    SCREEN_FILES[sc.uid] = file;
    const video = got.frames > 1;
    sc.screen = { file: data.file, frames: got.frames, fps: showFps(), loop: video, fit, name: file.name, shape: sc.shape_id, on: true, seconds: Math.round(got.seconds * 10) / 10 };
    // the looks of the composer step aside, as they do for Blender's colours; a video sets the hold to its length
    sc.layers.forEach((l) => { l.enabled = false; });
    (sc.groups || []).forEach((g) => { g.enabled = false; });
    if (video) sc.hold = Math.max(2, Math.round(got.seconds * 10) / 10);
    soft(true);
    toast(video ? `“${file.name}” plays on the drones; the hold is now ${sc.hold} s, the length of the video.` : `“${file.name}” is on the drones.`, true);
  } catch (e) { say(""); toast(e.message); }
}

function chooseScreenFile(sc, soft, note) {
  const input = el("input", { type: "file", accept: "image/*,video/*,.mp4,.webm,.mov" });
  input.onchange = () => { if (input.files[0]) playOnScreen(sc, input.files[0], soft, note); };
  input.click();
}

/** Scene panel: an image or a video on the drones of this scene. */
function screenCard(sc, soft) {
  const s = screenRef(sc), note = el("div", { class: "note" });
  const card = el("div", { class: "card screen-card" });
  const stale = sc.screen && sc.screen.file && !s;
  card.append(el("div", { class: "card-head" }, el("h3", {}, "Picture or video on the drones"),
    s ? switchBox(s.on !== false, (v) => {
      s.on = v;
      if (v) { sc.layers.forEach((l) => { l.enabled = false; }); (sc.groups || []).forEach((g) => { g.enabled = false; }); }
      else if (!onLooks(sc.layers).length && sc.layers.length) sc.layers[0].enabled = true;
      soft(true);
    }) : null));
  if (!s) {
    note.textContent = stale ? "The shape of this scene was changed, so its picture no longer fits. Choose the file again."
      : "Every drone becomes a pixel: choose an image or a video and the drones of this scene show it, like a screen in the sky. It works best on a Sky screen (the button above the library), and on any dense shape.";
    card.append(note, el("button", { class: "btn", onclick: () => chooseScreenFile(sc, soft, note) }, "Choose an image or a video"));
    return card;
  }
  const video = s.frames > 1;
  note.textContent = `“${s.name}”` + (video ? ` · video, ${s.seconds || Math.round(s.frames / s.fps * 10) / 10} s at ${s.fps} frames a second` : " · image")
    + ". The drones wear it under the looks of this scene: switch a look on to put it on top.";
  card.append(note,
    selectRow("Picture", s.fit || "fill", [["fill", "Fill the shape (crop the edges)"], ["fit", "Show all of it (black bars)"]], (v) => {
      s.fit = v;
      if (SCREEN_FILES[sc.uid]) playOnScreen(sc, SCREEN_FILES[sc.uid], soft, note); else { save(); note.textContent = "Choose the file again to apply this."; }
    }));
  if (video) {
    const loop = el("input", { type: "checkbox", onchange: () => { s.loop = loop.checked; soft(false); } });
    loop.checked = !!s.loop;
    card.append(el("label", { class: "check-row" }, loop, el("span", {}, "Start the video again when the hold is longer than the video (off: its last picture stays).")));
  }
  card.append(el("div", { class: "actions" },
    el("button", { class: "btn tiny", onclick: () => chooseScreenFile(sc, soft, note) }, "Another file"),
    el("button", { class: "btn tiny danger", onclick: () => { sc.screen = null; if (!onLooks(sc.layers).length && sc.layers.length) sc.layers[0].enabled = true; soft(true); } }, "Remove")));
  return card;
}

/** "Sky screen": the fleet in rows and columns, added to the timeline, ready for a picture or a video. */
function skyScreenDialog() {
  const n = state.drone_count, gap = safeSpacing();
  // layouts for this fleet: wide screen, classic TV, square, banner
  const options = [];
  for (const [label, ratio] of [["Wide screen (16:9)", 16 / 9], ["Classic TV (4:3)", 4 / 3], ["Square", 1], ["Banner (3:1)", 3], ["Tall poster (3:4)", 3 / 4]]) {
    let best = null;
    for (let c = 2; c <= n; c++) {
      const r = Math.ceil(n / c), miss = Math.abs(c / r - ratio) + (c * r - n) * 0.02;      // close to the ratio, last row as full as it can be
      if (!best || miss < best.miss) best = { c, r, miss };
    }
    if (best && !options.some((o) => o.c === best.c)) options.push({ label, ...best });
  }
  let pick = options[0];
  const space = el("input", { type: "number", min: 1, max: 10, step: 0.1, value: gap, style: "width:80px" });
  const info = el("div", { class: "note" }), list = el("div", { class: "chips" });
  const tell = () => {
    const d = parseFloat(space.value) || gap, last = n - pick.c * (pick.r - 1);
    info.textContent = `${pick.c} drones across, ${pick.r} rows` + (last < pick.c ? ` (the bottom row has ${last})` : "") + `: a screen ${Math.round((pick.c - 1) * d)} m wide and ${Math.round((pick.r - 1) * d)} m high.`
      + (d < state.limits.min_distance ? ` Closer than your minimum distance of ${state.limits.min_distance} m.` : "");
    list.replaceChildren(...options.map((o) => el("button", { class: "chip" + (o === pick ? " active" : ""), onclick: () => { pick = o; tell(); } }, `${o.label} · ${o.c} × ${o.r}`)));
  };
  space.oninput = tell;
  const go = el("button", { class: "btn primary", onclick: async () => {
    go.disabled = true;
    try {
      const saved = await api("/api/screen-shape", { drone_count: n, columns: pick.c, spacing: parseFloat(space.value) || gap });
      await loadLibrary(n);
      renderLibrary();
      hideModal();
      addScene(shapesById[saved.id]);
      const sc = scene();
      sc.layers.forEach((l) => { l.enabled = true; });
      toast(`“${saved.name}” is in My shapes and on the timeline. Now choose the image or video it plays.`, true);
      chooseScreenFile(sc, (structural) => { save(); if (structural) refresh(); else { renderTimelineSoon(); requestPreview(); } }, null);
    } catch (e) { go.disabled = false; toast(e.message); }
  } }, "Make the screen and choose a file");
  showModal(el("h1", {}, "Sky screen"),
    el("div", { class: "note" }, `A screen in the sky made of your ${n} drones, every drone a pixel. It goes on the timeline as a scene; the image or video you choose plays on it for the hold of that scene. Skybrush plans the flights into and out of it as for any shape.`),
    list, el("div", { class: "row two" }, el("label", {}, "Distance between drones (m)"), space), info,
    el("div", { class: "note" }, `With ${n} pixels, bold pictures read best: logos, flags, large letters, faces close up, simple animation. Fine detail and small text are lost.`),
    el("div", { class: "actions" }, el("button", { class: "btn", onclick: hideModal }, "Close"), go));
  tell();
}

/* ---------------------------------------------------------------- the transition planner */

/** Whether this show is built by the composer's own engine (no Blender) and the engine can run here. */
const engineOn = () => state.engine === "raghava" && !!(LIB.engine && LIB.engine.available);

/** Show settings: what builds the show - Blender with Skybrush Studio, or the composer's own engine. */
function engineCard() {
  const info = LIB.engine || {}, own = state.engine === "raghava";
  const tick = el("input", { type: "checkbox", onchange: () => {
    if (tick.checked) state.engine = "raghava"; else delete state.engine;
    save(); renderShowTab(); if (typeof planSoon === "function") planSoon();
  } });
  tick.checked = own;
  tick.disabled = !info.available && !own;
  // the two standing hints of the page name who plans the movement
  const stageHint = $("stageHint"), timelineHint = $("timelineHint");
  if (stageHint) stageHint.textContent = `Drag to orbit. Lights preview only: the exact Python effect that goes into the show. All drone movement is planned by ${own ? "the Raghava engine" : "Skybrush in Blender"}.`;
  if (timelineHint) timelineHint.textContent = `Click a shape to add it. Drag blocks to reorder. Takeoff, transitions, return and landing are flown by ${own ? "Raghava" : "Skybrush"}; click them to set their lights.`;
  return el("div", { class: "card planner-card" },
    el("div", { class: "card-head" }, el("h3", {}, "Show engine")),
    el("label", { class: "check-row" }, tick, el("span", {}, el("b", {}, "Build the show with the Raghava engine"), " (no Blender, no Skybrush Studio)")),
    !info.available ? el("div", { class: "note warn" }, "The Raghava engine cannot run on this computer yet: " + (info.why || "it was not found") + ".") : null,
    el("div", { class: "note" }, own
      ? "Raghava plans the show, works out where every drone is on every frame and which colour it shows, checks the flight and writes the .skyc file. Blender is not started, so there is no .blend file, and an export takes a fraction of the time. Takeoff, return and landing follow the classic rules, with the same speeds and the same frames. If the engine cannot build a show, Blender builds it and the result says so."
      : "Off: Blender builds the show with Skybrush Studio, as before. Switch this on to build the same show without Blender; compare the two on a show you know before you fly from it."));
}

/** Export result: what the engine did, and how it checked itself. */
function engineSummary(r) {
  const e = r.engine || {};
  return el("div", { class: "note raghava-note" },
    el("b", {}, "Built by the Raghava engine, without Blender. "),
    `The plan, the position and the colour of every drone, the flight check and the show file are the composer's own. Before anything was written the engine was held against its plan: on every formation every drone stands on its place to ${e.hold_error < 0.000001 ? "less than a thousandth of a millimetre" : (e.hold_error * 1000).toFixed(3) + " mm"}.`);
}

/** Show settings: who pairs the drones with the places of the next formation. */
function plannerCard() {
  const engine = state.engine === "raghava", own = engine || state.planner === "raghava";
  const tick = el("input", { type: "checkbox", onchange: () => { state.planner = tick.checked ? "raghava" : "server"; save(); renderShowTab(); } });
  tick.checked = own;
  tick.disabled = engine;          // the engine plans its transitions with Raghava
  return el("div", { class: "card planner-card" },
    el("div", { class: "card-head" }, el("h3", {}, "Transition planner")),
    el("label", { class: "check-row" }, tick, el("span", {}, el("b", {}, "Plan transitions with Raghava"), " (our own planner, on this computer, no server)")),
    el("div", { class: "note" }, engine
      ? "The Raghava engine plans its transitions with the Raghava planner: every drone is paired with its place in the next formation, the pairing is proven optimal, and the exact closest approach of every two drones is worked out. Tight formations open up for the flight. Every transition is listed in the export's result."
      : own
      ? "Raghava pairs every drone with its place in the next formation, proves the pairing optimal, and works out the exact closest approach of every two drones. Where two formations are too tight to fly straight from one into the other, the first opens up a little, the fleet flies, and the second gathers. Takeoff, return and landing stay Skybrush's. Every transition is listed in the export's result."
      : "Off: Skybrush Studio Server is asked first. Only the planning of the flights goes to it; the show is always built, checked and exported on this computer."),
    own ? null : skybrushServerNote());
}

/** What to expect from the Skybrush server for this show, and what it did in the last export. */
function skybrushServerNote() {
  const out = [], many = state.drone_count > 64;
  const used = lastJob && lastJob.report && lastJob.report.planner, check = lastJob && lastJob.report && lastJob.report.check;
  if (many) out.push(el("div", { class: "note warn" }, el("b", {}, `The free community server will refuse this show: it plans up to 64 drones, this show has ${state.drone_count}. `),
    "Skybrush then plans the flights inside Blender with its own simpler planner, which does not open tight formations and can bring drones closer than your safety distance. Tick Raghava above to keep the distance, or give the Skybrush add-on in Blender a Studio Server licence (Preferences → Add-ons → Skybrush Studio: local server on port 8000, or an API key). The Skybrush Server that talks to the drones (skybrushd) is a different program and does not plan flights."));
  if (used && used.requested === "server" && used.used !== "server")
    out.push(el("div", { class: "note warn" }, el("b", {}, "In the last export the server did not plan the show. "), (used.notes || []).join(" "),
      check && check.min_distance !== null && check.min_distance !== undefined && check.min_distance < state.limits.min_distance / 1.05 ? ` Drones came within ${check.min_distance} m of each other (your limit is ${state.limits.min_distance} m): do not fly that export.` : ""));
  else if (used && used.requested === "server" && used.used === "server")
    out.push(el("div", { class: "note" }, "In the last export Skybrush Studio Server planned the flights."));
  return out.length ? el("div", {}, ...out) : null;
}

/** Export result: what Raghava planned, transition by transition. */
function raghavaSummary(r) {
  const plans = r.raghava || [], opened = plans.filter((p) => p.opened), tight = plans.filter((p) => !p.enough);
  const closest = plans.reduce((a, p) => Math.min(a, p.clearance), Infinity), ms = plans.reduce((a, p) => a + p.ms, 0);
  const rows = plans.map((p) => el("tr", { class: p.enough ? "" : "bad" },
    el("td", {}, p.name),
    el("td", {}, p.clearance.toFixed(2) + " m"),
    el("td", {}, p.opened ? `${p.as_it_is.toFixed(2)} m` : "–"),
    el("td", {}, p.opened ? `opens ×${p.opened[0].toFixed(2)}` + (p.opened[1] > 1 ? ` (×${p.opened[1].toFixed(2)} up)` : "") : "straight"),
    el("td", {}, p.method === "exact" ? "proven" : "pair rule")));
  const table = el("table", { class: "raghava-table" },
    el("tr", {}, el("th", {}, "Flight into"), el("th", {}, "Closest"), el("th", {}, "Flown straight"), el("th", {}, "How"), el("th", {}, "Pairing")), rows);
  const more = el("details", {}, el("summary", {}, "Every transition"), table);
  return el("div", { class: "note raghava-note" },
    el("b", {}, "Transitions planned by Raghava. "),
    `${plans.length} flight${plans.length === 1 ? "" : "s"} between formations, planned in ${ms < 100 ? "under 0.1" : (ms / 1000).toFixed(1)} s. Closest approach in any of them: ${isFinite(closest) ? closest.toFixed(2) : "–"} m (exact). `
    + (opened.length ? `In ${opened.length} of them the formations open up for the flight. ` : "All of them fly straight. ")
    + (tight.length ? `${tight.length} could not reach the wanted distance; see the warnings.` : ""), more);
}

/* ---------------------------------------------------------------- export speed */

/** Show settings: how finely the lights are written into the show file. */
function exportCard() {
  const fps = state.fps || (LIB.profile && LIB.profile.fps) || 24;
  const now = (state.export && state.export.light_fps) || 25;
  const options = [[25, `Every frame (${fps} a second): every flicker as designed`],
    [Math.floor(fps / 2), `Every 2nd frame (${Math.round(fps / 2)} a second): export about twice as fast`],
    [Math.floor(fps / 3), `Every 3rd frame (${Math.round(fps / 3)} a second): about three times as fast`]];
  const pick = options.find((o) => o[0] === now) ? now : 25;
  return el("div", { class: "card" },
    el("div", { class: "card-head" }, el("h3", {}, "Export")),
    selectRow("Lights in the show file", String(pick), options.map((o) => [String(o[0]), o[1]]), (v) => {
      state.export = { ...(state.export || {}), light_fps: parseInt(v, 10) };
      if (state.export.light_fps === 25) delete state.export.light_fps;
      save();
    }),
    selectRow("Show file (.skyc) written by", (state.export && state.export.skyc_writer) || "raghava",
      [["raghava", "Raghava (our own writer, checked after writing)"], ["skybrush", "Skybrush Studio's exporter"]], (v) => {
        state.export = { ...(state.export || {}), skyc_writer: v };
        if (v === "raghava") delete state.export.skyc_writer;
        save();
      }),
    el("div", { class: "note" }, state.engine === "raghava"
      ? "The Raghava engine writes the show file itself and reads it back. Slow looks (gradients, breathing, flowing colours) look the same at every 2nd frame; keep every frame for strobes, fast sparkle and video on the drones. The flight paths are not affected."
      : "An export steps Blender through the show once for every light sample; that is most of its time. Slow looks (gradients, breathing, flowing colours) look the same at every 2nd frame. Keep every frame for strobes, fast sparkle and video on the drones. The flight paths are not affected."));
}

/** Export result: who wrote the show file, and how it read back. */
function skycSummary(r) {
  const k = r.skyc, c = k.check;
  if (k.writer !== "raghava" || !c) {
    return el("div", { class: "note" }, "Show file written by Skybrush Studio's exporter." + (k.error ? " The Raghava writer was not used: " + k.error : ""));
  }
  const pct = (a, b) => (b ? Math.round(100 * a / b) : 0);
  return el("div", { class: "note raghava-note" },
    el("b", {}, "Show file written by Raghava. "),
    `${k.drones} drones, written and read back in ${k.seconds} s. Read back from the file, every drone is within ${(c.path_error * 100).toFixed(1)} cm of where it was sampled (allowed ${(c.path_allowed * 100).toFixed(1)} cm), and every colour within ${c.light_error.toFixed(1)} of 255 (allowed ${c.light_allowed.toFixed(0)}). `
    + `The file keeps ${pct(k.path_points, k.path_samples)}% of the path samples; the rest lie on the straight lines between them.`);
}
