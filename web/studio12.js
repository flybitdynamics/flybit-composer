/* Live safety: every problem of the show as it is right now, while it is being edited.

   Two sources. What a shape does on its own (how close its drones stand and come during its motion, how
   high and low it reaches, whether it stays in the flight area, how fast its motion is) is worked out in
   the browser the moment something changes. What happens between shapes (the planned flights) comes from
   the background plan as soon as it is ready. The list sits on the stage, the timeline marks the shapes
   and flights it names, and the chip in the top bar counts them. Nothing here changes the show. */

const LIVE = { facts: new Map(), issues: [], timer: null, busy: false, open: true };

const liveKey = (sc) => JSON.stringify([sc.shape_id, typeof CLIPS !== "undefined" && !!CLIPS[sc.shape_id], sc.anim || 0, (sc.groups || []).map((g) => [g.enabled !== false, g.indices.length, g.anim || 0]), sc.hold, sc.pace ? [sc.pace.hold0, sc.pace.times.length, sc.pace.ease || 0] : 0,
  state.fence && state.fence.on ? [state.fence.width, state.fence.depth, state.fence.height] : 0, state.limits]);

/** What one shape does on its own: measured on its points, or on poses of its motion. */
function liveFacts(sc) {
  const shape = shapesById[sc.shape_id];
  if (!shape) return null;
  const out = { spacing: shape.min_spacing, closest: Infinity, low: Infinity, high: -Infinity, ex: 0, ey: 0, fence: -Infinity, load: null, moving: false };
  const look = (pts) => { for (const p of pts) { if (p[2] < out.low) out.low = p[2]; if (p[2] > out.high) out.high = p[2]; const ax = Math.abs(p[0]), ay = Math.abs(p[1]); if (ax > out.ex) out.ex = ax; if (ay > out.ey) out.ey = ay; } out.fence = Math.max(out.fence, fenceExcess(pts)); };
  if (sc.anim && sc.anim.useClip && !CLIPS[sc.shape_id]) {             // its recorded motion is still loading: look again when it is here
    if (CLIPS[sc.shape_id] === undefined && typeof getClip === "function") getClip(sc.shape_id).then(liveSoon); else setTimeout(liveSoon, 1500);
  }
  if (hasMotion(sc) && !(sc.anim && sc.anim.useClip && !CLIPS[sc.shape_id])) {
    out.moving = true;
    const F = motionFrame(sc), count = Math.max(2, Math.min(24, Math.round(sc.hold / 0.5) + 1)), reach = Math.max(4, state.limits.min_distance * 2);
    for (let k = 0; k < count; k++) {
      const pose = poseAt(sc, sc.hold * k / (count - 1), F);
      look(pose);
      out.closest = Math.min(out.closest, closestPair(pose, reach));
    }
    if (out.closest >= reach) out.closest = Infinity;                 // nothing closer than the search looked
    out.load = sceneLoad(sc);
  } else look(shape.points);
  return out;
}

/** How far one shape reaches from the middle of the pad, its motion included once that is worked out: { x, y, z }. */
function liveReach(sc) {
  const facts = LIVE.facts.get(liveKey(sc));
  if (facts) return { x: facts.ex, y: facts.ey, z: facts.high };
  const r = { x: 0, y: 0, z: 0 };
  for (const p of shapePointsNow(sc)) { r.x = Math.max(r.x, Math.abs(p[0])); r.y = Math.max(r.y, Math.abs(p[1])); r.z = Math.max(r.z, p[2]); }
  return r;
}

/** Works out the shapes that changed, one per pause, so a slider stays smooth. */
function liveWork() {
  if (LIVE.busy) return;
  const todo = state.scenes.find((sc) => shapesById[sc.shape_id] && !LIVE.facts.has(liveKey(sc)));
  if (!todo) return;
  LIVE.busy = true;
  setTimeout(() => {
    try { LIVE.facts.set(liveKey(todo), liveFacts(todo)); } catch (e) { LIVE.facts.set(liveKey(todo), null); }
    if (LIVE.facts.size > 400) { const keep = new Set(state.scenes.map(liveKey)); for (const k of LIVE.facts.keys()) if (!keep.has(k)) LIVE.facts.delete(k); }
    LIVE.busy = false;
    liveUpdate();
  }, 30);
}

