/* Flybit Composer - the audio timeline: several tracks of sound clips under the
   show, played in step with the stage. Uses the helpers of app.js. */
"use strict";

const MUSIC_RATE = 30;      // loudness values per second handed to music looks
const SOUNDS = {};          // decoded audio files by file name: { buffer, duration, peaks, beats, bpm }
const ROW = { ruler: 20, show: 26, track: 46 };
const AT = { zoom: 1, scroll: 0, playhead: 0, running: false, sel: null, drag: null, magnet: true, last: 0, hot: false };
let audioCtx = null, master = null, voices = [], audioAnchor = null, recordDest = null;

const audio = () => (audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)());
function audioMaster() { if (!master) { master = audio().createGain(); master.connect(audio().destination); } return master; }
const tracks = () => ((state.audio = state.audio || { tracks: [] }).tracks);
const allClips = () => tracks().flatMap((tr) => tr.clips);
const audioHasClips = () => allClips().length > 0;
const clipLen = (c) => Math.max(0.05, (c.out || (SOUNDS[c.file] || {}).duration || 1) - (c.in || 0));
const clipEnd = (c) => c.start + clipLen(c);
const selClip = () => allClips().find((c) => c.id === AT.sel) || null;

/* ---------------------------------------------------------------- sound files */

/** Waveform for drawing, tempo and beat times of a decoded sound. */
function analyseTrack(buffer) {
  const sr = buffer.sampleRate, n = buffer.length, ch = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) ch.push(buffer.getChannelData(c));
  const hop = Math.floor(sr / 100), frames = Math.floor(n / hop), env = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = f * hop; i < (f + 1) * hop; i += 4) { let v = 0; for (const d of ch) v += d[i]; sum += v * v; }
    env[f] = Math.sqrt(sum / (hop / 4));
  }
  const size = Math.min(6000, Math.max(400, Math.round(buffer.duration * 20))), peaks = new Float32Array(size);
  for (let f = 0; f < frames; f++) { const b = Math.min(size - 1, Math.floor(f / frames * size)); if (env[f] > peaks[b]) peaks[b] = env[f]; }
  let top = 1e-6;
  for (const v of peaks) if (v > top) top = v;
  for (let i = 0; i < size; i++) peaks[i] /= top;
  const onset = new Float32Array(frames);                  // where the level jumps above its recent average
  for (let f = 12; f < frames; f++) { let avg = 0; for (let k = 1; k <= 12; k++) avg += env[f - k]; onset[f] = Math.max(0, env[f] - avg / 12); }
  let bestLag = 50, best = -1;
  for (let lag = 33; lag <= 100; lag++) {                  // 60..180 beats per minute
    let sum = 0;
    for (let f = lag; f < frames; f++) sum += onset[f] * onset[f - lag];
    sum *= 1 - Math.abs(Math.log2((6000 / lag) / 120)) * 0.25;
    if (sum > best) { best = sum; bestLag = lag; }
  }
  let phase = 0; best = -1;
  for (let p = 0; p < bestLag; p++) { let sum = 0; for (let f = p; f < frames; f += bestLag) sum += onset[f]; if (sum > best) { best = sum; phase = p; } }
  const beats = [];
  for (let f = phase; f < frames; f += bestLag) beats.push(f / 100);
  // what music looks listen to: loudness and bass, 30 times a second, each 0..1
  const hop30 = sr / MUSIC_RATE, n30 = Math.max(1, Math.floor(n / hop30)), level = new Float32Array(n30), bass = new Float32Array(n30);
  const alpha = 1 - Math.exp(-2 * Math.PI * 160 / (sr / 4));        // keeps what lies below about 160 Hz
  let low = 0;
  for (let f = 0; f < n30; f++) {
    let sum = 0, sumLow = 0, count = 0;
    for (let i = Math.floor(f * hop30), end = Math.floor((f + 1) * hop30); i < end; i += 4) {
      let v = 0;
      for (const d of ch) v += d[i];
      v /= ch.length; low += alpha * (v - low);
      sum += v * v; sumLow += low * low; count++;
    }
    level[f] = Math.sqrt(sum / Math.max(1, count)); bass[f] = Math.sqrt(sumLow / Math.max(1, count));
  }
  for (const arr of [level, bass]) {            // full scale = the loud passages, not one stray peak
    const sorted = Array.from(arr).sort((a, b) => a - b), ref = sorted[Math.floor(sorted.length * 0.97)] || 1e-6;
    for (let i = 0; i < arr.length; i++) arr[i] = Math.min(1, arr[i] / Math.max(ref, 1e-6));
  }
  return { peaks, beats, bpm: Math.round(6000 / bestLag), level, bass };
}

async function decodeSound(file, bytes) {
  const buffer = await audio().decodeAudioData(bytes);
  SOUNDS[file] = { buffer, duration: buffer.duration, ...analyseTrack(buffer) };
  return SOUNDS[file];
}

