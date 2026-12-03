/* Tests of the failure rehearsal (web/rehearse.js) on a small flight whose answers are known by hand.
   Run: node tools/test_rehearse.js */
const path = require("path");
const R = require(path.join(__dirname, "..", "web", "rehearse.js"));

const fps = 2, seconds = 60, F = seconds * fps + 1;
const lerp = (a, b, u) => a.map((v, k) => v + (b[k] - v) * Math.max(0, Math.min(1, u)));
const drones = [
  (t) => lerp([0, 0, 50], [0, 20, 50], (t - 10) / 4),                 // A: leaves its place at 10 s, arrives above C at 14 s
  (t) => lerp([10, 0, 50], [-10, 0, 50], (t - 20) / 8),               // B: flies through the place A left, there at 24 s
  () => [0, 20, 30],                                                   // C: stands 20 m under A's second place
  (t) => lerp([80, 100, 60], [120, 100, 60], (t - 20) / 20),          // D: crosses the point X at 30.0 s
  (t) => lerp([100, 78.4, 60], [100, 118.4, 60], (t - 20) / 20),      // E: crosses X at 30.8 s, at a right angle
];
const n = drones.length, P = new Float32Array(F * n * 3);
for (let f = 0; f < F; f++) drones.forEach((d, i) => P.set(d(f / fps), (f * n + i) * 3));

const out = R.rehearse({ count: n, frames: F, fps, P }, {
  strike: 0.5, step: 1, airborne: 1,
  hover: { on: true, seconds: 60 }, land: { on: true, speed: 1 }, fall: { on: true, terminal: 18 }, late: { on: true, lags: [0.5, 1], reach: 2 },
});

let failed = 0;
const check = (name, ok, got) => { console.log((ok ? "ok    " : "FAIL  ") + name + (got !== undefined ? "  (" + got + ")" : "")); if (!ok) failed++; };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

check("tested moments: one a second", out.step === 1 && out.moments === 60, out.moments);
check("cases: 5 drones in the air at 60 moments", out.hover.cases === 300, out.hover.cases);

// hover: A stopping at its first place (0..10 s) is hit by B; D stopping on X at 30 s is hit by E
check("hover: 12 failures end in a strike", out.hover.struck === 12, out.hover.struck);
const hA = out.hover.worst.filter((r) => r.drone === 0), hD = out.hover.worst.filter((r) => r.drone === 3);
check("hover: A is hit by B at 23.8 s", hA.length > 0 && hA.every((r) => r.by === 1 && near(r.t, 23.8, 0.01)), hA.map((r) => r.t.toFixed(2)).join(" "));
check("hover: D stopped at 30 s is hit by E at 30.55 s", hD.length === 1 && hD[0].by === 4 && near(hD[0].t0, 30, 1e-9) && near(hD[0].t, 30.55, 0.01), hD.map((r) => r.t.toFixed(2)).join(" "));

// land: A descending from its second place meets C 20 m below, 19.5 s later, for every start from 14 s to 40 s
check("land: 27 failures end in a strike", out.land.struck === 27, out.land.struck);
check("land: all are A onto C, 19.5 s after the failure", out.land.worst.every((r) => r.drone === 0 && r.by === 2 && near(r.t - r.t0, 19.5, 0.02)), out.land.worst.length);

// fall: A falls onto C in about 2 s
const drop = R.fallCarry(19.5, 0, 18).time;
check("fall: A onto C for every start from 14 s until it no longer reaches C before the end", out.fall.struck === Math.floor(60 - drop) - 14 + 1, out.fall.struck + ", fall of 19.5 m takes " + drop.toFixed(2) + " s");
check("fall: every strike is A onto C", out.fall.worst.every((r) => r.drone === 0 && r.by === 2 && near(r.t - r.t0, drop, 0.06)));
const free = 5 * Math.sqrt(2 * 50 / 9.81), dragged = R.fallCarry(50, 5, 18).carry;
check("fall: the farthest carry is A at 5 m/s from 50 m, a little less than without air", near(out.fall.carry, dragged, 0.15) && dragged < free && dragged > 0.6 * free, out.fall.carry.toFixed(2) + " m, " + free.toFixed(2) + " m without air");
check("fall: a drone that falls from rest comes down under itself", out.fall.hull.length >= 3);