/** Every problem known right now: [{ level: "bad" | "warn", where, text, key (what to select), fix, on: "shape" | "flight" | "show", index }]. */
function liveIssues() {
  const L = state.limits, out = [], r2 = (v) => Math.round(v * 100) / 100, r1 = (v) => Math.round(v * 10) / 10;
  let waiting = 0;
  state.scenes.forEach((sc, i) => {
    const facts = LIVE.facts.get(liveKey(sc)), add = (level, text, fix, label) => out.push({ level, where: `${i + 1}. ${sc.name}`, text, key: sc.uid, fix, label, on: "shape", index: i });
    if (facts === undefined) { if (shapesById[sc.shape_id]) waiting++; return; }
    if (!facts) return;
    if (isTight(sc)) add("bad", `drones stand ${facts.spacing} m apart, your minimum is ${L.min_distance} m`, () => makeSafeDialog(sc), "Make safe");
    if (facts.moving && facts.closest < L.min_distance - 0.005 && facts.closest < facts.spacing - 0.01) add("bad", `its motion brings two drones to ${r2(facts.closest)} m`, null);
    if (facts.high > L.max_altitude + 0.05) add("bad", `reaches ${r1(facts.high)} m, ${r1(facts.high - L.max_altitude)} m above your altitude limit`, null);
    if (L.min_nav_altitude && facts.low < L.min_nav_altitude - 0.05) add("warn", `comes down to ${r1(facts.low)} m, below the lowest flying height of ${L.min_nav_altitude} m`, null);
    if (facts.fence > 0.05) add("bad", `${r1(facts.fence)} m outside the flight area`, () => airspaceDesigner(), "Airspace");
    if (facts.load && overLimits(facts.load, TOL) > 1) add("bad", `its motion is faster than your limits (${loadWords(facts.load)})`, () => { const r = paceToLimits(sc); save(); refresh(); toast(!r ? "Already inside the limits." : r.failed ? "It could not be slowed enough." : `Slowed where it was too fast: hold ${r1(r.hold0)} s → ${r.hold} s.`, true); }, "Fix speed");
  });
  // the flights between the shapes, as planned
  const report = currentReport();
  if (report && report.check.segments) {
    const limit = L.min_distance / TOL;
    for (const g of report.check.segments) {
      const m = /^(to )?(\d\d) /.exec(g.name), i = m ? +m[2] - 1 : -1, sc = i >= 0 ? state.scenes[i] : null, flying = g.name.startsWith("to ");
      const where = flying ? "Flight " + g.name : g.name, key = sc ? (flying ? (i > 0 || takeoffStyle() ? "t:" + sc.uid : "takeoff") : sc.uid) : null, on = flying ? "flight" : "shape";
      if (g.min_distance !== null && g.min_distance !== undefined && g.min_distance < limit && !(sc && !flying && isTight(sc)))
        out.push({ level: "bad", where, text: `drones come within ${g.min_distance} m of each other`, key, on, index: i, fix: sc && flying && shapesById[sc.shape_id] && shapesById[sc.shape_id].min_spacing < safeSpacing() - 0.02 ? () => makeSafeDialog(sc, safeSpacing()) : null, label: "Make the flight safe" });
      if (flying && g.max_velocity_xy !== undefined && g.max_velocity_xy !== null) {
        const over = Math.max(g.max_velocity_xy / L.max_velocity_xy, g.max_velocity_up / L.max_velocity_z, g.max_velocity_down / L.max_velocity_z, Math.sqrt((g.max_acceleration || 0) / L.max_acceleration));
        if (over > TOL) out.push({ level: "bad", where, text: `faster than your limits (${g.max_velocity_xy} m/s across, ${Math.max(g.max_velocity_up, g.max_velocity_down)} m/s up or down, ${g.max_acceleration} m/s²)`, key, on, index: i, fix: sc ? fixSpeeds : null, label: "Fix speed" });
      }
    }
    const c = report.check;
    if (c.max_altitude > L.max_altitude && !out.some((x) => /altitude limit/.test(x.text))) out.push({ level: "bad", where: "Whole flight", text: `reaches ${c.max_altitude} m, your altitude limit is ${L.max_altitude} m`, on: "show" });
    if (c.fence && c.fence.outside > 0.05 && !out.some((x) => /outside the flight area/.test(x.text))) out.push({ level: "bad", where: "Whole flight", text: `leaves the flight area by ${c.fence.outside} m`, on: "show", fix: () => airspaceDesigner(), label: "Airspace" });
  }
  if (state.fence && state.fence.on && typeof airspaceCalc === "function") {
    const air = airspaceCalc();
    if (air.margin < 0) out.push({ level: "warn", where: "Audience", text: `stands ${r1(-air.margin)} m inside the keep-out zone of the airspace plan`, on: "show", fix: () => airspaceDesigner(), label: "Airspace" });
  }
  out.waiting = waiting;
  out.flights = report ? "known" : PLANNER.pending ? "checking" : state.live_plan === false ? "off" : PLANNER.error ? "failed" : "none";
  return out;
}