/** Uploads sound files to the composer's music folder and lays each one on a track at the playhead. */
async function addAudioFiles(files) {
  for (const file of files) {
    try {
      const bytes = await file.arrayBuffer();
      const res = await fetch("/api/music?name=" + encodeURIComponent(file.name), { method: "POST", body: bytes });
      const saved = await res.json();
      if (!res.ok || saved.error) throw new Error(saved.error || "The file could not be saved.");
      const sound = await decodeSound(saved.file, bytes.slice(0));
      const clip = { id: uid(), file: saved.file, name: file.name.replace(/\.[^.]+$/, ""), start: Math.round(AT.playhead * 100) / 100, in: 0, out: sound.duration, gain: 1, fadeIn: 0, fadeOut: 0 };
      // the first track with room, or a new one
      let tr = tracks().find((x) => x.clips.every((c) => clipEnd(c) <= clip.start + 0.01 || c.start >= clip.start + sound.duration - 0.01));
      if (!tr) { tr = { id: uid(), name: "Audio " + (tracks().length + 1), mute: false, solo: false, vol: 1, clips: [] }; tracks().push(tr); }
      tr.clips.push(clip);
      AT.sel = clip.id;
    } catch (e) { toast(`${file.name}: ${e.message}`); }
  }
  $("musicFile").value = "";
  save(); stopAudio(); renderAudio();
}

/** Loads the sounds of an opened show (and turns a show saved with one music track into the new form). */
async function restoreMusic() {
  stopAudio(); AT.playhead = 0; AT.sel = null; AT.running = false;
  if (state.music && state.music.file && !(state.audio && state.audio.tracks.length)) {
    state.audio = { tracks: [{ id: uid(), name: "Audio 1", mute: false, solo: false, vol: 1,
      clips: [{ id: uid(), file: state.music.file, name: state.music.name || state.music.file, start: state.music.offset || 0, in: 0, out: 0, gain: 1, fadeIn: 0, fadeOut: 0 }] }] };
  }
  state.music = null;
  renderAudio();
  for (const c of allClips()) {
    if (SOUNDS[c.file]) continue;
    try {
      const res = await fetch("/api/music/" + encodeURIComponent(c.file));
      if (res.ok) { const s = await decodeSound(c.file, await res.arrayBuffer()); if (!c.out) c.out = s.duration; }
    } catch (e) { /* a missing file just stays silent */ }
  }
  renderAudio();
}

/* ---------------------------------------------------------------- the show on a clock */

const scheduleKey = () => JSON.stringify([state.drone_count, state.takeoff_style.id, state.landing_style.id, state.takeoff.mode, state.scenes.map((s) => [s.shape_id, s.hold, s.extra_transition || 0, s.travel || 0])]);

/** Storyboard entries (as Blender reports them) as the parts the timeline draws. */
function partsOfTimeline(timeline) {
  const parts = [];
  let prev = 0, k = 0;
  for (const e of timeline) {
    const numbered = /^\d+ /.test(e.name), sc = numbered ? state.scenes[k++] : null;
    if (e.start > prev + 0.01) parts.push({ name: "→", start: prev, end: e.start, kind: "fly" });
    if (e.end > e.start + 0.01) parts.push({ name: e.name.replace(/^\d+ /, "").replace(/^(Takeoff|Landing) - /, ""), start: e.start, end: e.end, kind: numbered ? "scene" : "form", uid: sc && sc.uid });
    prev = Math.max(prev, e.end);
  }
  return parts;
}

/** Parts of the show in seconds. Real times come from the last export if the show has not changed since,
    else from Skybrush's background plan; until one of them is there, flights are rough guesses. */
function showSchedule() {
  const exact = lastJob && lastJob.report && lastJob.report.timeline && lastJob.scheduleKey === scheduleKey();
  const parts = [];
  if (exact) return { exact: true, source: "export", parts: partsOfTimeline(lastJob.report.timeline), end: lastJob.report.check.duration };
  const plan = plannedTimeline();
  if (plan) return { exact: plan.exact, source: "plan", parts: partsOfTimeline(plan.timeline), end: plan.end };
  // before an export: holds are known, flights are rough guesses
  let t = state.takeoff.grid_spacing >= safeSpacing() ? 8 : takeoffStyle() ? 29 : 20;
  const hold = (name, len, kind, id) => { parts.push({ name, start: t, end: t + len, kind, uid: id }); t += len; };
  const fly = (len) => { parts.push({ name: "→", start: t, end: t + len, kind: "fly" }); t += len; };
  parts.push({ name: "Lift-off", start: 0, end: t, kind: "fly" });
  let first = true;
  const st = takeoffStyle();
  if (st) st.stages.forEach((n, i) => { fly(first ? 70 : 12); first = false; hold(n, i === st.stages.length - 1 ? state.takeoff_style.hold : 1, "form"); });
  for (const sc of state.scenes) { fly((first ? 75 : sc.travel || 18) + (sc.extra_transition || 0)); first = false; hold(sc.name, sc.hold, "scene", sc.uid); }
  const ls = landingStyle();
  if (ls) ls.stages.slice().reverse().forEach((n, i) => { fly(18); hold(n, i === 0 ? state.landing_style.hold : 1, "form"); });
  fly(80); parts[parts.length - 1].name = "Return"; fly(34); parts[parts.length - 1].name = "Land";
  return { exact: false, parts, end: t };
}

