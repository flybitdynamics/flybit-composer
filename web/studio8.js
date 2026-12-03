/* Flybit Composer - an animated 3D model as a drone animation.
   Blender follows a few thousand points of the model's surface through its
   motion. Here the artist's fleet takes its places among them and the motion
   is made flyable: drones that would come too close are moved apart (toward
   or away from the audience first, where it is not seen), and the clip is
   slowed until no drone is faster than the show's limits. The result is an
   animated shape like any other: its motion plays during the hold, and every
   flight to and from it is planned by Skybrush. */
"use strict";

const MODEL = { file: null, label: "", info: null, T: null, NRM: null, busy: false };

/** One mat3 * vec3 over a typed array of xyz triples, in place. */
function turnAll(a, c, s) { for (let i = 0; i < a.length; i += 3) { const x = a[i], y = a[i + 1]; a[i] = x * c - y * s; a[i + 1] = x * s + y * c; } }

/**
 * Chooses n of the candidate points so that they stay as far from each other
 * as possible in several poses of the motion at once (so two drones are not
 * given spots that meet later), favouring the outline or the front if asked.
 */
function pickTracks(A, NRM, F, K, n, style) {
  const keys = [...new Set([0, 0.2, 0.4, 0.6, 0.8].map((u) => Math.round(u * (F - 1))))];
  const weight = new Float32Array(K).fill(1);
  let usable = 0;
  for (let c = 0; c < K; c++) {
    const nx = NRM[c * 3];                              // +x points away from the audience
    if (style === "front" && nx > 0.25) weight[c] = 0;
    else if (style === "outline") weight[c] = 1 + 1.6 * (1 - Math.min(1, Math.abs(nx) * 1.4));
    if (weight[c] > 0) usable++;
  }
  if (usable < n * 2) weight.fill(1);                   // too little of the model faces the audience: use all of it
  const D = new Float32Array(K).fill(Infinity), picked = [];
  let cur = 0, best = -Infinity;
  for (let c = 0; c < K; c++) if (weight[c] > 0 && A[c * 3 + 2] > best) { best = A[c * 3 + 2]; cur = c; }      // start at the top of the model
  let spacing = Infinity;
  for (let i = 0; i < n; i++) {
    picked.push(cur); D[cur] = -1;
    let next = -1, far = -1;
    for (let c = 0; c < K; c++) {
      if (D[c] < 0 || weight[c] === 0) continue;
      let d = Infinity;
      for (const f of keys) {
        const a = (f * K + c) * 3, b = (f * K + cur) * 3, dx = A[a] - A[b], dy = A[a + 1] - A[b + 1], dz = A[a + 2] - A[b + 2], q = dx * dx + dy * dy + dz * dz;
        if (q < d) d = q;
      }
      if (d < D[c]) D[c] = d;
      const score = D[c] * weight[c] * weight[c];
      if (score > far) { far = score; next = c; }
    }
    if (next < 0) break;
    if (i < n - 1) spacing = Math.min(spacing, Math.sqrt(D[next]));
    cur = next;
  }
  return { picked, spacing };
}

/** Closest pair of one pose (xyz triples from `o`), by sweeping along y. */
function poseClosest(W, o, n, order) {
  order.sort((a, b) => W[o + a * 3 + 1] - W[o + b * 3 + 1]);
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const a = o + order[i] * 3;
    for (let j = i + 1; j < n; j++) {
      const b = o + order[j] * 3, dy = W[b + 1] - W[a + 1];
      if (dy * dy >= best) break;
      const dx = W[b] - W[a], dz = W[b + 2] - W[a + 2], q = dx * dx + dy * dy + dz * dz;
      if (q < best) best = q;
    }
  }
  return Math.sqrt(best);
}

/**
 * Moves drones apart wherever two are closer than `target`, in every pose.
 * The push leans toward the depth of the scene (unit vector `depth`): from the
 * audience a drone that moved toward or away from them looks unmoved. The
 * moves are then smoothed over time so no drone twitches, and checked again.
 */
