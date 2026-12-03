/* Flybit Composer - animating a shape during its hold: imported motion,
   keyframes (move, turn, spin, lean, size), motion effects, speed check.
   The composer only describes the motion; Blender turns it into keyframes on
   the formation and the flights in and out stay Skybrush's. */
"use strict";

const CLIPS = {};            // imported motion of animated library shapes, by shape id
const CHANNELS = [           // what a keyframe holds
  ["right", "Move right", -80, 80, 0.5, "m"], ["up", "Move up", -40, 40, 0.5, "m"], ["back", "Move away", -60, 60, 0.5, "m"],
  ["turn", "Turn (around the vertical)", -360, 360, 1, "°"], ["spin", "Spin (like a wheel)", -360, 360, 1, "°"], ["tilt", "Lean back", -80, 80, 1, "°"],
  ["size", "Size", 60, 220, 1, "%"],
];
const REST = { right: 0, up: 0, back: 0, turn: 0, spin: 0, tilt: 0, size: 100 };
const FX = [                 // motion effects: one slider each, they start and end at rest
  ["float", "Float up and down", 0, 6, 0.1, "m"], ["sway", "Sway left and right", 0, 45, 1, "°"],
  ["wave", "Wave through the shape", 0, 4, 0.1, "m"], ["breathe", "Breathe (grow and shrink)", 0, 40, 1, "%"],
];
const blankAnim = () => ({ keys: [], ease: "smooth", fx: {}, useClip: false, clipMode: "stretch" });

async function getClip(id) {
  if (CLIPS[id] === undefined) {
    CLIPS[id] = null;
    try { CLIPS[id] = await api("/api/clip?id=" + encodeURIComponent(id)); } catch (e) { toast(e.message); }
  }
  return CLIPS[id];
}

/** Does this motion (of a shape or of a paint group) do anything? */
const motionOn = (a) => !!a && ((a.keys && a.keys.length > 0) || !!a.useClip || FX.some(([k]) => (a.fx || {})[k] > 0));
const movingGroups = (sc) => ((sc && sc.groups) || []).filter((g) => g.enabled !== false && g.indices.length && motionOn(g.anim));
const hasMotion = (sc) => !!sc && (motionOn(sc.anim) || movingGroups(sc).length > 0);

const easeOf = (kind, u) => (kind === "linear" ? u : kind === "in" ? u * u : kind === "out" ? 1 - (1 - u) * (1 - u) : u * u * (3 - 2 * u));

/** Channel values at time t: between two keyframes, eased. */
function keyAt(anim, t) {
  const keys = anim.keys;
  if (!keys.length) return REST;
  if (t <= keys[0].t) return keys[0];
  const last = keys[keys.length - 1];
  if (t >= last.t) return last;
  let i = 0;
  while (keys[i + 1].t < t) i++;
  const a = keys[i], b = keys[i + 1], u = easeOf(anim.ease, (t - a.t) / Math.max(b.t - a.t, 1e-6)), out = {};
  for (const [c] of CHANNELS) out[c] = a[c] + (b[c] - a[c]) * u;
  return out;
}

/** Everything about a shape that the motion maths needs, worked out once. */
function motionFrame(sc) {
  const shape = shapesById[sc.shape_id], pts = shape.points, tilt = ((LIB.profile.stage || {}).tilt_deg || 30) * Math.PI / 180;
  const lo = [0, 1, 2].map((k) => Math.min(...pts.map((p) => p[k]))), hi = [0, 1, 2].map((k) => Math.max(...pts.map((p) => p[k])));
  const box = (idx) => {            // centre and width of a set of drones: what its motion turns and scales about
    const sub = idx.map((j) => pts[j]).filter(Boolean);
    const l = [0, 1, 2].map((k) => Math.min(...sub.map((p) => p[k]))), h = [0, 1, 2].map((k) => Math.max(...sub.map((p) => p[k])));
    return { c: l.map((v, k) => (v + h[k]) / 2), width: Math.max(h[1] - l[1], 1) };
  };
  return { shape, pts, hold: sc.pace ? sc.pace.hold0 : sc.hold, c: lo.map((v, k) => (v + hi[k]) / 2), width: Math.max(hi[1] - lo[1], 1),
    normal: [Math.cos(tilt), 0, Math.sin(tilt)], upInPlane: [-Math.sin(tilt), 0, Math.cos(tilt)], clip: sc.anim && sc.anim.useClip ? CLIPS[shape.id] : null,
    groups: movingGroups(sc).map((g) => ({ g, ...box(g.indices) })) };
}

function rotation(axis, angle) {            // 3x3 matrix, rotation about a unit axis
  const [x, y, z] = axis, c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c];
}
const mul = (a, b) => [0, 1, 2].flatMap((r) => [0, 1, 2].map((col) => a[r * 3] * b[col] + a[r * 3 + 1] * b[3 + col] + a[r * 3 + 2] * b[6 + col]));

/** Positions of every drone of the scene's shape at time t of the motion's own clock (seconds). */
function poseAtOwn(sc, t, F = motionFrame(sc)) {
  const a = sc.anim || blankAnim(), fx = a.fx || {}, H = F.hold, rad = Math.PI / 180;
  let base = F.pts;
  if (F.clip && F.clip.frames.length > 1) {          // the imported motion, stretched over the hold or at its own speed
    const frames = F.clip.frames, tc = a.clipMode === "once" ? Math.min(t, F.clip.duration) : (t / Math.max(H, 1e-6)) * F.clip.duration;
    const x = Math.min(frames.length - 1, Math.max(0, tc / F.clip.dt)), i = Math.min(frames.length - 2, Math.floor(x)), u = x - i, A = frames[i], B = frames[i + 1];
    base = A.map((p, j) => [p[0] + (B[j][0] - p[0]) * u, p[1] + (B[j][1] - p[1]) * u, p[2] + (B[j][2] - p[2]) * u]);
  }
  const cur = base === F.pts || F.groups.length ? base.map((p) => [p[0], p[1], p[2]]) : base;
  // a paint group moves on its own first (about its own centre), then the whole shape moves
  for (const G of F.groups) moveSet(cur, G.g.indices, G.g.anim, t, H, G, F);
  if (a.keys.length || FX.some(([n]) => fx[n] > 0)) moveSet(cur, null, a, t, H, F, F);
  return cur;
}