const showLength = () => showSchedule().end;
const timelineLength = () => Math.max(showSchedule().end, ...allClips().map(clipEnd), 30) + 5;

/* ---------------------------------------------------------------- lights that react to the music */

const usesMusic = (looks) => (looks || []).some((l) => l && l.enabled !== false && (effectsById[l.effect] || {}).group === "Music");

/** Every look of the show (for deciding whether the export needs the music data). */
function allLooks() {
  return [...state.takeoff_layers, ...state.takeoff_form_layers, ...state.landing_layers, ...state.landing_form_layers,
    ...state.scenes.flatMap((sc) => [...sc.layers, sc.transition, ...(sc.groups || []).flatMap((g) => g.layers)])];
}

/** The audible mix between two show times as music looks hear it: loudness, bass and beats. */
function musicTables(t0, t1) {
  t0 = Math.max(0, t0);
  const n = Math.max(1, Math.ceil((t1 - t0) * MUSIC_RATE)), level = new Array(n).fill(0), bass = new Array(n).fill(0), beats = [];
  const solo = tracks().some((tr) => tr.solo);
  for (const tr of tracks()) {
    if (tr.mute || (solo && !tr.solo)) continue;
    for (const c of tr.clips) {
      const sound = SOUNDS[c.file], end = clipEnd(c), len = clipLen(c), vol = (c.gain ?? 1) * (tr.vol ?? 1);
      if (!sound || end <= t0 || c.start >= t1) continue;
      for (let i = Math.max(0, Math.floor((c.start - t0) * MUSIC_RATE)); i < n; i++) {
        const t = t0 + i / MUSIC_RATE, into = t - c.start;
        if (into >= len) break;
        if (into < 0) continue;
        const fade = Math.min(1, c.fadeIn > 0 ? into / c.fadeIn : 1, c.fadeOut > 0 ? (len - into) / c.fadeOut : 1);
        const k = Math.min(sound.level.length - 1, Math.floor(((c.in || 0) + into) * MUSIC_RATE));
        level[i] = Math.max(level[i], sound.level[k] * vol * fade); bass[i] = Math.max(bass[i], sound.bass[k] * vol * fade);
      }
      for (const b of sound.beats) { const t = c.start + b - (c.in || 0); if (t >= c.start && t < end && t >= t0 - 4 && t <= t1) beats.push(Math.round(t * 1000) / 1000); }
    }
  }
  beats.sort((a, b) => a - b);
  const tidy = beats.filter((b, i) => i === 0 || b - beats[i - 1] > 0.12);       // two tracks at once: one beat, not two
  const byte = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));
  return { rate: MUSIC_RATE, start: t0, level: level.map(byte), bass: bass.map(byte), beats: tidy };
}

/** Second of the show at which the thing on the stage starts (a shape, a transition, takeoff, landing). */
function previewStart(key) {
  const parts = showSchedule().parts, i = parts.findIndex((p) => p.uid && (p.uid === key || "t:" + p.uid === key));
  if (key === "takeoff") return 0;
  if (key === "landing") { const r = parts.find((p) => p.name === "Return"); return r ? r.start : (parts.length ? parts[parts.length - 1].start : 0); }
  if (i < 0) return 0;
  return typeof key === "string" && key.startsWith("t:") ? (parts[i - 1] || parts[i]).start : parts[i].start;
}

/** While the timeline plays, the looks on the stage run at the playhead, in step with the sound. */
function stageSyncTime() {
  if (!AT.running || flight || !preview || preview.start === undefined) return null;
  const t = AT.playhead - preview.start;
  return t >= 0 && t < preview.seconds ? t : null;
}

/* ---------------------------------------------------------------- playing */

function stopAudio() {
  for (const v of voices) { try { v.stop(); } catch (e) { /* already stopped */ } }
  voices = []; audioAnchor = null;
}