function separate(Q, F, n, generous, strict, depth, loops) {
  const O = new Float32Array(Q.length), W = new Float32Array(Q.length), order = Int32Array.from({ length: n }, (_, i) => i);
  const ROUNDS = 8;
  let target = generous, T2 = target * target;
  const project = (f, passes) => {
    const o = f * n * 3;
    for (let pass = 0; pass < passes; pass++) {
      for (let i = 0; i < n * 3; i++) W[o + i] = Q[o + i] + O[o + i];
      order.sort((a, b) => W[o + a * 3 + 1] - W[o + b * 3 + 1]);
      let touched = false;
      for (let i = 0; i < n; i++) {
        const ia = order[i], a = o + ia * 3;
        for (let j = i + 1; j < n; j++) {
          const ib = order[j], b = o + ib * 3;
          if (W[b + 1] - W[a + 1] >= target + 1.5) break;          // sorted as they stood at the start of the pass
          const dy = (Q[b + 1] + O[b + 1]) - (Q[a + 1] + O[a + 1]);
          let dx = (Q[b] + O[b]) - (Q[a] + O[a]), dz = (Q[b + 2] + O[b + 2]) - (Q[a + 2] + O[a + 2]);
          const q = dx * dx + dy * dy + dz * dz;
          if (q >= T2) continue;
          // direction of the push: along the line between the two, leaning into the depth
          const along = dx * depth[0] + dz * depth[2], sign = along > 1e-6 ? 1 : along < -1e-6 ? -1 : (ia < ib ? 1 : -1), d = Math.sqrt(q);
          const lean = 1.6 * Math.max(d, 0.25);
          let vx = dx + depth[0] * sign * lean, vy = dy, vz = dz + depth[2] * sign * lean;
          const vl = Math.hypot(vx, vy, vz) || 1; vx /= vl; vy /= vl; vz /= vl;
          const vd = dx * vx + dy * vy + dz * vz, push = (-vd + Math.sqrt(Math.max(0, vd * vd + T2 * 1.0004 - q))) / 2;
          O[a] -= vx * push; O[a + 1] -= vy * push; O[a + 2] -= vz * push;
          O[b] += vx * push; O[b + 1] += vy * push; O[b + 2] += vz * push;
          touched = true;
        }
      }
      if (!touched) return;
    }
  };
  const smooth = () => {
    const S = new Float32Array(O.length), kernel = [1, 2, 3, 2, 1];
    for (let f = 0; f < F; f++) {
      for (let i = 0; i < n * 3; i++) {
        let sum = 0, wsum = 0;
        for (let k = -2; k <= 2; k++) {
          let g = f + k;
          if (g < 0 || g >= F) { if (!loops) continue; g = ((g % (F - 1)) + (F - 1)) % (F - 1); }
          sum += O[g * n * 3 + i] * kernel[k + 2]; wsum += kernel[k + 2];
        }
        S[f * n * 3 + i] = sum / wsum;
      }
    }
    O.set(S);
  };
  for (let round = 0; round < ROUNDS; round++) {
    if (round === ROUNDS - 1) { target = strict; T2 = target * target; }
    for (let f = 0; f < F; f++) {
      // a drone that stepped aside a moment ago mostly stays aside: the motion stays calm from pose to pose
      if (round === 0 && f > 0) { const o = f * n * 3, p = o - n * 3; for (let i = 0; i < n * 3; i++) O[o + i] = O[p + i] * 0.85; }
      project(f, round === ROUNDS - 1 ? 80 : 25);
    }
    if (round < ROUNDS - 1 && F > 2) smooth();
  }
  let moved = 0, far = 0;
  const seen = new Uint8Array(n);
  for (let f = 0; f < F; f++) for (let i = 0; i < n; i++) {
    const o = (f * n + i) * 3, d = Math.hypot(O[o], O[o + 1], O[o + 2]);
    if (d > far) far = d;
    if (d > 0.15 && !seen[i]) { seen[i] = 1; moved++; }
  }
  for (let i = 0; i < Q.length; i++) W[i] = Q[i] + O[i];
  return { W, moved, far };
}

