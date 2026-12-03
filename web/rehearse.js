/* Failure rehearsal: what happens to the rest of the show when one drone stops doing its part.

   It works on the exported flight (the positions of every drone, a few times a second) and never changes
   it. For every tested moment and every drone in the air it plays one failure and follows it:

     hover  the drone stops where it is and stays there
     land   the drone descends straight down at a fixed speed
     fall   the drone loses power and falls (gravity and air drag)
     late   the drone flies its own path, but a little late or early

   and reports where another drone, flying the show as planned, would come closer than the distance at
   which two aircraft touch. The other drones do not react: this is the show as it is flown today, where
   no drone knows about its neighbours. Between two stored moments every drone moves in a straight line,
   and the closest approach inside that step is worked out exactly, so nothing is missed between samples.

   The same file runs in the page, in a worker (so the page stays usable) and in node (for its tests). */
(function (root) {
  "use strict";

  const G = 9.81;

  /** A body falling with air drag: where it comes down. v0 horizontal speed, terminal: its top falling speed. */
  function fallCarry(height, v0, terminal) {
    let x = 0, z = height, vx = v0, vz = 0, t = 0;
    const k = G / (terminal * terminal), dt = 0.01;
    while (z > 0 && t < 120) {
      const s = Math.hypot(vx, vz);
      vx -= k * s * vx * dt; vz -= (G + k * s * vz) * dt;
      x += vx * dt; z += vz * dt; t += dt;
    }
    return { carry: x, time: t };
  }

  /** Convex hull of 2D points [x0, y0, x1, y1, ...] as [[x, y], ...], counter-clockwise. */
  function hull(flat) {
    const pts = [];
    for (let i = 0; i < flat.length; i += 2) pts.push([flat[i], flat[i + 1]]);
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (pts.length < 3) return pts;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [], upper = [];
    for (const p of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
    lower.pop(); upper.pop();
    return lower.concat(upper);
  }

  /**
   * flight: { count, frames, fps, P: Float32Array of metres, frame after frame, drone after drone, x y z }
   * opt: { strike, step, airborne, hover: {on, seconds}, land: {on, speed}, fall: {on, terminal}, late: {on, lags: [s, ...]} }
   * progress(fraction) is called now and then.
   */
  function rehearse(flight, opt, progress) {
    const n = flight.count, F = flight.frames, fps = flight.fps, P = flight.P, dtF = 1 / fps;
    const strike = opt.strike || 0.5, airborne = opt.airborne || 1.0, GROUND = 0.3;
    const duration = (F - 1) / fps;

    // how often a failure is tried: as asked, or less often when the show is so large that it would take minutes
    const window = Math.max(opt.hover && opt.hover.on ? opt.hover.seconds : 0, opt.land && opt.land.on ? 130 / Math.max(0.2, opt.land.speed) : 0, 10);
    const step = Math.max(opt.step || 1, Math.ceil(window * n * F / 9e7), Math.ceil(duration * n / 3e6));
    const stepFrames = Math.max(1, Math.round(step * fps)), K = Math.floor(Math.max(0, F - 2) / stepFrames) + 1;

    /* ---- the other drones during one step of the flight, in a grid so that only near ones are looked at */
    let size = 16; while (size < n * 2) size <<= 1;
    const mask = size - 1, head = new Int32Array(size), next = new Int32Array(n);
    let cell = 1, o0 = 0, o1 = 0, maxStep = 0;
    const key = (ix, iy, iz) => ((ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791)) & mask;
    function build(f) {
      o0 = f * n * 3; o1 = Math.min(F - 1, f + 1) * n * 3; maxStep = 0;
      for (let i = 0; i < n * 3; i += 3) { const d = Math.hypot(P[o1 + i] - P[o0 + i], P[o1 + i + 1] - P[o0 + i + 1], P[o1 + i + 2] - P[o0 + i + 2]); if (d > maxStep) maxStep = d; }
      cell = 2 * (strike + maxStep) + 0.5;
      head.fill(-1);
      for (let i = 0; i < n; i++) {
        const q = o0 + i * 3;
        if (P[q + 2] < GROUND && P[o1 + i * 3 + 2] < GROUND) continue;        // standing on the ground: not in anyone's way
        const h = key(Math.floor(P[q] / cell), Math.floor(P[q + 1] / cell), Math.floor(P[q + 2] / cell));
        next[i] = head[h]; head[h] = i;
      }
    }
    // closest approach of a point moving a0 -> a1 during the part s0..s1 of this step to any other drone
    let hitJ = -1, hitD2 = 0, hitU = 0;
    function nearest(ax0, ay0, az0, ax1, ay1, az1, s0, s1, self, reach = strike) {
      const R = reach + Math.hypot(ax1 - ax0, ay1 - ay0, az1 - az0) + maxStep * s1, ds = s1 - s0;
      const x0 = Math.floor((ax0 - R) / cell), x1 = Math.floor((ax0 + R) / cell), y0 = Math.floor((ay0 - R) / cell), y1 = Math.floor((ay0 + R) / cell), z0 = Math.floor((az0 - R) / cell), z1 = Math.floor((az0 + R) / cell);
      hitJ = -1; hitD2 = reach * reach;
      for (let ix = x0; ix <= x1; ix++) for (let iy = y0; iy <= y1; iy++) for (let iz = z0; iz <= z1; iz++) {
        for (let j = head[key(ix, iy, iz)]; j >= 0; j = next[j]) {
          if (j === self) continue;
          const a = o0 + j * 3, b = o1 + j * 3;
          const mx = P[b] - P[a], my = P[b + 1] - P[a + 1], mz = P[b + 2] - P[a + 2];
          const dx = ax0 - (P[a] + mx * s0), dy = ay0 - (P[a + 1] + my * s0), dz = az0 - (P[a + 2] + mz * s0);
          const vx = ax1 - ax0 - mx * ds, vy = ay1 - ay0 - my * ds, vz = az1 - az0 - mz * ds, vv = vx * vx + vy * vy + vz * vz;
          let u = vv > 1e-12 ? -(dx * vx + dy * vy + dz * vz) / vv : 0;
          u = u < 0 ? 0 : u > 1 ? 1 : u;
          const ex = dx + vx * u, ey = dy + vy * u, ez = dz + vz * u, d2 = ex * ex + ey * ey + ez * ez;
          if (d2 < hitD2) {
            hitD2 = d2; hitJ = j; hitU = u;
            if (d2 < strike * strike) {                     // the moment the two first touch, not the moment they are closest
              const dd = dx * dx + dy * dy + dz * dz, b = dx * vx + dy * vy + dz * vz, disc = b * b - vv * (dd - strike * strike);
              hitU = dd <= strike * strike || vv < 1e-12 || disc < 0 ? 0 : Math.max(0, (-b - Math.sqrt(disc)) / vv);
            }
          }
        }
      }
      return hitJ;
    }

    /* ---- book-keeping */
    const kinds = ["hover", "land", "fall"].filter((k) => opt[k] && opt[k].on);
    const out = { step, moments: K, strike, duration, count: n };
    const state = {};
    for (const kind of kinds) {
      state[kind] = { done: new Uint8Array(K * n), series: new Int32Array(K), cases: 0, struck: 0, quick: 0, list: [] };
    }
    const note = (kind, k, i, j, t) => {
      const s = state[kind];
      s.done[k * n + i] = 1; s.struck++; s.series[k]++;
      const row = { t0: k * stepFrames / fps, drone: i, by: j, t, d: Math.sqrt(hitD2) };
      // every strike is counted; the list keeps the ones that leave the least time to react
      if (row.t - row.t0 < 3 ? s.quick++ < 20000 : s.list.length - s.quick < 5000) s.list.push(row);
    };
    const falls = [];                       // drones that are falling right now, one entry per failure moment
    const impacts = [];                     // x, y of every place a falling drone reaches the ground
    let carryMax = 0, fallTimeMax = 0;
    const lags = opt.late && opt.late.on ? opt.late.lags.flatMap((l) => [l, -l]) : [];
    const late = lags.map((lag) => ({ lag, closest: Infinity, time: 0, drone: -1, by: -1, struck: new Uint8Array(n), list: [] }));
    const at = (i, t, o) => {               // where drone i is at time t (straight between stored moments)
      const e = Math.max(0, Math.min(F - 1, t * fps)), f = Math.min(F - 2, Math.floor(e)), u = e - f, a = f * n * 3 + i * 3, b = a + n * 3;
      o[0] = P[a] + (P[b] - P[a]) * u; o[1] = P[a + 1] + (P[b + 1] - P[a + 1]) * u; o[2] = P[a + 2] + (P[b + 2] - P[a + 2]) * u;
    };
    const p0 = [0, 0, 0], p1 = [0, 0, 0], lateReach = Math.max(strike, (opt.late && opt.late.reach) || 2);
    const kDrag = opt.fall && opt.fall.on ? G / (opt.fall.terminal * opt.fall.terminal) : 0;
    const hoverFrames = opt.hover && opt.hover.on ? Math.round(opt.hover.seconds * fps) : 0;
    const landPer = opt.land && opt.land.on ? opt.land.speed * dtF : 0;      // metres down per step

    for (let f = 0; f < F - 1; f++) {
      build(f);
      const t = f / fps;
      // a new moment at which failures are tried
      if (f % stepFrames === 0) {
        const k = f / stepFrames;
        let up = 0;
        for (let i = 0; i < n; i++) if (P[o0 + i * 3 + 2] >= airborne) up++; else for (const kind of kinds) state[kind].done[k * n + i] = 2;
        for (const kind of kinds) state[kind].cases += up;
        if (state.fall && up) {
          const pos = new Float32Array(n * 3), vel = new Float32Array(n * 3), alive = new Uint8Array(n);
          for (let i = 0; i < n; i++) {
            if (state.fall.done[k * n + i] === 2) continue;
            for (let c = 0; c < 3; c++) { pos[i * 3 + c] = P[o0 + i * 3 + c]; vel[i * 3 + c] = (P[o1 + i * 3 + c] - P[o0 + i * 3 + c]) * fps; }
            alive[i] = 1;
          }
          falls.push({ k, f0: f, pos, vel, alive, left: up, start: pos.slice() });
        }
      }
      // every failure that is still running goes through this step of the flight
      for (const kind of ["hover", "land"]) {
        const s = state[kind];
        if (!s) continue;
        const first = kind === "hover" ? Math.max(0, Math.ceil((f - hoverFrames + 1) / stepFrames)) : 0;
        for (let k = first; k * stepFrames <= f; k++) {
          const f0 = k * stepFrames, base = f0 * n * 3, done = s.done, kn = k * n, sunk = kind === "land" ? (f - f0) * landPer : 0;
          for (let i = 0; i < n; i++) {
            if (done[kn + i]) continue;
            const q = base + i * 3, z = P[q + 2] - sunk;
            if (kind === "land" && z < GROUND) { done[kn + i] = 3; continue; }       // it has landed
            if (nearest(P[q], P[q + 1], z, P[q], P[q + 1], z - (kind === "land" ? landPer : 0), 0, 1, i) >= 0) note(kind, k, i, hitJ, t + hitU * dtF);
          }
        }
      }
      for (let c = falls.length - 1; c >= 0; c--) {
        const fc = falls[c], sub = Math.max(2, Math.ceil(dtF / 0.05)), h = dtF / sub, pos = fc.pos, vel = fc.vel;
        for (let i = 0; i < n; i++) {
          if (!fc.alive[i]) continue;
          const q = i * 3;
          for (let m = 0; m < sub; m++) {
            const ax = pos[q], ay = pos[q + 1], az = pos[q + 2], sp = Math.hypot(vel[q], vel[q + 1], vel[q + 2]);
            vel[q] -= kDrag * sp * vel[q] * h; vel[q + 1] -= kDrag * sp * vel[q + 1] * h; vel[q + 2] -= (G + kDrag * sp * vel[q + 2]) * h;
            pos[q] += vel[q] * h; pos[q + 1] += vel[q + 1] * h; pos[q + 2] += vel[q + 2] * h;
            if (!state.fall.done[fc.k * n + i] && nearest(ax, ay, az, pos[q], pos[q + 1], pos[q + 2], m / sub, (m + 1) / sub, i) >= 0) note("fall", fc.k, i, hitJ, t + (m + hitU) / sub * dtF);
            if (pos[q + 2] <= 0) {
              const u = az > pos[q + 2] ? az / (az - pos[q + 2]) : 1, gx = ax + (pos[q] - ax) * u, gy = ay + (pos[q + 1] - ay) * u;
              impacts.push(gx, gy);
              carryMax = Math.max(carryMax, Math.hypot(gx - fc.start[q], gy - fc.start[q + 1]));
              fallTimeMax = Math.max(fallTimeMax, t + (m + 1) * h - fc.f0 / fps);
              fc.alive[i] = 0; fc.left--;
              break;
            }
          }
        }
        if (fc.left <= 0) falls.splice(c, 1);
      }
      // a drone that flies its own path a little late (or early)
      for (const L of late) {
        for (let i = 0; i < n; i++) {
          if (P[o0 + i * 3 + 2] < airborne) continue;
          at(i, t - L.lag, p0); at(i, t + dtF - L.lag, p1);
          if (p0[2] < GROUND) continue;
          // looked for a little beyond the touching distance, so the closest approach is known even when nothing touches
          if (nearest(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], 0, 1, i, lateReach) >= 0) {
            if (hitD2 < strike * strike && !L.struck[i]) { L.struck[i] = 1; if (L.list.length < 400) L.list.push({ t0: t + hitU * dtF, drone: i, by: hitJ, t: t + hitU * dtF, d: Math.sqrt(hitD2) }); }
            if (hitD2 < L.closest * L.closest) { L.closest = Math.sqrt(hitD2); L.time = t + hitU * dtF; L.drone = i; L.by = hitJ; }
          }
        }
      }
      if (progress && f % 16 === 0) progress(f / (F - 1));
    }

    for (const kind of kinds) {
      const s = state[kind];
      s.list.sort((a, b) => (a.t - a.t0) - (b.t - b.t0));
      const seen = new Set(), worst = [];
      for (const r of s.list) { const tag = r.drone + ":" + Math.round(r.t0 / 5); if (seen.has(tag)) continue; seen.add(tag); worst.push(r); if (worst.length >= 40) break; }
      let exposed = 0;
      for (let k = 0; k < K; k++) if (s.series[k]) exposed++;
      out[kind] = { cases: s.cases, struck: s.struck, share: s.cases ? s.struck / s.cases : 0, exposed: exposed / K, series: Array.from(s.series), worst };
    }
    if (state.fall) {
      const h = hull(impacts);
      let reach = 0, xMin = 0, xMax = 0, yMax = 0;
      for (const p of h) { reach = Math.max(reach, Math.hypot(p[0], p[1])); xMin = Math.min(xMin, p[0]); xMax = Math.max(xMax, p[0]); yMax = Math.max(yMax, Math.abs(p[1])); }
      Object.assign(out.fall, { hull: h.map((p) => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]), reach, x_min: xMin, x_max: xMax, y_max: yMax, carry: carryMax, fall_time: fallTimeMax, impacts: impacts.length / 2 });
    }
    out.late = late.map((L) => ({ lag: L.lag, drones: L.struck.reduce((a, b) => a + b, 0), closest: isFinite(L.closest) ? L.closest : null, time: L.time, drone: L.drone, by: L.by, worst: L.list.slice(0, 40) }));
    if (progress) progress(1);
    return out;
  }

  const api = { rehearse, fallCarry, hull };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.REHEARSE = api;

  // as a worker: { flight: {count, frames, fps, P}, opt } in, { progress } and { result } out
  if (typeof WorkerGlobalScope !== "undefined" && typeof self !== "undefined" && self instanceof WorkerGlobalScope) {
    self.onmessage = (e) => {
      try {
        let last = 0;
        const result = rehearse(e.data.flight, e.data.opt, (p) => { const now = Date.now(); if (now - last > 120 || p === 1) { last = now; self.postMessage({ progress: p }); } });
        self.postMessage({ result });
      } catch (err) { self.postMessage({ error: String(err && err.message || err) }); }
    };
  }
})(typeof self !== "undefined" ? self : this);