/** Starts every audible clip so that show time T is heard right now. */
function playAudioFrom(T) {
  stopAudio();
  const ctx2 = audio(), now = ctx2.currentTime + 0.03, solo = tracks().some((tr) => tr.solo);
  if (ctx2.state === "suspended") ctx2.resume();
  for (const tr of tracks()) {
    if (tr.mute || (solo && !tr.solo)) continue;
    for (const c of tr.clips) {
      const sound = SOUNDS[c.file], end = clipEnd(c);
      if (!sound || end <= T) continue;
      const into = Math.max(0, T - c.start), when = now + Math.max(0, c.start - T), len = clipLen(c) - into;
      const src = ctx2.createBufferSource(), gain = ctx2.createGain(), level = (c.gain ?? 1) * (tr.vol ?? 1);
      src.buffer = sound.buffer;
      // fades: the volume rises over fadeIn and falls over fadeOut
      const startLevel = c.fadeIn > 0 ? level * Math.min(1, into / c.fadeIn) : level;
      gain.gain.setValueAtTime(startLevel, when);
      if (c.fadeIn > into) gain.gain.linearRampToValueAtTime(level, when + (c.fadeIn - into));
      if (c.fadeOut > 0) { const fo = when + Math.max(0, len - c.fadeOut); gain.gain.setValueAtTime(level, Math.max(fo, when + Math.max(0, c.fadeIn - into))); gain.gain.linearRampToValueAtTime(0, when + len); }
      src.connect(gain); gain.connect(audioMaster());
      src.start(when, (c.in || 0) + into, len);
      voices.push(src);
    }
  }
  audioAnchor = now - T;        // show time = context time - anchor
}

const heardTime = () => (audioAnchor === null ? null : audio().currentTime - audioAnchor);

/** Play / pause for the whole composer: the flown show when there is an export, the timeline alone before. */
async function transportToggle() {
  if (flight) { playing = !playing; $("btnPlay").textContent = playing ? "Pause" : "Play"; if (!playing) stopAudio(); return renderAudioBar(); }
  if (AT.running) { AT.running = false; stopAudio(); return renderAudioBar(); }
  const sched = showSchedule();
  if (sched.source === "export" && lastJob) {          // the exported flight is of this very show: watch it with the sound
    const at = AT.playhead;
    await enterFlight();
    if (flight) { flight.t = Math.min(at, flight.duration - 0.05); playing = true; $("btnPlay").textContent = "Pause"; return renderAudioBar(); }
  }
  if (AT.playhead >= timelineLength() - 5.5) AT.playhead = 0;
  AT.running = true; AT.last = performance.now();
  playAudioFrom(AT.playhead);
  renderAudioBar();
  requestAnimationFrame(timelineTick);
}

function seekTo(t) {
  t = Math.max(0, t);
  if (flight) flight.t = Math.min(t, flight.duration - 0.02);
  AT.playhead = t;
  if ((flight && playing) || AT.running) playAudioFrom(t); else stopAudio();
  followStage();
}

/** Without a flight preview the stage follows the playhead: it shows the shape that is holding there. */
function followStage() {
  if (flight) return;
  const part = showSchedule().parts.find((p) => p.uid && AT.playhead >= p.start && AT.playhead < p.end);
  if (part && part.uid !== selected) select(part.uid);
}

/** Runs the clock while the timeline plays on its own (no flight preview on the stage). */
function timelineTick(now) {
  if (!AT.running || flight) return;
  AT.playhead += Math.min(0.1, (now - AT.last) / 1000);
  AT.last = now;
  const heard = heardTime();
  if (heard !== null && Math.abs(heard - AT.playhead) > 0.2) AT.playhead = heard;     // the sound is the master clock
  if (AT.playhead >= timelineLength() - 5) { AT.running = false; stopAudio(); renderAudioBar(); }
  followStage(); drawAudio(); updateTime();
  requestAnimationFrame(timelineTick);
}

/** Called for every drawn frame of the flight preview: keeps playhead and sound in step with it. */
function audioFrame() {
  if (!flight) return;
  AT.running = false;
  AT.playhead = flight.t;
  if (playing && audioHasClips()) {
    const heard = heardTime();
    if (heard === null || Math.abs(heard - flight.t) > 0.25) playAudioFrom(flight.t);
  } else if (voices.length) stopAudio();
  if (((performance.now() / 50) | 0) !== audioFrame.tick) { audioFrame.tick = (performance.now() / 50) | 0; drawAudio(); updateTime(); }
}

/* ---------------------------------------------------------------- drawing */

const fmtTime = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
function updateTime() { const n = $("audioTime"); if (n) n.textContent = `${fmtTime(AT.playhead)} / ${fmtTime(showLength())}`; }

function geometryOfTimeline() {
  const canvas = $("audioCanvas"), w = canvas.clientWidth || 800, total = timelineLength();
  const pps = (w / total) * AT.zoom;
  AT.scroll = Math.max(0, Math.min(AT.scroll, total - w / pps));
  return { w, total, pps, x: (t) => (t - AT.scroll) * pps, t: (x) => x / pps + AT.scroll };
}

