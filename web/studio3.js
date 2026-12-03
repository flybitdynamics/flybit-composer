/* Flybit Composer - soundtrack on the timeline, client video and the site plan.
   Uses the helpers of app.js. */
"use strict";

/* The soundtrack lives in studio5.js (multi-track audio timeline). */

/* ---------------------------------------------------------------- client video */

let recording = null;      // { rec, last }

/** Things that follow the flight preview frame by frame: the track, the strip playhead, the recorder. */
function flightHooks(w, h) {
  audioFrame();
  if (!recording) return;
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = "rgba(255,255,255,0.75)"; ctx.font = "600 15px Segoe UI, sans-serif";
  ctx.fillText(state.name || "Drone show", 16, h - 34);
  ctx.fillStyle = "rgba(255,255,255,0.5)"; ctx.font = "12px Segoe UI, sans-serif";
  ctx.fillText(`${state.drone_count} drones · ${fmt(flight.t)} / ${fmt(flight.duration)}`, 16, h - 16);
  ctx.globalCompositeOperation = "lighter";
  if (flight.t < recording.last - 1 || flight.t >= flight.duration - 0.06) stopRecording();     // reached the end
  else recording.last = flight.t;
}

function stopRecording() {
  if (!recording) return;
  const { rec } = recording;
  recording = null;
  playing = false; $("btnPlay").textContent = "Play";
  stopAudio();
  if (recordDest) { try { audioMaster().disconnect(recordDest); } catch (e) { /* not connected */ } }
  recordDest = null;
  if (rec.state !== "inactive") rec.stop();
  $("btnRecord").textContent = "Record video";
}

function recordVideo() {
  if (recording) return stopRecording();
  if (!flight) return toast("Open the flight preview first.");
  if (!window.MediaRecorder || !stage.captureStream) return toast("This browser cannot record the stage.");
  const type = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm"].find((t) => MediaRecorder.isTypeSupported(t));
  if (!type) return toast("This browser cannot record video.");
  const stream = stage.captureStream(30);
  if (audioHasClips()) { recordDest = audio().createMediaStreamDestination(); audioMaster().connect(recordDest); stream.addTrack(recordDest.stream.getAudioTracks()[0]); }
  const chunks = [], rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8e6 });
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  rec.onstop = () => {
    const ext = type.startsWith("video/mp4") ? "mp4" : "webm";
    const a = el("a", { href: URL.createObjectURL(new Blob(chunks, { type: type.split(";")[0] })), download: (state.name || "show").replace(/[^\w-]+/g, "_") + "." + ext });
    a.click();
    toast(`Video saved as .${ext} in your downloads.`, true);
  };
  stopAudio();
  flight.t = 0; playing = true; $("btnPlay").textContent = "Pause";
  recording = { rec, last: 0 };
  rec.start(1000);
  $("btnRecord").textContent = "Stop recording";
  toast(`Recording ${fmt(flight.duration)} in real time. Keep this tab in front until it ends.`, true);
}

/* ---------------------------------------------------------------- site plan and flight time */