// late: D and E cross 0.8 s apart; half a second of delay on D (or of haste on E) brings them to 0.42 m
const by = Object.fromEntries(out.late.map((L) => [L.lag, L]));
check("late 0.5 s: only D touches (0.42 m)", by[0.5].drones === 1 && by[0.5].drone === 3 && near(by[0.5].closest, 0.6 / Math.SQRT2, 0.01), by[0.5].closest);
check("early 0.5 s: only E touches", by[-0.5].drones === 1 && by[-0.5].drone === 4 && near(by[-0.5].closest, 0.6 / Math.SQRT2, 0.01), by[-0.5].closest);
check("late 1 s: D touches (0.28 m)", by[1].drones === 1 && near(by[1].closest, 0.4 / Math.SQRT2, 0.01), by[1].closest);
check("early 1 s: E touches", by[-1].drones === 1 && by[-1].drone === 4, by[-1].closest);

// the same flight sampled twice as often gives the same answers
const F2 = seconds * 4 + 1, P2 = new Float32Array(F2 * n * 3);
for (let f = 0; f < F2; f++) drones.forEach((d, i) => P2.set(d(f / 4), (f * n + i) * 3));
const out2 = R.rehearse({ count: n, frames: F2, fps: 4, P: P2 }, { strike: 0.5, step: 1, airborne: 1, hover: { on: true, seconds: 60 }, land: { on: true, speed: 1 }, fall: { on: true, terminal: 18 }, late: { on: true, lags: [0.5, 1] } });
check("sampled 4 times a second: the same counts", out2.hover.struck === out.hover.struck && out2.land.struck === out.land.struck && out2.fall.struck === out.fall.struck, [out2.hover.struck, out2.land.struck, out2.fall.struck].join(" "));

// brute force on a random swarm: the grid must find exactly what looking at every pair finds
{
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const m = 60, Fm = 41, Q = new Float32Array(Fm * m * 3), a = [], b = [];
  for (let i = 0; i < m; i++) { a.push([rnd() * 30, rnd() * 30, 20 + rnd() * 20]); b.push([rnd() * 30, rnd() * 30, 20 + rnd() * 20]); }
  for (let f = 0; f < Fm; f++) for (let i = 0; i < m; i++) Q.set(lerp(a[i], b[i], f / (Fm - 1)), (f * m + i) * 3);
  const got = R.rehearse({ count: m, frames: Fm, fps: 2, P: Q }, { strike: 0.8, step: 1, airborne: 1, hover: { on: true, seconds: 100 } }).hover.struck;
  let want = 0;
  for (let k = 0; k * 2 < Fm - 1; k++) for (let i = 0; i < m; i++) {
    const p = [Q[(k * 2 * m + i) * 3], Q[(k * 2 * m + i) * 3 + 1], Q[(k * 2 * m + i) * 3 + 2]];
    let hit = false;
    for (let f = k * 2; f < Fm - 1 && !hit; f++) for (let j = 0; j < m && !hit; j++) {
      if (j === i) continue;
      const A = (f * m + j) * 3, B = A + m * 3, d = [p[0] - Q[A], p[1] - Q[A + 1], p[2] - Q[A + 2]], v = [Q[A] - Q[B], Q[A + 1] - Q[B + 1], Q[A + 2] - Q[B + 2]];
      const vv = v[0] * v[0] + v[1] * v[1] + v[2] * v[2], u = vv > 1e-12 ? Math.max(0, Math.min(1, -(d[0] * v[0] + d[1] * v[1] + d[2] * v[2]) / vv)) : 0;
      if (Math.hypot(d[0] + v[0] * u, d[1] + v[1] * u, d[2] + v[2] * u) < 0.8) hit = true;
    }
    if (hit) want++;
  }
  check("random swarm of 60: the grid finds what every-pair search finds", got === want && want > 0, got + " / " + want);
}

console.log(failed ? failed + " FAILED" : "all passed");
process.exit(failed ? 1 : 0);