function drawAudio() {
  const canvas = $("audioCanvas");
  if (!canvas) return;
  const G = geometryOfTimeline(), list = tracks(), h = ROW.ruler + ROW.show + Math.max(1, list.length) * ROW.track, d = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(G.w * d) || canvas.height !== Math.round(h * d)) { canvas.width = Math.round(G.w * d); canvas.height = Math.round(h * d); canvas.style.height = h + "px"; }
  const c = canvas.getContext("2d");
  c.setTransform(d, 0, 0, d, 0, 0);
  c.clearRect(0, 0, G.w, h);
  c.font = "10px Segoe UI, sans-serif"; c.textBaseline = "middle";
  // ruler
  const step = [1, 2, 5, 10, 15, 30, 60, 120].find((s) => s * G.pps >= 55) || 300;
  for (let s = Math.floor(AT.scroll / step) * step; s <= G.t(G.w); s += step) {
    c.fillStyle = "#252a38"; c.fillRect(G.x(s), 0, 1, h);
    c.fillStyle = "#8b93a7"; c.fillText(step >= 60 ? `${s / 60} min` : fmt(s), G.x(s) + 4, ROW.ruler / 2);
  }
  // the show
  const sched = showSchedule(), y0 = ROW.ruler;
  for (const p of sched.parts) {
    const x0 = G.x(p.start), x1 = G.x(p.end);
    if (x1 < 0 || x0 > G.w) continue;
    c.fillStyle = p.kind === "scene" ? (p.uid === selected ? "rgba(255,138,31,0.85)" : "rgba(255,138,31,0.45)") : p.kind === "form" ? "rgba(160,64,255,0.45)" : "rgba(120,130,160,0.14)";
    c.fillRect(x0, y0 + 3, Math.max(1, x1 - x0 - 1), ROW.show - 6);
    if (x1 - x0 > 26) { c.save(); c.beginPath(); c.rect(x0, y0, x1 - x0 - 2, ROW.show); c.clip(); c.fillStyle = p.kind === "fly" ? "#8b93a7" : "#fff"; c.fillText(p.name, Math.max(x0, 0) + 5, y0 + ROW.show / 2); c.restore(); }
  }
  if (!sched.exact || PLANNER.pending) { c.fillStyle = PLANNER.pending ? "#ffc247" : "#8b93a7"; c.fillText(planStatus(), Math.max(6, G.x(sched.end) + 8), y0 + ROW.show / 2); }
  else if (sched.source === "plan") { c.fillStyle = "#3ddc97"; c.fillText("real times, planned by Skybrush", Math.max(6, G.x(sched.end) + 8), y0 + ROW.show / 2); }
  // tracks and clips
  list.forEach((tr, ti) => {
    const y = ROW.ruler + ROW.show + ti * ROW.track, dim = tr.mute || (list.some((x) => x.solo) && !tr.solo);
    c.fillStyle = ti % 2 ? "rgba(255,255,255,0.015)" : "rgba(255,255,255,0.035)"; c.fillRect(0, y, G.w, ROW.track);
    for (const clip of tr.clips) {
      const x0 = G.x(clip.start), x1 = G.x(clipEnd(clip)), sound = SOUNDS[clip.file], picked = clip.id === AT.sel;
      if (x1 < 0 || x0 > G.w) continue;
      c.globalAlpha = dim ? 0.35 : 1;
      c.fillStyle = picked ? "#1f4f86" : "#17365c"; c.fillRect(x0, y + 3, x1 - x0, ROW.track - 6);
      if (sound) {                                    // the waveform of the part that plays
        c.fillStyle = picked ? "#8fc4ff" : "#5d9be0";
        const mid = y + ROW.track / 2 + 5, amp = (ROW.track - 22) / 2, from = Math.max(0, Math.floor(x0)), to = Math.min(G.w, Math.ceil(x1));
        for (let x = from; x < to; x++) {
          const st = (clip.in || 0) + (G.t(x) - clip.start), i = Math.floor(st / sound.duration * sound.peaks.length);
          const a = (sound.peaks[i] || 0) * amp * Math.min(1.4, clip.gain ?? 1);
          c.fillRect(x, mid - a, 1, Math.max(1, a * 2));
        }
        if (picked && G.pps * (sound.beats[1] - sound.beats[0] || 1) > 3) {        // its beats
          sound.beats.forEach((b, i) => { const t = clip.start + b - (clip.in || 0); if (t < clip.start || t > clipEnd(clip)) return; c.fillStyle = i % 4 ? "rgba(255,255,255,0.25)" : "rgba(255,194,71,0.9)"; c.fillRect(G.x(t), y + ROW.track - 9, 1, 6); });
        }
      }
      c.fillStyle = "rgba(0,0,0,0.45)";                // fades as darkened corners
      if (clip.fadeIn > 0) { c.beginPath(); c.moveTo(x0, y + 3); c.lineTo(G.x(clip.start + clip.fadeIn), y + 3); c.lineTo(x0, y + ROW.track - 3); c.fill(); }
      if (clip.fadeOut > 0) { c.beginPath(); c.moveTo(x1, y + 3); c.lineTo(G.x(clipEnd(clip) - clip.fadeOut), y + 3); c.lineTo(x1, y + ROW.track - 3); c.fill(); }
      c.save(); c.beginPath(); c.rect(x0, y, x1 - x0, ROW.track); c.clip();
      c.fillStyle = "#e8eaf0"; c.fillText(clip.name + (sound ? "" : " (loading…)"), Math.max(x0, 0) + 5, y + 11); c.restore();
      if (picked) { c.strokeStyle = "#ffc247"; c.lineWidth = 1.5; c.strokeRect(x0 + 0.75, y + 3.75, x1 - x0 - 1.5, ROW.track - 7.5); }
      c.globalAlpha = 1;
    }
  });
  if (!list.length) { c.fillStyle = "#5d6578"; c.fillText("No audio yet: press “Add audio” or drop MP3 / WAV files here. Each file becomes a clip you can move, trim and fade.", 10, ROW.ruler + ROW.show + ROW.track / 2); }
  const px = G.x(AT.playhead);
  c.fillStyle = "#ff8a1f"; c.fillRect(px - 0.75, 0, 1.5, h);
  c.beginPath(); c.moveTo(px - 5, 0); c.lineTo(px + 5, 0); c.lineTo(px, 7); c.closePath(); c.fill();
}