function sitePlan() {
  const o = { audience: 120, buffer: 50, battery: 15 };
  const plan = el("canvas", { class: "plan", width: 900, height: 560 }), stats = el("div", { class: "stats" }), note = el("div", { class: "note" });
  function compute() {
    const t = state.takeoff, pad = [(t.rows - 1) * t.grid_spacing, (t.columns - 1) * t.grid_spacing];     // depth (X), width (Y)
    let lo = [-pad[0] / 2, -pad[1] / 2, 0], hi = [pad[0] / 2, pad[1] / 2, 0];
    const add = (pts) => { for (const p of pts) for (let k = 0; k < 3; k++) { if (p[k] < lo[k]) lo[k] = p[k]; if (p[k] > hi[k]) hi[k] = p[k]; } };
    for (const sc of state.scenes) { const sh = shapesById[sc.shape_id]; if (sh) add(sh.points); }
    for (const st of [takeoffStyle(), landingStyle()]) { const forms = st && formStages(st.id); if (forms) forms.forEach((f) => add(f.points)); }
    const width = hi[1] - lo[1], depth = hi[0] - lo[0], top = hi[2], b = o.buffer;
    const elev = Math.atan2(top, o.audience + lo[0]) * 180 / Math.PI, wide = 2 * Math.atan2(width / 2, o.audience) * 180 / Math.PI;
    const measured = showLength(), holds = state.scenes.reduce((a, s) => a + s.hold + (s.extra_transition || 0), 0);
    const guess = measured || 60 + holds + state.scenes.length * 28 + 95 + (takeoffStyle() ? 45 : 0) + (landingStyle() ? 40 : 0);
    const used = guess / 60 / o.battery * 100;
    const stat = (k, v, bad) => el("div", { class: "stat" + (bad ? " bad" : "") }, el("div", { class: "k" }, k), el("div", { class: "v" }, v));
    stats.replaceChildren(
      stat("Launch pad", `${pad[1].toFixed(0)} × ${pad[0].toFixed(0)} m`), stat("Show in the sky", `${width.toFixed(0)} wide · ${depth.toFixed(0)} deep`), stat("Highest point", `${top.toFixed(0)} m`, top > (state.limits.max_altitude || 150)),
      stat("Clear area needed", `${(width + 2 * b).toFixed(0)} × ${(depth + 2 * b).toFixed(0)} m`), stat("Looking up by", `${elev.toFixed(0)}°`, elev > 55), stat("Fills the view", `${wide.toFixed(0)}° wide`),
      stat(measured ? "Flight time (exported)" : "Flight time (estimate)", fmt(guess)), stat("Of the battery", `${used.toFixed(0)} %`, used > 80), stat("Drones", String(state.drone_count)));
    const ideal = Math.max(top / Math.tan(40 * Math.PI / 180), width / 2 / Math.tan(22 * Math.PI / 180));
    note.textContent = `The audience stands on the −X side and looks toward the show, as in your earlier shows. For this show a comfortable viewing distance is around ${Math.round(ideal / 5) * 5} m: the top is then about 40° up and the picture fills about 45° of the view. ` +
      (measured ? "" : "Flight time is an estimate until the show has been exported. ") + (used > 80 ? "The show uses more than 80 % of the battery time you entered; leave a reserve for the return." : "");
    // top-down drawing: audience at the bottom, show depth going up
    const c = plan.getContext("2d"), W = plan.width, H = plan.height;
    c.fillStyle = "#07080c"; c.fillRect(0, 0, W, H);
    const spanY = Math.max(width + 2 * b, 40) * 1.15, spanX = (o.audience + hi[0] + b) * 1.12 + 20, k = Math.min(W / spanY, H / spanX);
    const px = (x, y) => [W / 2 - y * k, H - 24 - (x + o.audience) * k];
    const box = (x0, y0, x1, y1, stroke, fill, dash) => {
      const [a, bb] = [px(x0, y0), px(x1, y1)];
      c.setLineDash(dash || []); c.strokeStyle = stroke; c.lineWidth = 1.5;
      if (fill) { c.fillStyle = fill; c.fillRect(a[0], a[1], bb[0] - a[0], bb[1] - a[1]); }
      c.strokeRect(a[0], a[1], bb[0] - a[0], bb[1] - a[1]); c.setLineDash([]);
    };
    box(lo[0] - b, lo[1] - b, hi[0] + b, hi[1] + b, "#ff5d5d", "rgba(255,93,93,0.06)", [7, 5]);
    box(lo[0], lo[1], hi[0], hi[1], "#ffc247", "rgba(255,194,71,0.10)");
    box(-pad[0] / 2, -pad[1] / 2, pad[0] / 2, pad[1] / 2, "#3ddc97", "rgba(61,220,151,0.25)");
    const aud = px(-o.audience, 0);
    c.strokeStyle = "rgba(120,160,255,0.5)"; c.beginPath(); c.moveTo(...aud); c.lineTo(...px(lo[0], hi[1])); c.moveTo(...aud); c.lineTo(...px(lo[0], lo[1])); c.stroke();
    c.fillStyle = "#78a0ff"; c.fillRect(aud[0] - 70, aud[1] - 3, 140, 6);
    c.font = "13px Segoe UI, sans-serif";
    c.fillText("Audience", aud[0] - 28, aud[1] + 18);
    c.fillStyle = "#3ddc97"; c.fillText("Launch pad", px(0, 0)[0] + 8 + pad[1] * k / 2, px(0, 0)[1] + 4);
    c.fillStyle = "#ffc247"; c.fillText(`Show ${width.toFixed(0)} m wide`, px(hi[0], hi[1])[0] + 4, px(hi[0], 0)[1] - 6);
    c.fillStyle = "#ff5d5d"; c.fillText(`Keep clear: ${b} m around the show`, px(hi[0] + b, hi[1] + b)[0] + 4, px(hi[0] + b, 0)[1] + 16);
    const bar = Math.pow(10, Math.floor(Math.log10(60 / k))) * (60 / k / Math.pow(10, Math.floor(Math.log10(60 / k))) > 5 ? 5 : 2);
    c.fillStyle = "#e8eaf0"; c.fillRect(20, H - 16, bar * k, 3); c.fillText(`${bar} m`, 20, H - 22);
    c.fillStyle = "#8b93a7"; c.fillText(`${o.audience} m to the pad`, aud[0] + 80, aud[1] - 8);
  }
  const row = (label, key, min, max, step, unit) => numberRow(label, o[key], min, max, step, (v) => { o[key] = v; compute(); }, unit);
  showModal(el("h1", {}, "Site plan and flight time"),
    el("div", { class: "creator-canvases", style: "grid-template-columns:1.25fr 1fr" },
      el("div", {}, plan),
      el("div", { style: "display:flex;flex-direction:column;gap:10px" },
        row("Audience distance", "audience", 30, 500, 5, "m"), row("Safety margin", "buffer", 10, 200, 5, "m"), row("Battery flight time", "battery", 5, 30, 1, "min"),
        stats, note)),
    el("div", { class: "actions" },
      el("button", { class: "btn", onclick: () => { const a = el("a", { href: plan.toDataURL("image/png"), download: (state.name || "show").replace(/[^\w-]+/g, "_") + "_site_plan.png" }); a.click(); } }, "Save plan as image"),
      el("button", { class: "btn primary", onclick: hideModal }, "Close")));
  $("modalCard").classList.add("wide");
  compute();
}