/** Builds the drone animation from the model's point tracks with the chosen settings. */
function solveModel(opts) {
  const { T, NRM, info } = MODEL, F = info.frames, K = info.points, n = state.drone_count, L = state.limits;
  // 1. the model as the audience should see it: turned, kept in place, flattened in depth
  const A = Float32Array.from(T), N2 = Float32Array.from(NRM), yaw = opts.turn * Math.PI / 180;
  turnAll(A, Math.cos(yaw), Math.sin(yaw)); turnAll(N2, Math.cos(yaw), Math.sin(yaw));
  for (let f = 0; f < F; f++) {
    let cx = 0, cy = 0;
    const o = f * K * 3;
    if (opts.inPlace) { for (let c = 0; c < K; c++) { cx += A[o + c * 3]; cy += A[o + c * 3 + 1]; } cx /= K; cy /= K; }
    for (let c = 0; c < K; c++) { A[o + c * 3] = (A[o + c * 3] - cx) * opts.depth; A[o + c * 3 + 1] -= cy; }
  }
  let lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (let i = 0; i < A.length; i += 3) for (let k = 0; k < 3; k++) { const v = A[i + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
  const mid = lo.map((v, k) => (v + hi[k]) / 2), tall = Math.max(hi[2] - lo[2], 1e-6);

  // 2. the fleet takes its places on the surface
  const { picked, spacing } = pickTracks(A, N2, F, K, n, opts.style);
  if (picked.length < n) throw new Error("This model is too small a surface for this many drones.");

  // 3. size: as small as keeps the drones apart on their own, unless the artist chose a height
  const apartBy = opts.roomy ? safeSpacing() : L.min_distance, target = apartBy * 1.07, room = Math.max(20, (L.max_altitude || 150) - 22);
  const autoHeight = Math.min(room, Math.max(8, tall * target * 1.25 / Math.max(spacing, 1e-6)));
  const height = Math.min(room, opts.height || autoHeight), k = height / tall;
  const tilt = opts.lean * Math.PI / 180, ca = Math.cos(tilt), sa = Math.sin(tilt);
  const Q = new Float32Array(F * n * 3);
  let zlo = 1e9, zhi = -1e9;
  for (let f = 0; f < F; f++) for (let i = 0; i < n; i++) {
    const a = (f * K + picked[i]) * 3, x = (A[a] - mid[0]) * k, y = (A[a + 1] - mid[1]) * k, z = (A[a + 2] - mid[2]) * k, o = (f * n + i) * 3;
    Q[o] = x * ca - z * sa; Q[o + 1] = y; Q[o + 2] = x * sa + z * ca;          // leaning toward the audience, like every picture of the show
    if (Q[o + 2] < zlo) zlo = Q[o + 2]; if (Q[o + 2] > zhi) zhi = Q[o + 2];
  }
  let z0 = stageAltitude();
  const top = (L.max_altitude || 150) - 10;
  if (z0 + zhi > top) z0 = top - zhi;
  if (z0 + zlo < 12) z0 = 12 - zlo;
  for (let i = 2; i < Q.length; i += 3) Q[i] += z0;

  // 4. speed: as slow as the fastest drone needs
  let first = 0;
  for (let i = 0; i < n * 3; i++) first = Math.max(first, Math.abs(Q[i] - Q[(F - 1) * n * 3 + i]));
  const loops = F > 2 && first < 0.02 * height;
  const src = info.animated ? info.duration / (F - 1) : 1, repeat = info.animated ? Math.max(1, Math.round(opts.repeat)) : 1, passes = loops ? 1 : repeat, dt = 0.25;
  let vh = 0, vz = 0, acc = 0;
  for (let f = 1; f < F; f++) for (let i = 0; i < n; i++) {
    const a = ((f - 1) * n + i) * 3, b = (f * n + i) * 3, dx = (Q[b] - Q[a]) / src, dy = (Q[b + 1] - Q[a + 1]) / src, dz = (Q[b + 2] - Q[a + 2]) / src;
    vh = Math.max(vh, Math.hypot(dx, dy)); vz = Math.max(vz, Math.abs(dz));
    if (f > 1) { const p = ((f - 2) * n + i) * 3; acc = Math.max(acc, Math.hypot(dx - (Q[a] - Q[p]) / src, dy - (Q[a + 1] - Q[p + 1]) / src, dz - (Q[a + 2] - Q[p + 2]) / src) / src); }
  }
  let slowest = Math.max(1, vh / (L.max_velocity_xy * 0.9), vz / (L.max_velocity_z * 0.9), Math.sqrt(acc / (L.max_acceleration * 1.2)));
  const wrap = (f) => (loops ? ((f % (F - 1)) + (F - 1)) % (F - 1) : Math.max(0, Math.min(F - 1, f)));
  let out, count, stretch, once, duration, moved = 0, far = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    // the motion starts and ends gently (and turns round gently when it plays there and back): drones arrive at rest
    // and leave at rest. The ramps make the middle a little faster, so the clip is slowed by as much.
    const plain = slowest / Math.max(0.1, Math.min(1, opts.speed));
    const ramp = info.animated ? Math.min(0.2, 1.2 / Math.max(0.5, info.duration * plain * (loops ? repeat : 1))) : 0;
    const eased = (p) => { const v = 1 / (1 - ramp); return !ramp ? p : p < ramp ? v * p * p / (2 * ramp) : p > 1 - ramp ? 1 - v * (1 - p) * (1 - p) / (2 * ramp) : v * (p - ramp / 2); };
    stretch = plain / (1 - ramp); once = info.animated ? info.duration * stretch : 0; duration = once * repeat;
    // 5. the poses a quarter second apart that Blender turns into keyframes
    count = info.animated ? Math.min(2400, Math.max(2, Math.floor(duration / dt + 1e-6) + 1)) : 1;
    const raw = new Float32Array(count * n * 3);
    for (let q = 0; q < count; q++) {
      let x = 0;                                                              // position in the source poses
      if (info.animated) {
        const span = F - 1, u = Math.min(1, (q * dt) / duration);
        if (loops) { x = eased(u) * span * repeat; if (x < span * repeat - 1e-6) x %= span; else x = span; }
        else { const at = Math.min(passes - 1e-9, u * passes), pass = Math.floor(at); x = eased(at - pass) * span; if (pass % 2 === 1) x = span - x; }      // a motion that does not loop plays there and back
      }
      x = Math.min(F - 1, Math.max(0, x));
      const f1 = Math.min(F - 1, Math.floor(x)), u = x - f1, u2 = u * u, u3 = u2 * u;
      const w0 = (-u3 + 2 * u2 - u) / 2, w1 = (3 * u3 - 5 * u2 + 2) / 2, w2 = (-3 * u3 + 4 * u2 + u) / 2, w3 = (u3 - u2) / 2;
      const o0 = wrap(f1 - 1) * n * 3, o1 = f1 * n * 3, o2 = wrap(f1 + 1) * n * 3, o3 = wrap(f1 + 2) * n * 3, o = q * n * 3;
      for (let i = 0; i < n * 3; i++) raw[o + i] = Q[o0 + i] * w0 + Q[o1 + i] * w1 + Q[o2 + i] * w2 + Q[o3 + i] * w3;
    }
    // 6. no two drones closer than the safety distance, in any of the poses that will fly
    const apart = separate(raw, count, n, target, apartBy * 1.012, [ca, 0, sa], false);
    out = apart.W; moved = apart.moved; far = apart.far;
    // moving drones apart adds a little speed: if that broke a limit, play slower and do it again
    let h2 = 0, v2 = 0, a3 = 0;
    for (let q = 1; q < count; q++) for (let i = 0; i < n; i++) {
      const b2 = (q * n + i) * 3, a2 = b2 - n * 3, dx = (out[b2] - out[a2]) / dt, dy = (out[b2 + 1] - out[a2 + 1]) / dt, dz = (out[b2 + 2] - out[a2 + 2]) / dt;
      h2 = Math.max(h2, Math.hypot(dx, dy)); v2 = Math.max(v2, Math.abs(dz));
      if (q > 1) { const p2 = a2 - n * 3; a3 = Math.max(a3, Math.hypot(dx - (out[a2] - out[p2]) / dt, dy - (out[a2 + 1] - out[p2 + 1]) / dt, dz - (out[a2 + 2] - out[p2 + 2]) / dt) / dt); }
    }
    const over = Math.max(h2 / L.max_velocity_xy, v2 / L.max_velocity_z, Math.sqrt(a3 / (L.max_acceleration * 1.4)));
    if (over <= 1 || !info.animated || over > 2.2 || attempt === 2) break;      // far over: the figure is too small for this fleet, slowing will not cure it
    slowest *= over * 1.05;
  }

  // 7. measured on exactly what will fly
  const order = Int32Array.from({ length: n }, (_, i) => i);
  let closest = Infinity, mh = 0, mv = 0, ma = 0, low = Infinity, high = -Infinity, wide = 0;
  for (let q = 0; q < count; q++) {
    closest = Math.min(closest, poseClosest(out, q * n * 3, n, order));
    for (let i = 0; i < n; i++) {
      const b = (q * n + i) * 3;
      if (out[b + 2] < low) low = out[b + 2]; if (out[b + 2] > high) high = out[b + 2]; wide = Math.max(wide, Math.abs(out[b + 1]));
      if (!q) continue;
      const a = b - n * 3, dx = (out[b] - out[a]) / dt, dy = (out[b + 1] - out[a + 1]) / dt, dz = (out[b + 2] - out[a + 2]) / dt;
      mh = Math.max(mh, Math.hypot(dx, dy)); mv = Math.max(mv, Math.abs(dz));
      if (q > 1) { const p = a - n * 3; ma = Math.max(ma, Math.hypot(dx - (out[a] - out[p]) / dt, dy - (out[a + 1] - out[p + 1]) / dt, dz - (out[a + 2] - out[p + 2]) / dt) / dt); }
    }
  }
  return { n, count, dt, out, duration, once, repeat, stretch, slowest, height, autoHeight, closest, mh, mv, ma, low, high, width: wide * 2, moved, far, loops,
    crowded: height < autoHeight * 0.8, apartBy,
    ok: closest >= L.min_distance - 0.005 && mh <= L.max_velocity_xy * 1.02 && mv <= L.max_velocity_z * 1.02 && ma <= L.max_acceleration * 1.5 && high <= (L.max_altitude || 150) };
}

/* ---------------------------------------------------------------- the dialog */

async function readModel(file, action, onProgress) {
  const started = await api("/api/model-tracks", { file, action });
  const job = await pollJob(started.job, (j) => onProgress(j.progress, j.message));
  if (job.status !== "done") throw new Error(job.message || "The model could not be read.");
  const raw = new Float32Array(await (await fetch(`/api/model-data/${started.job}.bin`)).arrayBuffer());
  const info = job.report, body = info.frames * info.points * 3;
  if (raw.length !== body + info.points * 3) throw new Error("The model's motion arrived incomplete. Please try again.");
  Object.assign(MODEL, { file, info, T: raw.subarray(0, body), NRM: raw.subarray(body) });
}

function modelDialog() {
  const L = state.limits, n = state.drone_count;
  const opts = { style: "surface", turn: 0, height: 0, depth: 0.45, lean: ((LIB.profile.stage || {}).tilt_deg ?? 30), inPlace: true, repeat: 1, speed: 1, roomy: false, name: "" };
  let result = null, timer = null, t = 0, playing2 = true, yawView = 0, last = performance.now(), alive = true, addToShow = true;
  const view = el("canvas", { class: "anim-view model-view" }), side = el("div", { class: "anim-side" }), status = el("div", { class: "note" });
  const timeLabel = el("span", { class: "muted" }), scrub = el("input", { type: "range", min: 0, max: 1000, value: 0, class: "model-scrub" });
  const playBtn = el("button", { class: "btn tiny", onclick: () => { playing2 = !playing2; playBtn.textContent = playing2 ? "Pause" : "Play"; } }, "Pause");
  scrub.oninput = () => { if (result) t = (scrub.value / 1000) * result.duration; };
  let drag = null;
  view.onpointerdown = (e) => { drag = e.clientX; view.setPointerCapture(e.pointerId); };
  view.onpointermove = (e) => { if (drag !== null) { yawView += (e.clientX - drag) * 0.01; drag = e.clientX; } };
  view.onpointerup = view.onpointercancel = () => { drag = null; };
  view.ondblclick = () => { yawView = 0; };

  function frame(now) {
    if (!alive || !view.isConnected) { alive = false; return; }
    requestAnimationFrame(frame);
    const dtv = Math.min(0.1, (now - last) / 1000); last = now;
    const w = view.clientWidth, h = view.clientHeight, dpr = Math.min(window.devicePixelRatio || 1, 2), c = view.getContext("2d");
    if (view.width !== Math.round(w * dpr)) { view.width = Math.round(w * dpr); view.height = Math.round(h * dpr); }
    c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
    if (!result) return;
    const R = result;
    if (playing2 && R.duration > 0) { t = (t + dtv) % R.duration; scrub.value = Math.round((t / R.duration) * 1000); }
    const x = R.count > 1 ? Math.min(R.count - 1, t / R.dt) : 0, f = Math.min(Math.max(0, R.count - 2), Math.floor(x)), u = R.count > 1 ? x - f : 0;
    const a = f * R.n * 3, b = Math.min(R.count - 1, f + 1) * R.n * 3, mz = (R.low + R.high) / 2, span = Math.max(R.high - R.low, R.width, 10) * 1.15, s = Math.min(w, h) / span;
    const cy = Math.cos(yawView), sy = Math.sin(yawView), dots = [];
    for (let i = 0; i < R.n; i++) {
      const px = R.out[a + i * 3] + (R.out[b + i * 3] - R.out[a + i * 3]) * u, py = R.out[a + i * 3 + 1] + (R.out[b + i * 3 + 1] - R.out[a + i * 3 + 1]) * u, pz = R.out[a + i * 3 + 2] + (R.out[b + i * 3 + 2] - R.out[a + i * 3 + 2]) * u;
      dots.push([w / 2 - (py * cy - px * sy) * s, h / 2 - (pz - mz) * s, px * cy + py * sy]);          // the audience's left is +y
    }
    dots.sort((p, q) => q[2] - p[2]);
    for (const [sx, sy2, depth] of dots) {
      const near = Math.max(0.45, Math.min(1, 1 - depth / (span * 1.2)));
      c.fillStyle = `rgba(255,${Math.round(200 + 40 * near)},${Math.round(120 + 100 * near)},${0.35 + 0.65 * near})`;
      c.beginPath(); c.arc(sx, sy2, Math.max(1.6, 2.6 * near), 0, 6.283); c.fill();
    }
    // scale: ten metres
    c.strokeStyle = "rgba(255,255,255,0.4)"; c.fillStyle = "rgba(255,255,255,0.6)"; c.font = "11px Segoe UI, sans-serif";
    c.beginPath(); c.moveTo(14, h - 14); c.lineTo(14 + 10 * s, h - 14); c.stroke(); c.fillText("10 m", 14, h - 20);
    c.fillText(Math.abs(Math.sin(yawView)) < 0.05 ? "as the audience sees it · drag to turn" : "turned · double-click for the audience's view", 14, 18);
    timeLabel.textContent = R.duration ? `${fmt(t)} / ${fmt(R.duration)}` : "standing still";
  }

  const stat = (k, v, bad) => el("div", { class: "stat " + (bad === undefined ? "" : bad ? "bad" : "ok") }, el("div", { class: "k" }, k), el("div", { class: "v" }, v));
  function report() {
    const R = result;
    if (!R) return;
    const pct = Math.round(100 / R.stretch);
    statsBox.replaceChildren(
      stat("Closest drones", R.closest.toFixed(2) + " m", R.closest < L.min_distance - 0.005),
      stat("Fastest, sideways", R.mh.toFixed(1) + " m/s", R.mh > L.max_velocity_xy * 1.02),
      stat("Fastest, up / down", R.mv.toFixed(1) + " m/s", R.mv > L.max_velocity_z * 1.02),
      stat("Hardest turn", R.ma.toFixed(1) + " m/s²", R.ma > L.max_acceleration * 1.5),
      stat("Size", `${Math.round(R.width)} × ${Math.round(R.high - R.low)} m`),
      stat("Lasts", R.duration ? fmt(R.duration) : "still"));
    const bits = [];
    if (MODEL.info.animated) bits.push(R.stretch > 1.05 ? `Plays at ${pct}% of the model's own speed: at this size a drone would otherwise have to fly faster than your limits (${L.max_velocity_xy} m/s sideways, ${L.max_velocity_z} m/s up and down). A smaller figure plays faster.` : "Plays at the model's own speed.");
    else bits.push("This model does not move: it becomes a standing 3D shape.");
    if (R.moved) bits.push(`${R.moved} of ${R.n} drones are moved by up to ${R.far.toFixed(1)} m at some moment to keep ${R.apartBy} m apart, toward or away from the audience where it is hardly seen.`);
    if (R.repeat > 1) bits.push(R.loops ? `The motion loops ${R.repeat} times.` : `The motion plays there and back, ${R.repeat} passes.`);
    if (!R.ok) bits.push(R.crowded || R.closest < L.min_distance - 0.005 ? `At ${Math.round(R.height)} m this figure is too small for ${R.n} drones: they have to dodge each other faster than they can fly. Make it taller (about ${Math.round(R.autoHeight)} m suits this fleet).` : "Something is outside your limits: see the red values.");
    else bits.push(`It flies between ${Math.round(R.low)} and ${Math.round(R.high)} m.`);
    status.textContent = bits.join(" "); status.style.color = R.ok ? "" : "var(--bad)";
    saveBtn.disabled = !R.ok;
    heightRow.replaceChildren(...numberRow("Height of the figure", Math.round(R.height), 8, Math.max(20, (L.max_altitude || 150) - 22), 1, (v, done) => { opts.height = v; if (done) solveSoon(); }, " m").childNodes);
  }
  function solveNow() {
    if (!MODEL.T) return;
    try { result = solveModel(opts); if (t > result.duration) t = 0; report(); }
    catch (e) { result = null; status.textContent = e.message; status.style.color = "var(--bad)"; saveBtn.disabled = true; }
  }
  const solveSoon = () => { clearTimeout(timer); status.textContent = "Working out the drones' paths…"; status.style.color = ""; timer = setTimeout(solveNow, 60); };

  const statsBox = el("div", { class: "stats" }), heightRow = el("div", { class: "row" });
  const saveBtn = el("button", { class: "btn primary", disabled: "", onclick: save3d }, "Add to my shapes");
  const fileLabel = el("b", {}, "No model chosen"), fileNote = el("div", { class: "note" }, "GLB, FBX, Alembic (.abc), USD, OBJ or .blend. A rigged, animated character, an animal, a logo that turns: anything with a surface.");
  const settings = el("div", { class: "model-settings" });

  function drawSettings() {
    const info = MODEL.info;
    if (!info) { settings.replaceChildren(); return; }
    const styleSel = el("select", { onchange: () => { opts.style = styleSel.value; solveSoon(); } },
      ...[["surface", "All around the model"], ["front", "The side facing the audience"], ["outline", "Mostly its outline"]].map(([v, label]) => el("option", { value: v, selected: opts.style === v }, label)));
    const actionSel = info.actions.length > 1 ? el("select", { onchange: () => load(MODEL.file, MODEL.label, actionSel.value) },
      ...info.actions.map((a) => el("option", { value: a, selected: a === (info.action || "") }, a)), info.action ? null : el("option", { value: "", selected: true }, "As the file plays it")) : null;
    const name = el("input", { type: "text", value: opts.name, maxlength: 60, oninput: () => { opts.name = name.value; } });
    settings.replaceChildren(...[
      el("div", { class: "row two" }, el("label", {}, "Name"), name),
      actionSel ? el("div", { class: "row two" }, el("label", {}, "Animation"), actionSel) : null,
      el("div", { class: "row two" }, el("label", {}, "Drones sit"), styleSel),
      heightRow,
      numberRow("Turn the model", opts.turn, -180, 180, 5, (v, done) => { opts.turn = v; if (done) solveSoon(); }, "°"),
      numberRow("Depth", Math.round(opts.depth * 100), 10, 100, 5, (v, done) => { opts.depth = v / 100; if (done) solveSoon(); }, "%"),
      numberRow("Lean to the audience", opts.lean, 0, 45, 1, (v, done) => { opts.lean = v; if (done) solveSoon(); }, "°"),
      info.animated ? numberRow("Speed", Math.round(opts.speed * 100), 25, 100, 5, (v, done) => { opts.speed = v / 100; if (done) solveSoon(); }, "%") : null,
      info.animated ? numberRow("Play it", opts.repeat, 1, 8, 1, (v, done) => { opts.repeat = v; if (done) solveSoon(); }, "×") : null,
      info.animated ? el("div", { class: "row" }, el("label", {}, "Keep it in place"), switchBox(opts.inPlace, (v) => { opts.inPlace = v; solveSoon(); })) : null,
      info.animated ? el("div", { class: "note" }, "Speed 100% is the fastest your limits allow; lower it for a calmer motion.") : null,
      el("div", { class: "note" }, "Depth: a flatter figure reads the same from the audience and is gentler to fly. Keep it in place: a character that walks away stays over the launch pad."),
      el("div", { class: "row" }, el("label", { title: "On the way between two shapes drones cross paths and come closer than they stand in either shape" }, `Room for the flights in and out (${safeSpacing()} m)`), switchBox(opts.roomy, (v) => { opts.roomy = v; opts.height = 0; solveSoon(); })),
      el("div", { class: "note" }, `Off: drones keep ${L.min_distance} m during the motion. On: ${safeSpacing()} m, so Skybrush's flights to and from the figure keep your ${L.min_distance} m too; the figure becomes bigger and slower.`),
      el("div", { class: "row" }, el("label", {}, "Add it to the timeline"), switchBox(addToShow, (v) => { addToShow = v; }))].filter(Boolean));
  }

  async function load(file, label, action = "") {
    if (MODEL.busy) return;
    MODEL.busy = true; result = null; saveBtn.disabled = true; statsBox.replaceChildren();
    fileLabel.textContent = label;
    try {
      await readModel(file, action, (pct, message) => { status.textContent = `${message}… ${pct}%`; status.style.color = ""; });
      MODEL.label = label;
      const info = MODEL.info;
      if (!opts.name) opts.name = label.replace(/\.[^.]+$/, "").slice(0, 50);
      opts.height = 0;
      fileNote.textContent = `${info.triangles.toLocaleString()} triangles` + (info.animated ? ` · ${info.duration.toFixed(1)} s of motion` : " · no motion") + (info.actions.length > 1 ? ` · ${info.actions.length} animations in the file` : "");
      drawSettings(); solveNow();
    } catch (e) { status.textContent = e.message; status.style.color = "var(--bad)"; MODEL.info = null; MODEL.T = null; drawSettings(); }
    MODEL.busy = false;
  }

  function choose() {
    const input = el("input", { type: "file", accept: ".glb,.gltf,.fbx,.abc,.usd,.usdz,.usdc,.usda,.obj,.blend" });
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) return;
      if (/\.gltf$/i.test(file.name)) toast("A .gltf keeps its data in separate files. If it does not open, export it as one .glb file.", true);
      status.textContent = `Sending ${file.name} to Blender…`; status.style.color = "";
      try {
        const res = await fetch(`/api/model?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file }), data = await res.json();
        if (!res.ok || data.error) throw new Error(data.error || "The model could not be stored.");
        opts.name = ""; await load(data.file, file.name);
      } catch (e) { status.textContent = e.message; status.style.color = "var(--bad)"; }
    };
    input.click();
  }

  async function save3d() {
    const R = result;
    if (!R || !R.ok) return;
    saveBtn.disabled = true;
    try {
      const frames = [];
      for (let q = 0; q < R.count; q++) { const pose = []; for (let i = 0; i < R.n; i++) { const o = (q * R.n + i) * 3; pose.push([Math.round(R.out[o] * 1000) / 1000, Math.round(R.out[o + 1] * 1000) / 1000, Math.round(R.out[o + 2] * 1000) / 1000]); } frames.push(pose); }
      const body = { drone_count: R.n, name: opts.name || "3D model", points: frames[0], hold_seconds: Math.max(8, Math.round(R.duration)) || 12,
        model: { file: MODEL.file, style: opts.style, speed: Math.round(100 / R.stretch), repeat: R.repeat } };
      if (R.count > 1) body.animation = { dt: R.dt, frames };
      const saved = await api("/api/shapes", body);
      await loadLibrary(state.drone_count);
      renderLibrary();
      alive = false; hideModal();
      const shape = shapesById[saved.id];
      if (shape && addToShow) { if (shape.animation) await getClip(shape.id); addScene(shape); }
      toast(`“${saved.name}” is in My shapes` + (addToShow ? " and on the timeline. Its motion plays during the hold; Skybrush plans the flights to and from it." : "."), true);
    } catch (e) { toast(e.message); saveBtn.disabled = false; }
  }

  showModal(
    el("h1", {}, "Animated 3D model"),
    el("div", { class: "muted" }, `Your ${n} drones take their places on the surface of a 3D model and follow it as it moves. The composer keeps them ${L.min_distance} m apart through the whole motion and slows it until no drone is faster than your limits.`),
    el("div", { class: "anim-grid model-grid" },
      el("div", { class: "anim-main" }, view, el("div", { class: "anim-bar" }, playBtn, scrub, timeLabel)),
      el("div", { class: "anim-side" },
        el("div", { class: "card" }, el("div", { class: "card-head" }, fileLabel, el("button", { class: "btn tiny accent", onclick: choose }, "Choose model…")), fileNote),
        statsBox, status, settings)),
    el("div", { class: "actions" }, el("button", { class: "btn", onclick: () => { alive = false; hideModal(); } }, "Cancel"), saveBtn));
  $("modalCard").classList.add("wide", "full");
  status.textContent = "Choose a model to begin.";
  if (MODEL.T && MODEL.info) { fileLabel.textContent = MODEL.label; opts.name = MODEL.label.replace(/\.[^.]+$/, "").slice(0, 50); drawSettings(); solveNow(); }
  requestAnimationFrame((now) => { last = now; frame(now); });
}