function renderAudioHeads() {
  const box = $("audioHeads"), head = (height, ...kids) => el("div", { class: "audio-head", style: `height:${height}px` }, ...kids);
  const rows = [head(ROW.ruler), head(ROW.show, el("span", { class: "name" }, "Show"))];
  tracks().forEach((tr, ti) => {
    const toggle = (label, key, title) => el("button", { class: tr[key] ? "on" : "", title, onclick: () => { tr[key] = !tr[key]; save(); stopAudio(); renderAudio(); } }, label);
    const vol = el("input", { type: "range", min: 0, max: 1.5, step: 0.05, value: tr.vol ?? 1, title: "Track volume", oninput: () => { tr.vol = parseFloat(vol.value); save(); if (voices.length) playAudioFrom(AT.playhead); } });
    rows.push(head(ROW.track, el("span", { class: "name", title: tr.name }, tr.name), toggle("M", "mute", "Mute this track"), toggle("S", "solo", "Hear only this track"), vol,
      el("button", { title: "Remove this track and its clips", onclick: () => { tracks().splice(ti, 1); save(); stopAudio(); renderAudio(); } }, "×")));
  });
  if (!tracks().length) rows.push(head(ROW.track, el("span", { class: "name muted" }, "Audio")));
  box.replaceChildren(...rows);
}

function renderAudioBar() {
  const bar = $("audioBar"), clip = selClip(), sound = clip && SOUNDS[clip.file], isPlaying = flight ? playing : AT.running;
  const num = (value, step, title, set, min = 0) => { const n = el("input", { type: "number", value: Math.round(value * 100) / 100, step, min, title, onchange: () => { set(parseFloat(n.value) || 0); save(); stopAudio(); renderAudio(); } }); return n; };
  const btn = (label, title, on, primary) => el("button", { class: "btn tiny" + (primary ? " primary" : ""), title, onclick: on }, label);
  const zoom = el("input", { type: "range", min: 1, max: 40, step: 0.5, value: AT.zoom, title: "Zoom the timeline (or Ctrl + mouse wheel)", oninput: () => { AT.zoom = parseFloat(zoom.value); drawAudio(); } });
  const nodes = [
    btn("⏮", "Back to the start", () => seekTo(0)), btn(isPlaying ? "Pause" : "Play", "Play or pause the show with its sound (Space)", transportToggle, true),
    el("span", { id: "audioTime", class: "time" }, ""),
    btn("Add audio", "Add MP3, WAV, OGG, M4A, FLAC or AAC files: each becomes a clip on a track", () => $("musicFile").click()),
    btn("+ Track", "Add an empty track", () => { tracks().push({ id: uid(), name: "Audio " + (tracks().length + 1), mute: false, solo: false, vol: 1, clips: [] }); save(); renderAudio(); }),
    el("label", { class: "check", title: "Clips snap to the playhead, to other clips and to the parts of the show while you drag them" }, (() => { const cb = el("input", { type: "checkbox", checked: AT.magnet, onchange: () => { AT.magnet = cb.checked; } }); return cb; })(), "Snap"),
    el("span", {}, "Zoom"), zoom,
    audioHasClips() ? btn("End with the show", "Trim every clip that runs past the end of the show and fade it out over 3 seconds", endWithShow) : null,
  ];
  if (clip) {
    const gain = el("input", { type: "range", min: 0, max: 1.5, step: 0.05, value: clip.gain ?? 1, title: "Clip volume", oninput: () => { clip.gain = parseFloat(gain.value); save(); drawAudio(); if (voices.length) playAudioFrom(AT.playhead); } });
    nodes.push(el("span", { class: "clip-tools" },
      el("b", { style: "color:var(--text)" }, clip.name), sound ? el("span", {}, `about ${sound.bpm} BPM`) : null,
      el("span", {}, "starts"), num(clip.start, 0.1, "Second of the show at which the clip starts", (v) => { clip.start = Math.max(0, v); }), el("span", {}, "s · vol"), gain,
      el("span", {}, "fade in"), num(clip.fadeIn || 0, 0.5, "Seconds to fade in", (v) => { clip.fadeIn = Math.min(Math.max(0, v), clipLen(clip)); }),
      el("span", {}, "out"), num(clip.fadeOut || 0, 0.5, "Seconds to fade out", (v) => { clip.fadeOut = Math.min(Math.max(0, v), clipLen(clip)); }),
      btn("Split", "Cut the clip in two at the playhead (S)", splitClip), btn("Duplicate", "A copy right after this clip", duplicateClip),
      btn("Snap shapes to beats", "Delay each shape a little so it arrives exactly on a beat of this clip. Needs an export of the show as it is now.", () => snapToBeats(1)),
      btn("…to bars", "The same, on every fourth beat", () => snapToBeats(4)),
      el("button", { class: "btn tiny danger", title: "Remove this clip (Delete)", onclick: deleteClip }, "Delete")));
  }
  bar.replaceChildren(...nodes.filter(Boolean));
  updateTime();
}