/** Applies one motion at time t to some drones (all of them when idx is null), in place. */
function moveSet(cur, idx, a, t, H, C, F) {
  const fx = a.fx || {}, rad = Math.PI / 180, k = keyAt(a, t);
  // effects ease in and out so the shape is at rest when the drones arrive and when they leave
  const edge = Math.min(1.5, H / 4), env = easeOf("smooth", Math.min(1, t / edge)) * easeOf("smooth", Math.min(1, Math.max(0, H - t) / edge));
  const size = (k.size / 100) * (1 + ((fx.breathe || 0) / 100) * env * 0.5 * (1 - Math.cos(2 * Math.PI * t / 4)));
  const turn = k.turn + (fx.sway || 0) * env * Math.sin(2 * Math.PI * t / 6), up = k.up + (fx.float || 0) * env * Math.sin(2 * Math.PI * t / 5);
  const M = mul(rotation([0, 0, 1], turn * rad), mul(rotation([0, 1, 0], -k.tilt * rad), rotation(F.normal, k.spin * rad)));
  const wave = (fx.wave || 0) * env, n = idx ? idx.length : cur.length;
  for (let i = 0; i < n; i++) {
    const j = idx ? idx[i] : i, p = cur[j];
    if (!p) continue;
    let x = (p[0] - C.c[0]) * size, y = (p[1] - C.c[1]) * size, z = (p[2] - C.c[2]) * size;
    if (wave) { const d = wave * Math.sin(2 * Math.PI * (1.5 * y / C.width - 0.3 * t)); x += F.upInPlane[0] * d; z += F.upInPlane[2] * d; }
    cur[j] = [C.c[0] + M[0] * x + M[1] * y + M[2] * z + k.back, C.c[1] + M[3] * x + M[4] * y + M[5] * z - k.right, C.c[2] + M[6] * x + M[7] * y + M[8] * z + up];
  }
}

/* ---------------------------------------------------------------- pace: the same motion, slower where a limit needs it

   "Fix speed and acceleration" does not touch the shape or what its drones do: every drone flies exactly the
   path it flew, through the same poses in the same order. Only the clock changes. Because all drones share
   that clock, the distance between any two of them at any moment is one they already had in the motion.

   This is the time-scaling of a fixed path that robotics uses for arms and vehicles (time-optimal path
   parameterisation: Bobrow, Dubowsky and Gibson 1985; Pham and Pham 2018 for the form in use today). Here the
   path is the motion of the whole formation, and its clock may never run faster than the artist set it:
   1. the motion is cut into quarter seconds; each piece gets the time its fastest drone needs for the speed limits;
   2. where a drone would still speed up, brake or turn harder than the acceleration limit, the pieces around
      that moment get more time, until no moment is left;
   3. the result is measured the way the flight check measures a show (samples four times a second, speed from
      two samples, acceleration from three) and slowed a little more if any number is over.
   A scene keeps its pace as a list of times: pace.times[k] is when the motion reaches k quarter seconds of its
   own clock; pace.hold0 is the hold it was made for. */

/** The motion's own time at time t of the hold. */
function ownTime(sc, t) {
  const p = sc.pace;
  if (!p || !p.times || p.times.length < 2) return t;
  const T = p.times, m = T.length - 1;
  if (t <= 0) return 0;
  // a hold shorter than the paced motion cuts it: the clock then slows to a stop over the last seconds,
  // so every drone comes to rest on its path instead of stopping dead
  if (p.ease && sc.hold < T[m] - 1e-6) {
    const e = Math.min(p.ease, sc.hold), a = sc.hold - e;
    if (t > a) { const u = Math.min(1, (t - a) / e); t = a + (u - u * u / 2) * e; }
  }
  if (t >= T[m]) return p.hold0;
  let lo = 0, hi = m;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (T[mid] <= t) lo = mid; else hi = mid; }
  return (lo + (t - T[lo]) / Math.max(T[hi] - T[lo], 1e-9)) * p.hold0 / m;
}

/** Positions of every drone of the scene's shape at time t of its hold (seconds). */
function poseAt(sc, t, F = motionFrame(sc)) { return poseAtOwn(sc, ownTime(sc, t), F); }

/** How hard a motion is on the drones: top speeds and acceleration of poses `dt` apart, as the flight check measures them. */
function motionLoad(poses, dt) {
  let h = 0, up = 0, down = 0, acc = 0;
  for (let k = 1; k < poses.length; k++) {
    const A = poses[k - 1], B = poses[k], Z = k > 1 ? poses[k - 2] : null;
    for (let i = 0; i < B.length; i += 3) {
      const dx = (B[i] - A[i]) / dt, dy = (B[i + 1] - A[i + 1]) / dt, dz = (B[i + 2] - A[i + 2]) / dt, v = Math.hypot(dx, dy);
      if (v > h) h = v;
      if (dz > up) up = dz;
      if (-dz > down) down = -dz;
      if (Z) { const a = Math.hypot(dx - (A[i] - Z[i]) / dt, dy - (A[i + 1] - Z[i + 1]) / dt, dz - (A[i + 2] - Z[i + 2]) / dt) / dt; if (a > acc) acc = a; }
    }
  }
  return { h, up, down, acc };
}

const flatPose = (pose) => { const o = new Float64Array(pose.length * 3); for (let j = 0; j < pose.length; j++) { o[j * 3] = pose[j][0]; o[j * 3 + 1] = pose[j][1]; o[j * 3 + 2] = pose[j][2]; } return o; };