/** Problems that make the show unsafe as it stands (for the chip in the top bar). */
const liveBad = () => LIVE.issues.filter((x) => x.level === "bad");

function liveSoon() { clearTimeout(LIVE.timer); LIVE.timer = setTimeout(liveUpdate, 300); }

function liveUpdate() {
  if (typeof state === "undefined" || !state || !state.scenes) return;
  LIVE.issues = liveIssues();
  liveWork();
  liveDraw();
  liveDecorate();
  const chip = document.querySelector("#summary .safety-chip");
  if (chip && typeof safetyChip === "function") chip.replaceWith(safetyChip());
}

/** The list on the stage. */
function liveDraw() {
  let box = $("liveSafety");
  if (!box) { box = el("div", { id: "liveSafety", class: "live-safety" }); stage.parentElement.append(box); }
  const list = LIVE.issues, bad = list.filter((x) => x.level === "bad").length, warn = list.length - bad;
  if (!state.scenes.length) { box.hidden = true; return; }
  box.hidden = false;
  const state2 = list.flights === "checking" || list.waiting ? "checking…" : list.flights === "known" ? "flights checked" : list.flights === "off" ? "flights not checked (live planning is off)" : list.flights === "failed" ? "flights could not be planned" : "flights not checked yet";
  const head = el("button", { class: "live-head " + (bad ? "bad" : warn ? "warn" : list.flights === "known" && !list.waiting ? "good" : "wait"), title: "Problems of the show as it is right now. Click to fold.", onclick: () => { LIVE.open = !LIVE.open; liveDraw(); } },
    el("i", {}), el("b", {}, bad ? `${bad} problem${bad === 1 ? "" : "s"}` : warn ? `${warn} remark${warn === 1 ? "" : "s"}` : "No problems"), el("span", {}, state2));
  const rows = LIVE.open ? list.slice(0, 4).map((x) => el("div", { class: "live-row " + x.level, onclick: () => { if (x.key) select(x.key); } },
    el("i", {}), el("div", {}, el("b", {}, x.where), el("span", {}, x.text)),
    x.fix ? el("button", { class: "btn tiny", onclick: (e) => { e.stopPropagation(); x.fix(); } }, x.label || "Fix") : null)) : [];
  if (LIVE.open && list.length > 4) rows.push(el("div", { class: "live-more", onclick: safetyPanel }, `and ${list.length - 4} more: open the safety check`));
  box.replaceChildren(head, ...rows);
}

/** Marks on the timeline: a dot on every shape and every flight that has a problem. */
function liveDecorate() {
  const tl = $("timeline");
  if (!tl) return;
  tl.querySelectorAll(".tl-flag").forEach((n) => n.remove());
  const scenes = tl.querySelectorAll(".tl-scene:not(.tl-takeoff)"), gaps = tl.querySelectorAll(".tl-gap");
  const by = new Map();
  for (const x of LIVE.issues) {
    if (x.index === undefined || x.index < 0) continue;
    const node = x.on === "flight" ? gaps[x.index] : scenes[x.index];
    if (!node) continue;
    const had = by.get(node) || { level: "warn", lines: [] };
    if (x.level === "bad") had.level = "bad";
    had.lines.push(x.text);
    by.set(node, had);
  }
  for (const [node, info] of by) node.append(el("i", { class: "tl-flag " + info.level, title: info.lines.join("\n") }, "!"));
}

/** The list for the safety check window. */
function livePanelRows() {
  return LIVE.issues.map((x) => el("div", { class: "live-row in-panel " + x.level, onclick: () => { if (x.key) { hideModal(); select(x.key); } } },
    el("i", {}), el("div", {}, el("b", {}, x.where), el("span", {}, x.text)),
    x.fix ? el("button", { class: "btn tiny", onclick: (e) => { e.stopPropagation(); x.fix(); } }, x.label || "Fix") : null));
}