function renderAudio() { if (!$("audioBar")) return; renderAudioBar(); renderAudioHeads(); drawAudio(); }

/* ---------------------------------------------------------------- editing clips */

function trackOfClip(clip) { return tracks().find((tr) => tr.clips.includes(clip)); }

function splitClip() {
  const clip = selClip(), t = AT.playhead;
  if (!clip || t <= clip.start + 0.05 || t >= clipEnd(clip) - 0.05) return toast("Put the playhead inside the selected clip to split it.");
  const cut = (clip.in || 0) + (t - clip.start), right = { ...clip, id: uid(), start: t, in: cut, fadeIn: 0 };
  clip.out = cut; clip.fadeOut = 0;
  trackOfClip(clip).clips.push(right);
  AT.sel = right.id; save(); stopAudio(); renderAudio();
}

function duplicateClip() {
  const clip = selClip();
  if (!clip) return;
  const copy = { ...clip, id: uid(), start: clipEnd(clip) };
  trackOfClip(clip).clips.push(copy);
  AT.sel = copy.id; save(); renderAudio();
}

function deleteClip() {
  const clip = selClip();
  if (!clip) return;
  const tr = trackOfClip(clip);
  tr.clips.splice(tr.clips.indexOf(clip), 1);
  AT.sel = null; save(); stopAudio(); renderAudio();
}

/** Nothing plays on after the last drone has landed: trim and fade whatever runs past the end. */
function endWithShow() {
  const end = showSchedule().end;
  let changed = 0;
  for (const tr of tracks()) {
    tr.clips = tr.clips.filter((c) => c.start < end - 0.5);
    for (const c of tr.clips) if (clipEnd(c) > end) { c.out = (c.in || 0) + (end - c.start); c.fadeOut = Math.min(3, clipLen(c)); changed++; }
  }
  save(); stopAudio(); renderAudio();
  toast(changed ? `${changed} clip${changed > 1 ? "s" : ""} now end with the show at ${fmt(end)}, fading out over 3 seconds.` : "No clip runs past the end of the show.", true);
}

/** Delays shapes so that each one arrives on a beat (or bar) of the selected clip. Needs the timing of an export. */
function snapToBeats(every) {
  const clip = selClip() || allClips()[0], sound = clip && SOUNDS[clip.file], sched = showSchedule();
  if (!sound) return toast("Select an audio clip first.");
  if (!sched.exact) return toast("One moment: the beats are matched to the real flight times, and Skybrush is still planning them.");
  const beats = sound.beats.filter((_, i) => i % every === 0).map((b) => clip.start + b - (clip.in || 0));
  let shift = 0, moved = 0;
  for (const sc of state.scenes) {
    const part = sched.parts.find((p) => p.uid === sc.uid);
    if (!part) continue;
    const arrive = part.start + shift, beat = beats.find((b) => b >= arrive - 0.04);
    if (beat === undefined) continue;
    const delta = Math.round((beat - arrive) * 100) / 100;
    if (delta > 0.02) { sc.extra_transition = Math.round(((sc.extra_transition || 0) + delta) * 100) / 100; shift += delta; moved++; }
  }
  refresh(); renderAudio();
  toast(moved ? `${moved} shape${moved > 1 ? "s" : ""} now arrive on a ${every > 1 ? "bar" : "beat"} (show ${shift.toFixed(1)} s longer). Export again to hear it.` : "Every shape already arrives on a beat.", true);
}

/** What is under the pointer: a clip (and which part of it), a track row, or the ruler. */
function hitAudio(e) {
  const canvas = $("audioCanvas"), r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, G = geometryOfTimeline();
  const ti = Math.floor((y - ROW.ruler - ROW.show) / ROW.track), tr = y >= ROW.ruler + ROW.show ? tracks()[ti] : null;
  let clip = null, edge = null;
  if (tr) for (const c of tr.clips) {
    const x0 = G.x(c.start), x1 = G.x(clipEnd(c));
    if (x >= x0 - 3 && x <= x1 + 3) { clip = c; edge = x - x0 < 7 ? "in" : x1 - x < 7 ? "out" : null; }
  }
  return { x, y, t: G.t(x), ti, tr, clip, edge, G };
}