/** The motion of a scene as it will fly (poses a quarter second apart) and how hard it is on the drones. */
function sceneLoad(sc) {
  const F = motionFrame(sc), poses = [];
  for (let k = 0; k * 0.25 <= sc.hold + 1e-6; k++) poses.push(flatPose(poseAt(sc, k * 0.25, F)));
  return motionLoad(poses, 0.25);
}

/** By how much a load is over the limits (1 = exactly on them; `tol` is what the flight check lets pass). */
function overLimits(load, tol = 1) {
  const L = state.limits;
  return Math.max(load.h / (L.max_velocity_xy * tol), load.up / (L.max_velocity_z * tol), load.down / (L.max_velocity_z * tol), Math.sqrt(load.acc / (L.max_acceleration * tol)));
}

/** The scene without its pace: the motion as the artist set it. */
const unpaced = (sc) => (sc.pace ? { ...sc, pace: null, hold: sc.pace.hold0 } : sc);

/**
 * Works out the pace that keeps the scene's motion inside the speed and acceleration limits and gives it to
 * the scene (its hold becomes longer). Returns what changed, or null if the motion was inside the limits.
 */
function paceToLimits(sc) {
  const L = state.limits, own = unpaced(sc), H0 = own.hold, N = Math.max(1, Math.round(H0 / 0.25)), d = H0 / N, F = motionFrame(own);
  const P = [];
  for (let k = 0; k <= N; k++) P.push(flatPose(poseAtOwn(own, k * d, F)));
  const before = motionLoad(P, d);
  if (overLimits(before, 0.97) <= 1) { if (sc.pace) { sc.hold = H0; delete sc.pace; } return null; }
  const n3 = P[0].length, VH = L.max_velocity_xy * 0.93, VZ = L.max_velocity_z * 0.93, AC = L.max_acceleration * 0.85;
  // 1. each quarter second gets the time its fastest drone needs
  const h = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    let vh = 0, vz = 0;
    const A = P[k], B = P[k + 1];
    for (let i = 0; i < n3; i += 3) { vh = Math.max(vh, Math.hypot(B[i] - A[i], B[i + 1] - A[i + 1])); vz = Math.max(vz, Math.abs(B[i + 2] - A[i + 2])); }
    h[k] = Math.max(d, vh / VH, vz / VZ);
  }
  // 2. more time around every moment where a drone would change its speed too hard
  for (let round = 0; round < 400; round++) {
    let worst = 0;
    const grow = new Float64Array(N).fill(1);
    for (let k = 1; k < N; k++) {
      const Z = P[k - 1], A = P[k], B = P[k + 1], h0 = h[k - 1], h1 = h[k], mid = (h0 + h1) / 2;
      let a2 = 0;
      for (let i = 0; i < n3; i += 3) {
        const ax = (B[i] - A[i]) / h1 - (A[i] - Z[i]) / h0, ay = (B[i + 1] - A[i + 1]) / h1 - (A[i + 1] - Z[i + 1]) / h0, az = (B[i + 2] - A[i + 2]) / h1 - (A[i + 2] - Z[i + 2]) / h0;
        const q = ax * ax + ay * ay + az * az;
        if (q > a2) a2 = q;
      }
      const over = Math.sqrt(a2) / mid / AC;
      if (over > worst) worst = over;
      if (over > 1) { const f = Math.min(1.25, Math.sqrt(over) * 1.01); grow[k - 1] = Math.max(grow[k - 1], f); grow[k] = Math.max(grow[k], f); }
    }
    if (worst <= 1) break;
    for (let k = 0; k < N; k++) h[k] *= grow[k];
    // the clock itself changes gently: a piece is never much slower than its neighbours
    for (let k = 1; k < N; k++) h[k] = Math.max(h[k], h[k - 1] / 1.12);
    for (let k = N - 2; k >= 0; k--) h[k] = Math.max(h[k], h[k + 1] / 1.12);
  }
  // 3. measured as the flight check will measure it; slower still if anything is over
  let after = before, times = null, hold = H0;
  for (let attempt = 0; attempt < 12; attempt++) {
    let sum = 0;
    for (let k = 0; k < N; k++) sum += h[k];
    hold = Math.ceil(sum - 1e-9);                                  // a hold is a whole number of seconds
    times = [0];
    for (let k = 0, t = 0; k < N; k++) { t += h[k] * hold / sum; times.push(Math.round(t * 10000) / 10000); }
    times[N] = hold;
    const trial = { ...own, hold, pace: { hold0: H0, times } }, poses = [];
    for (let k = 0; k * 0.25 <= hold + 1e-6; k++) poses.push(flatPose(poseAt(trial, k * 0.25, F)));
    after = motionLoad(poses, 0.25);
    const over = Math.max(after.h / (L.max_velocity_xy * 0.97), after.up / (L.max_velocity_z * 0.97), after.down / (L.max_velocity_z * 0.97), Math.sqrt(after.acc / (L.max_acceleration * 0.95)));
    if (over <= 1) break;
    for (let k = 0; k < N; k++) h[k] *= over * 1.02;
  }
  if (overLimits(after, 1.0) > 1) return { failed: true, before, after };
  sc.pace = { hold0: H0, times };
  sc.hold = hold;
  return { before, after, hold0: H0, hold };
}

/**
 * A hold set by hand on a paced scene. The pace stays, so no drone gets faster: a shorter hold plays the
 * motion up to that moment and brings it gently to rest there; a longer one lets the shape stand in its
 * last pose. Returns the part of the motion that plays (0..1).
 */
function setPacedHold(sc, hold, final = true) {
  const p = sc.pace, total = p.times[p.times.length - 1];
  sc.hold = hold;
  delete p.ease;
  if (hold < total - 1e-6) {
    p.ease = Math.min(2, hold);
    if (final) for (const e of [2, 3, 4, 6, 8, 12]) {            // as short a stop as the acceleration limit allows
      p.ease = Math.min(e, hold);
      if (overLimits(sceneLoad(sc), 1.0) <= 1 || e >= hold) break;
    }
  }
  return ownTime(sc, hold) / Math.max(p.hold0, 1e-6);
}

/** Takes the pace off a scene again: the motion plays as the artist set it. */
function removePace(sc) { if (sc.pace) { sc.hold = sc.pace.hold0; delete sc.pace; } }

/** Animated scenes whose own motion is over the speed or acceleration limits (by more than the flight check lets pass). */
function scenesOverLimits() {
  const out = [];
  for (const sc of state.scenes) {
    if (!hasMotion(sc) || (sc.anim && sc.anim.useClip && !CLIPS[sc.shape_id])) continue;
    const load = sceneLoad(sc);
    if (overLimits(load, TOL) > 1) out.push({ sc, load });
  }
  return out;
}

const loadWords = (load) => `${load.h.toFixed(2)} m/s across, ${Math.max(load.up, load.down).toFixed(2)} m/s up or down, ${load.acc.toFixed(1)} m/s²`;

/** The whole motion as poses a fixed time apart: what goes to Blender and what the stage plays. */
function bakeClip(sc, dt = 0.25) {
  const F = motionFrame(sc), frames = [];
  for (let k = 0; k * dt <= sc.hold + 1e-6; k++) frames.push(poseAt(sc, k * dt, F).map((p) => p.map((v) => Math.round(v * 1000) / 1000)));
  return { dt, frames };
}

/** Speeds, acceleration and closest distance over the whole motion. */
function analyseMotion(sc) {
  const F = motionFrame(sc), dt = 0.1, n = Math.max(2, Math.round(sc.hold / dt) + 1), vh = [], vz = [];
  let prev = poseAt(sc, 0, F), prevV = null, maxH = 0, maxV = 0, maxA = 0, minD = Infinity, low = Infinity, high = -Infinity;
  for (let k = 1; k < n; k++) {
    const cur = poseAt(sc, k * dt, F);
    let h = 0, v = 0, acc = 0;
    const vel = new Array(cur.length);
    for (let j = 0; j < cur.length; j++) {
      const dx = (cur[j][0] - prev[j][0]) / dt, dy = (cur[j][1] - prev[j][1]) / dt, dz = (cur[j][2] - prev[j][2]) / dt;
      h = Math.max(h, Math.hypot(dx, dy)); v = Math.max(v, Math.abs(dz)); vel[j] = [dx, dy, dz];
      if (prevV) acc = Math.max(acc, Math.hypot(dx - prevV[j][0], dy - prevV[j][1], dz - prevV[j][2]) / dt);
      if (cur[j][2] < low) low = cur[j][2];
      if (cur[j][2] > high) high = cur[j][2];
    }
    vh.push(h); vz.push(v); maxH = Math.max(maxH, h); maxV = Math.max(maxV, v); maxA = Math.max(maxA, acc);
    // a moving part can come close to the rest of the shape: look more often then
    if (k % Math.max(1, Math.floor(n / (F.groups.length ? 40 : 10))) === 0) minD = Math.min(minD, closestPair(cur, 1e9));
    prev = cur; prevV = vel;
  }
  const L = state.limits;
  return { dt, vh, vz, maxH, maxV, maxA, minD, low, high, ok: maxH <= L.max_velocity_xy && maxV <= L.max_velocity_z && maxA <= L.max_acceleration * 1.5 };
}

/** A copy of the motion at a fraction k of its strength (key 0 stays, effects shrink). */
function scaledAnim(a, k) {
  const first = a.keys[0] || REST;
  return { ...a, fx: Object.fromEntries(Object.entries(a.fx || {}).map(([n, v]) => [n, v * k])),
    keys: a.keys.map((key) => { const o = { t: key.t }; for (const [c] of CHANNELS) o[c] = first[c] + (key[c] - first[c]) * k; return o; }) };
}

/** Tones the motion down until every drone stays inside the speed limits. Returns the factor used. */
function fitToLimits(owner, sc = owner) {
  const L = state.limits, inside = (r) => r.maxH <= L.max_velocity_xy * 0.95 && r.maxV <= L.max_velocity_z * 0.95 && r.maxA <= L.max_acceleration * 1.4;
  const full = owner.anim;
  if (inside(analyseMotion(sc))) return 1;
  let lo = 0, hi = 1;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    owner.anim = scaledAnim(full, mid);
    if (inside(analyseMotion(sc))) lo = mid; else hi = mid;
  }
  const round = (v, step) => Math.round(Math.round(v / step) * step * 10) / 10;
  owner.anim = scaledAnim(full, lo);
  owner.anim.keys.forEach((key) => { for (const [c, , , , step] of CHANNELS) key[c] = round(key[c], step < 1 ? 0.1 : 0.5); });
  for (const [n, , , , step] of FX) if (owner.anim.fx[n]) owner.anim.fx[n] = Math.round(Math.floor(owner.anim.fx[n] / step) * step * 10) / 10;
  return lo;
}

/* ---------------------------------------------------------------- one-click motions */