function snapTime(t, G, skip) {
  if (!AT.magnet) return t;
  const marks = [0, AT.playhead, ...showSchedule().parts.flatMap((p) => [p.start, p.end])];
  for (const c of allClips()) if (c !== skip) marks.push(c.start, clipEnd(c));
  let best = t, near = 8 / G.pps;
  for (const m of marks) if (Math.abs(m - t) < near) { near = Math.abs(m - t); best = m; }
  return best;
}

function audioInit() {
  const canvas = $("audioCanvas");
  $("musicFile").onchange = () => addAudioFiles([...$("musicFile").files]);
  canvas.onpointerdown = (e) => {
    canvas.focus(); canvas.setPointerCapture(e.pointerId);
    const hit = hitAudio(e);
    if (!hit.clip) { AT.sel = null; AT.drag = { kind: "seek" }; seekTo(hit.t); return renderAudio(); }
    AT.sel = hit.clip.id;
    AT.drag = { kind: hit.edge || "move", clip: hit.clip, t0: hit.t, was: { ...hit.clip }, moved: false };
    renderAudio();
  };
  canvas.onpointermove = (e) => {
    const hit = hitAudio(e), d = AT.drag;
    canvas.style.cursor = hit.edge ? "ew-resize" : hit.clip ? "grab" : "default";
    if (!d) return;
    if (d.kind === "seek") { seekTo(hit.t); drawAudio(); return updateTime(); }
    const c = d.clip, sound = SOUNDS[c.file], dt = hit.t - d.t0, full = sound ? sound.duration : (d.was.out || 1e9);
    d.moved = d.moved || Math.abs(dt) * hit.G.pps > 3;
    if (!d.moved) return;
    if (d.kind === "move") {
      const len = clipLen(d.was);
      let start = snapTime(Math.max(0, d.was.start + dt), hit.G, c);
      const endSnap = snapTime(start + len, hit.G, c);
      if (endSnap !== start + len && start === Math.max(0, d.was.start + dt)) start = endSnap - len;     // the end can catch a mark too
      c.start = Math.max(0, Math.round(start * 100) / 100);
      const to = hit.tr, from = trackOfClip(c);                                       // dragged to another track
      if (to && to !== from) { from.clips.splice(from.clips.indexOf(c), 1); to.clips.push(c); renderAudioHeads(); }
    } else if (d.kind === "in") {                     // trimming the start: later start, later in the file
      const start = Math.min(snapTime(Math.max(d.was.start - (d.was.in || 0), d.was.start + dt), hit.G, c), clipEnd(d.was) - 0.1);
      c.in = Math.max(0, (d.was.in || 0) + (start - d.was.start)); c.start = start;
    } else {                                          // trimming the end
      const end = Math.max(d.was.start + 0.1, Math.min(snapTime(clipEnd(d.was) + dt, hit.G, c), d.was.start + full - (d.was.in || 0)));
      c.out = (d.was.in || 0) + (end - d.was.start);
    }
    drawAudio();
  };
  canvas.onpointerup = () => { const d = AT.drag; AT.drag = null; if (d && d.kind !== "seek") { save(); if (voices.length) playAudioFrom(AT.playhead); renderAudio(); } };
  canvas.onwheel = (e) => {
    e.preventDefault();
    const hit = hitAudio(e);
    if (e.ctrlKey) { const before = hit.t; AT.zoom = Math.max(1, Math.min(40, AT.zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2))); const G = geometryOfTimeline(); AT.scroll += before - G.t(hit.x); renderAudioBar(); }
    else AT.scroll += (e.deltaY + e.deltaX) / hit.G.pps;
    drawAudio();
  };
  canvas.ondblclick = (e) => { const hit = hitAudio(e); const part = showSchedule().parts.find((p) => p.uid && hit.y < ROW.ruler + ROW.show && hit.t >= p.start && hit.t < p.end); if (part) select(part.uid); };
  canvas.ondragover = (e) => e.preventDefault();
  canvas.ondrop = (e) => { e.preventDefault(); AT.playhead = Math.max(0, hitAudio(e).t); addAudioFiles([...e.dataTransfer.files].filter((f) => /\.(mp3|wav|ogg|m4a|flac|aac)$/i.test(f.name))); };
  window.addEventListener("keydown", (e) => {
    if (!$("modal").hidden || ["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName || "")) return;
    const onTimeline = document.activeElement === canvas;
    if (e.key === " ") { e.preventDefault(); transportToggle(); }
    else if (onTimeline && (e.key === "Delete" || e.key === "Backspace")) deleteClip();
    else if (onTimeline && e.key.toLowerCase() === "s") splitClip();
    else if (onTimeline && e.key === "Home") seekTo(0);
  });
  window.addEventListener("resize", drawAudio);
  restoreMusic();
}

// names the rest of the composer already calls
const musicInit = audioInit;
const drawMusicStrip = drawAudio;