const MOTIONS = [
  ["turntable", "Turntable: turn around", (H) => ({ keys: [{ t: 0 }, { t: H, turn: 360 }] })],
  ["look", "Look around: turn left, then right", (H) => ({ keys: [{ t: 0 }, { t: H * 0.3, turn: -30 }, { t: H * 0.7, turn: 30 }, { t: H }] })],
  ["pan", "Pan: glide from left to right", (H) => ({ keys: [{ t: 0, right: -20 }, { t: H, right: 20 }] })],
  ["rise", "Rise: climb while it holds", (H) => ({ keys: [{ t: 0 }, { t: H, up: 12 }] })],
  ["grow", "Grow: swell toward the audience", (H) => ({ keys: [{ t: 0 }, { t: H, size: 135, back: -8 }] })],
  ["flypast", "Fly past: glide and turn", (H) => ({ keys: [{ t: 0, right: -18, turn: -25 }, { t: H, right: 18, turn: 25 }] })],
  ["wheel", "Wheel: spin in the picture plane", (H) => ({ keys: [{ t: 0 }, { t: H, spin: 360 }] })],
  ["nod", "Bow: lean forward and back", (H) => ({ keys: [{ t: 0 }, { t: H / 2, tilt: -25 }, { t: H }] })],
  ["float", "Float: gentle bob", () => ({ keys: [], fx: { float: 2, sway: 6 } })],
  ["flag", "Flag: a wave runs through it", () => ({ keys: [], fx: { wave: 1.6 } })],
  ["alive", "Alive: breathe and sway", () => ({ keys: [], fx: { breathe: 12, sway: 8, float: 1 } })],
];

/** owner: the scene or a paint group; amount: 1 for a whole shape, smaller for a part of it. */
function applyMotion(owner, id, hold, amount = 1) {
  const m = MOTIONS.find((x) => x[0] === id);
  if (!m) return;
  const made = m[2](hold), keep = owner.anim || blankAnim(), near = (v) => Math.round(v * amount * 10) / 10;
  owner.anim = { ...blankAnim(), useClip: keep.useClip, clipMode: keep.clipMode,
    fx: Object.fromEntries(Object.entries(made.fx || {}).map(([n, v]) => [n, n === "float" || n === "wave" ? near(v) : v])),
    keys: (made.keys || []).map((k) => ({ ...REST, ...k, t: Math.round(k.t * 10) / 10 })).map((k) => ({ ...k, right: near(k.right), up: near(k.up), back: near(k.back) })) };
}

/* ---------------------------------------------------------------- the Animate window */

function animateScene(sc, group = null) {
  const shape = shapesById[sc.shape_id];
  if (!shape) return;
  if (sc.pace) { removePace(sc); save(); toast(`The motion plays at its own speed again while you edit it (hold ${sc.hold} s). Use Fix speed afterwards if it is too fast.`, true); }
  const owner = group || sc;                                    // whose motion is edited
  const saved = owner.anim ? clone(owner.anim) : null;          // to put back on Cancel
  owner.anim = owner.anim ? clone(owner.anim) : { ...blankAnim(), useClip: !group && !!shape.animation };
  const A = () => owner.anim, H = sc.hold, L = state.limits;
  const groupWidth = group ? Math.max(1, Math.max(...group.indices.map((j) => shape.points[j][1])) - Math.min(...group.indices.map((j) => shape.points[j][1]))) : 0;
  const part = () => (group ? { width: groupWidth } : F);       // what G / R / S and one-click motions are sized to
  let t = 0, running = true, stats = null, F = motionFrame(sc), bake = null, drag = null, grab = null, last = performance.now(), alive = true;
  const view = { yaw: 0.35, pitch: 0.18 };
  const stageC = el("canvas", { class: "anim-view" }), lineC = el("canvas", { class: "anim-line" }), speedC = el("canvas", { class: "anim-speed" });
  const side = el("div", { class: "anim-side" }), timeLabel = el("span", { class: "muted" });
  const playBtn = el("button", { class: "btn tiny", onclick: () => { running = !running; playBtn.textContent = running ? "Pause" : "Play"; } }, "Pause");

  const rebuild = () => { F = motionFrame(sc); bake = bakeClip(sc, 0.25); stats = analyseMotion(sc); drawSpeed(); };
  const changed = () => { A().keys.sort((a, b) => a.t - b.t); rebuild(); panel(); };
  const snap = (v) => Math.max(0, Math.min(H, Math.round(v * 10) / 10));
  const keyHere = () => A().keys.find((k) => Math.abs(k.t - t) < 0.051);
  /** Auto-key, as in Blender: changing a value at the playhead makes or updates a keyframe there. */
  const setChannel = (name, value) => {
    let key = keyHere();
    if (!key) {
      if (!A().keys.length && t > 0.05) A().keys.push({ ...REST, t: 0 });     // the pose it starts from
      key = { ...keyAt(A(), t), t: snap(t) }; A().keys.push(key);
    }
    key[name] = value;
    A().keys.sort((a, b) => a.t - b.t);
    rebuild();
  };

  function panel() {
    const cur = keyAt(A(), t), key = keyHere(), s = stats;
    const bad = (v, lim) => (v > lim ? " bad" : v > lim * 0.85 ? " warn" : " ok");
    const stat = (k, v, cls) => el("div", { class: "stat" + cls }, el("div", { class: "k" }, k), el("div", { class: "v" }, v));
    const motion = el("select", { onchange: () => { if (motion.value) { applyMotion(owner, motion.value, H, group ? Math.min(1, Math.max(0.1, part().width / F.width)) : 1); rebuild(); const f = fitToLimits(owner, sc); t = 0; changed(); if (f < 0.999) toast(`Toned down to ${Math.round(f * 100)} % so every drone stays inside your speed limits. A longer hold allows more.`, true); } } },
      el("option", { value: "" }, "Choose a motion…"), MOTIONS.map((m) => el("option", { value: m[0] }, m[1])));
    const ease = el("select", { onchange: () => { A().ease = ease.value; changed(); } },
      [["smooth", "Smooth (ease in and out)"], ["linear", "Steady"], ["in", "Start slowly"], ["out", "End slowly"]].map(([v, l]) => el("option", { value: v, selected: A().ease === v }, l)));
    const nodes = [
      el("div", { class: "card" }, el("div", { class: "card-head" }, el("h3", {}, "One-click motion")), motion,
        el("div", { class: "note" }, group ? `Moves only the ${group.indices.length} drones of “${group.name}”, about their own centre, while the rest of the shape holds. Watch “Closest drones” below: a moving part must not swing into its neighbours.`
          : "Fitted to this shape's " + H + " s hold and to your speed limits. Change anything afterwards.")),
      el("div", { class: "card" },
        el("div", { class: "card-head" }, el("h3", {}, key ? `Keyframe at ${t.toFixed(1)} s` : `Pose at ${t.toFixed(1)} s`),
          el("div", { class: "card-tools" },
            el("button", { class: "btn tiny", title: "Previous keyframe", onclick: () => { const p = A().keys.filter((k) => k.t < t - 0.05).pop(); if (p) { t = p.t; panel(); } } }, "‹"),
            el("button", { class: "btn tiny", title: "Next keyframe", onclick: () => { const p = A().keys.find((k) => k.t > t + 0.05); if (p) { t = p.t; panel(); } } }, "›"),
            key ? el("button", { class: "btn tiny danger", title: "Delete this keyframe", onclick: () => { A().keys.splice(A().keys.indexOf(key), 1); changed(); } }, "Delete")
              : el("button", { class: "btn tiny", title: "Keep this pose at this moment", onclick: () => { setChannel("right", cur.right); panel(); } }, "+ Key"))),
        ...CHANNELS.map(([c, label, min, max, step, unit]) => numberRow(label, Math.round(cur[c] * 10) / 10, min, max, step, (v, done) => { running = false; playBtn.textContent = "Play"; setChannel(c, v); if (done) panel(); }, unit)),
        el("div", { class: "row two" }, el("label", {}, "Between keyframes"), ease),
        el("div", { class: "note" }, "Move the playhead, then change a value: a keyframe is set there by itself. In the view: G moves, R turns, S sizes; click to accept, Esc to cancel.")),
      el("div", { class: "card" }, el("div", { class: "card-head" }, el("h3", {}, "Motion effects")),
        ...FX.map(([n, label, min, max, step, unit]) => numberRow(label, (A().fx || {})[n] || 0, min, max, step, (v, done) => { A().fx = { ...(A().fx || {}), [n]: v }; rebuild(); if (done) panel(); }, unit)),
        el("div", { class: "note" }, "They fade in after the drones arrive and fade out before they leave, so the flights in and out stay clean.")),
    ];
    if (shape.animation && !group) {
      const use = switchBox(!!A().useClip, async (v) => { A().useClip = v; if (v) await getClip(shape.id); changed(); });
      const mode = el("select", { onchange: () => { A().clipMode = mode.value; changed(); } },
        el("option", { value: "stretch", selected: A().clipMode !== "once" }, `Stretched over the ${H} s hold`), el("option", { value: "once", selected: A().clipMode === "once" }, `At its own speed (${shape.animation.duration.toFixed(1)} s)`));
      nodes.unshift(el("div", { class: "card" + (A().useClip ? "" : " off") }, el("div", { class: "card-head" }, el("h3", {}, "Imported animation"), use),
        A().useClip ? el("div", { class: "row two" }, el("label", {}, "Plays"), mode) : null,
        el("div", { class: "note" }, "This shape came from Blender with its own motion. Keyframes and effects below are added on top of it.")));
    }
    if (s) nodes.push(el("div", { class: "card" }, el("div", { class: "card-head" }, el("h3", {}, "Speed check"), el("span", { class: s.ok ? "muted" : "", style: s.ok ? "color:var(--ok)" : "color:var(--bad)" }, s.ok ? "inside your limits" : "too fast")),
      el("div", { class: "stats" },
        stat("Sideways", `${s.maxH.toFixed(1)} / ${L.max_velocity_xy} m/s`, bad(s.maxH, L.max_velocity_xy)), stat("Up and down", `${s.maxV.toFixed(1)} / ${L.max_velocity_z} m/s`, bad(s.maxV, L.max_velocity_z)),
        stat("Acceleration", `${s.maxA.toFixed(1)} / ${L.max_acceleration} m/s²`, bad(s.maxA, L.max_acceleration * 1.5)),
        stat("Closest drones", (s.minD === Infinity ? shape.min_spacing : s.minD).toFixed(2) + " m", s.minD < Math.min(shape.min_spacing, L.min_distance) - 0.05 ? " bad" : ""),
        stat("Altitude", `${s.low.toFixed(0)}–${s.high.toFixed(0)} m`, s.high > L.max_altitude ? " bad" : ""), stat("Keyframes", String(A().keys.length), "")),
      s.ok ? null : el("button", { class: "btn primary", onclick: () => { const f = fitToLimits(owner, sc); changed(); toast(`Motion toned down to ${Math.round(f * 100)} %. For the full motion, give the shape a longer hold.`, true); } }, "Fit to my speed limits"),
      el("div", { class: "note" }, "Measured on the fastest drone, ten times a second. The export checks the flown show again.")));
    side.replaceChildren(...nodes);
  }

  function project(p, w, h, geo) {
    let right = -(p[1] - geo.c[1]), up = p[2] - geo.c[2], depth = p[0] - geo.c[0];
    const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw), cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
    [right, depth] = [right * cy + depth * sy, -right * sy + depth * cy];
    [up, depth] = [up * cp - depth * sp, up * sp + depth * cp];
    const f = geo.r * 4.5, k = (f / (f + depth)) * (Math.min(w, h) * 0.44 / geo.r);
    return [w / 2 + right * k, h / 2 - up * k];
  }

  function fit(canvas, height) {
    const w = canvas.clientWidth || 600, h = height || canvas.clientHeight || 300, d = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * d)) { canvas.width = Math.round(w * d); canvas.height = Math.round(h * d); }
    const c = canvas.getContext("2d"); c.setTransform(d, 0, 0, d, 0, 0);
    return [c, w, h];
  }

  function drawView() {
    const [c, w, h] = fit(stageC);
    c.clearRect(0, 0, w, h);
    if (!bake) return;
    const all = bake.frames.filter((_, i) => i % 4 === 0).flat(), lo = [0, 1, 2].map((k) => Math.min(...all.map((p) => p[k]))), hi = [0, 1, 2].map((k) => Math.max(...all.map((p) => p[k])));
    const geo = { c: lo.map((v, k) => (v + hi[k]) / 2), r: Math.max(1, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2) };
    const n = F.pts.length, dot = n > 600 ? 1.2 : n > 200 ? 1.8 : 2.6;
    c.fillStyle = "rgba(140,150,180,0.28)";                               // where it starts
    for (const p of bake.frames[0]) { const [x, y] = project(p, w, h, geo); c.fillRect(x - 0.8, y - 0.8, 1.6, 1.6); }
    c.strokeStyle = "rgba(255,194,71,0.35)"; c.lineWidth = 1;             // paths of a few drones
    for (let j = 0; j < n; j += Math.max(1, Math.floor(n / 14))) {
      c.beginPath();
      bake.frames.forEach((fr, i) => { const [x, y] = project(fr[j], w, h, geo); i ? c.lineTo(x, y) : c.moveTo(x, y); });
      c.stroke();
    }
    const now = poseAt(sc, t, F), on = onLooks(sc.layers)[0], colour = on ? on.colors[on.colors.length - 1] : "#ffc247";
    const mine = group ? new Set(group.indices) : null, gl = group && onLooks(group.layers)[0], accent = gl ? gl.colors[gl.colors.length - 1] : "#ffffff";
    now.forEach((p, j) => {            // the edited group stands out, the rest of the shape is dimmed
      const lit = !mine || mine.has(j), [x, y] = project(p, w, h, geo);
      c.fillStyle = mine ? (lit ? accent : "rgba(150,160,190,0.45)") : colour; c.shadowColor = c.fillStyle; c.shadowBlur = lit && n <= 400 ? 6 : 0;
      c.beginPath(); c.arc(x, y, lit ? dot : dot * 0.7, 0, 6.283); c.fill();
    });
    c.shadowBlur = 0;
    if (grab) { c.fillStyle = "#fff"; c.font = "12px Segoe UI, sans-serif"; c.fillText({ g: "Move: drag, click to accept", r: "Turn: drag sideways, click to accept", s: "Size: drag sideways, click to accept" }[grab.mode], 12, 20); }
  }

  function drawLine() {
    const [c, w, h] = fit(lineC, 46);
    c.clearRect(0, 0, w, h);
    const x = (time) => 10 + (time / H) * (w - 20);
    c.strokeStyle = "#252a38"; c.fillStyle = "#8b93a7"; c.font = "10px Segoe UI, sans-serif";
    const step = H > 40 ? 10 : H > 16 ? 5 : H > 6 ? 2 : 1;
    for (let s = 0; s <= H + 1e-6; s += step) { c.beginPath(); c.moveTo(x(s), 16); c.lineTo(x(s), h); c.stroke(); c.fillText(s + " s", x(s) + 3, 11); }
    for (const k of A().keys) {                                            // keyframes as diamonds
      c.fillStyle = Math.abs(k.t - t) < 0.051 ? "#fff" : "#ffc247";
      c.beginPath(); c.moveTo(x(k.t), 22); c.lineTo(x(k.t) + 6, 30); c.lineTo(x(k.t), 38); c.lineTo(x(k.t) - 6, 30); c.closePath(); c.fill();
    }
    c.fillStyle = "#ff8a1f"; c.fillRect(x(t) - 1, 0, 2, h);
  }

  function drawSpeed() {
    const [c, w, h] = fit(speedC, 70);
    c.clearRect(0, 0, w, h);
    if (!stats) return;
    const x = (i) => 10 + (i / Math.max(1, stats.vh.length - 1)) * (w - 20), y = (ratio) => h - 6 - Math.min(1.35, ratio) / 1.35 * (h - 14);
    c.fillStyle = "rgba(255,93,93,0.10)"; c.fillRect(10, 0, w - 20, y(1));     // above the limit
    c.strokeStyle = "#ff5d5d"; c.setLineDash([5, 4]); c.beginPath(); c.moveTo(10, y(1)); c.lineTo(w - 10, y(1)); c.stroke(); c.setLineDash([]);
    const line = (values, limit, colour) => { c.strokeStyle = colour; c.lineWidth = 1.6; c.beginPath(); values.forEach((v, i) => (i ? c.lineTo(x(i), y(v / limit)) : c.moveTo(x(i), y(v / limit)))); c.stroke(); };
    line(stats.vh, L.max_velocity_xy, "#00c8ff"); line(stats.vz, L.max_velocity_z, "#ffc247");
    c.font = "10px Segoe UI, sans-serif"; c.fillStyle = "#ff5d5d"; c.fillText("speed limit", 14, y(1) - 3);
    c.fillStyle = "#00c8ff"; c.fillText("sideways", w - 130, 11); c.fillStyle = "#ffc247"; c.fillText("up and down", w - 78, 11);
  }

  function loop(now) {
    if (!alive) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (running && !drag && !grab) { t += dt; if (t > H) t = 0; if (Math.floor(t * 4) !== loop.shown) { loop.shown = Math.floor(t * 4); } }
    timeLabel.textContent = `${t.toFixed(1)} s of ${H} s`;
    drawView(); drawLine();
    requestAnimationFrame(loop);
  }

  // scrubbing the timeline; double-click sets a keyframe
  const lineTime = (e) => { const r = lineC.getBoundingClientRect(); return snap(((e.clientX - r.left - 10) / (r.width - 20)) * H); };
  lineC.onpointerdown = (e) => { drag = "line"; lineC.setPointerCapture(e.pointerId); t = lineTime(e); running = false; playBtn.textContent = "Play"; };
  lineC.onpointermove = (e) => { if (drag === "line") t = lineTime(e); };
  lineC.onpointerup = () => { drag = null; panel(); };
  lineC.ondblclick = (e) => { t = lineTime(e); setChannel("right", keyAt(A(), t).right); panel(); };
  // the view: drag to orbit, or G / R / S then drag, like Blender
  stageC.onpointerdown = (e) => {
    if (grab) { grab = null; panel(); return; }
    drag = [e.clientX, e.clientY, view.yaw, view.pitch]; stageC.setPointerCapture(e.pointerId);
  };
  stageC.onpointermove = (e) => {
    if (grab) {
      const dx = e.clientX - grab.x, dy = e.clientY - grab.y, k = part().width / (stageC.clientWidth * 0.5);
      if (grab.mode === "g") { setChannel("right", Math.round((grab.from.right + dx * k) * 2) / 2); setChannel("up", Math.round((grab.from.up - dy * k) * 2) / 2); }
      else if (grab.mode === "r") setChannel("turn", Math.round(grab.from.turn + dx * 0.4));
      else setChannel("size", Math.max(60, Math.min(220, Math.round(grab.from.size + dx * 0.25))));
      return;
    }
    if (Array.isArray(drag)) { view.yaw = drag[2] + (e.clientX - drag[0]) * 0.008; view.pitch = Math.max(-1.2, Math.min(1.2, drag[3] + (e.clientY - drag[1]) * 0.008)); }
  };
  stageC.onpointerup = () => { drag = null; };
  let mouse = [0, 0];
  const track = (e) => { mouse = [e.clientX, e.clientY]; };
  const keys = (e) => {
    if (["INPUT", "SELECT", "TEXTAREA"].includes((e.target.tagName || ""))) return;
    const k = e.key.toLowerCase();
    if (grab && k === "escape") { for (const c of ["right", "up", "turn", "size"]) setChannel(c, grab.from[c]); grab = null; panel(); e.stopPropagation(); return; }
    if (["g", "r", "s"].includes(k)) { running = false; playBtn.textContent = "Play"; grab = { mode: k, x: mouse[0], y: mouse[1], from: { ...keyAt(A(), t) } }; }
    if (k === " ") { e.preventDefault(); playBtn.click(); }
  };
  window.addEventListener("pointermove", track); window.addEventListener("keydown", keys, true);
  const close = (keep) => {
    alive = false; window.removeEventListener("pointermove", track); window.removeEventListener("keydown", keys, true);
    if (!keep) owner.anim = saved; else if (!motionOn(owner.anim)) owner.anim = null;
    hideModal(); refresh();
  };

  showModal(el("h1", {}, group ? `Animate: ${group.name} (${group.indices.length} drones of ${sc.name})` : `Animate: ${sc.name}`),
    el("div", { class: "anim-grid" },
      el("div", { class: "anim-main" }, stageC,
        el("div", { class: "anim-bar" }, playBtn, timeLabel, el("span", { class: "spacer" }),
          el("button", { class: "btn tiny", onclick: () => { view.yaw = 0; view.pitch = 0; } }, "Front"), el("button", { class: "btn tiny", onclick: () => { view.yaw = 0; view.pitch = 1.2; } }, "Top"), el("button", { class: "btn tiny", onclick: () => { view.yaw = 1.2; view.pitch = 0; } }, "Side")),
        lineC, speedC),
      side),
    el("div", { class: "actions" },
      el("button", { class: "btn danger", onclick: () => { owner.anim = blankAnim(); t = 0; changed(); } }, "Clear the motion"),
      el("span", { class: "spacer" }),
      el("button", { class: "btn", onclick: () => close(false) }, "Cancel"),
      el("button", { class: "btn primary", onclick: () => close(true) }, "Done")));
  $("modalCard").classList.add("full");
  (async () => { if (A().useClip) await getClip(shape.id); rebuild(); panel(); requestAnimationFrame(loop); })();
}

/* ---------------------------------------------------------------- hooks used by app.js */

/** What the main stage plays for a scene: null when the shape stands still. */
function sceneMotion(sc) {
  if (!hasMotion(sc) || !shapesById[sc.shape_id]) return null;
  const shape = shapesById[sc.shape_id];
  if (sc.anim && sc.anim.useClip && CLIPS[shape.id] === undefined) { getClip(shape.id).then(() => requestPreview()); return null; }
  return { ...bakeClip(sc, 0.25), hold: sc.hold };
}

/** Scene panel: the Animate button and what the shape currently does. */
function animateCard(sc) {
  const shape = shapesById[sc.shape_id], on = hasMotion(sc), a = sc.anim || {}, parts = movingGroups(sc);
  const what = !on ? (shape && shape.animation ? "This shape has an imported animation, switched off." : "The shape stands still while it holds.")
    : [a.useClip ? "imported animation" : null, a.keys && a.keys.length ? `${a.keys.length} keyframes` : null, ...FX.filter(([k]) => (a.fx || {})[k] > 0).map(([, label]) => label.split(":")[0].split(" (")[0].toLowerCase()),
      parts.length ? `${parts.length} moving part${parts.length > 1 ? "s" : ""} (${parts.map((g) => g.name).join(", ")})` : null].filter(Boolean).join(", ");
  return el("div", { class: "card" },
    el("div", { class: "card-head" }, el("h3", {}, "Motion"), on ? el("button", { class: "btn tiny danger", title: "Make the shape stand still again", onclick: () => { sc.anim = null; (sc.groups || []).forEach((g) => { g.anim = null; }); refresh(); } }, "Remove") : null),
    el("div", { class: "note" }, on ? "Animated: " + what + "." : what),
    el("button", { class: "btn primary", onclick: () => animateScene(sc) }, on ? "Edit animation" : "Animate"));
}

/** Scenes as they go to the export: animated ones carry their baked motion. */
async function scenesForExport() {
  const out = [];
  for (const sc of state.scenes) {
    if (!hasMotion(sc)) { out.push(sc); continue; }
    if (sc.anim && sc.anim.useClip) await getClip(sc.shape_id);
    out.push({ ...sc, anim_clip: bakeClip(sc, 0.25) });
  }
  return out;
}
