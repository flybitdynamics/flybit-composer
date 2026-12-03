/* Flybit Composer - a show imported from Blender on the timeline.

   "Import .blend" reads the whole show: the scenes in their order, how long each one holds,
   how long each flight between them takes, and the colour of every drone on every frame.
   A scene that came in this way carries `blender: { show, index, colors, lights, frames, fps, shape }`
   and, for its flight in, `travel` (seconds). With the "Colors from Blender" tick on, the scene
   wears the colours of the Blender file; the looks of the composer play over them. */

const BSHOW = { pictures: {}, waiting: {} };

/** The Blender reference of a scene, as long as the scene still has the shape it was imported with. */
const blenderRef = (sc) => (sc && sc.blender && sc.blender.show && sc.blender.shape === sc.shape_id ? sc.blender : null);
const blenderColorsOn = (sc) => { const b = blenderRef(sc); return !!(b && b.lights && b.colors !== false); };
const blenderShowOf = () => (state.blender && state.blender.show && state.scenes.some((s) => blenderRef(s)) ? state.blender : null);

/** A picture of colours (a row per frame, a column per place of the formation) as numbers. */
function blenderPicture(show, file, onReady) {
  const key = show + "/" + file;
  if (BSHOW.pictures[key] !== undefined) return BSHOW.pictures[key];
  if (!BSHOW.waiting[key]) {
    BSHOW.waiting[key] = [];
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext("2d", { willReadFrequently: true });
      g.drawImage(img, 0, 0);
      let pic = null;
      try { pic = { w: c.width, h: c.height, data: g.getImageData(0, 0, c.width, c.height).data }; } catch (e) { pic = null; }
      BSHOW.pictures[key] = pic;
      BSHOW.waiting[key].forEach((fn) => fn(pic));
      delete BSHOW.waiting[key];
    };
    img.onerror = () => { BSHOW.pictures[key] = null; delete BSHOW.waiting[key]; };
    img.src = `/api/show-lights/${encodeURIComponent(show)}/${encodeURIComponent(file)}`;
  }
  if (onReady) BSHOW.waiting[key].push(onReady);
  return undefined;
}

/** Colours the stage draws under the looks of a scene: { w, h, data, fps, seconds } or null. */
function blenderStageColors(sc) {
  if (!blenderColorsOn(sc)) return null;
  const b = sc.blender, pic = blenderPicture(b.show, b.lights, () => requestPreview());
  if (!pic || pic.w !== state.drone_count) return null;
  return { ...pic, fps: b.fps || 24, seconds: Math.max(0.5, sc.hold) };
}

/** A strip for the timeline: the colours of the scene halfway through its hold. */
function blenderRampCss(sc) {
  if (!blenderColorsOn(sc)) return null;
  const pic = blenderPicture(sc.blender.show, sc.blender.lights, () => renderTimelineSoon());
  if (!pic) return "linear-gradient(90deg,#333,#555)";
  const stops = [], row = Math.floor(pic.h / 2) * pic.w * 4;
  for (let k = 0; k < 10; k++) {
    const i = row + Math.min(pic.w - 1, Math.floor((k + 0.5) * pic.w / 10)) * 4;
    stops.push(`rgb(${pic.data[i]},${pic.data[i + 1]},${pic.data[i + 2]})`);
  }
  return `linear-gradient(90deg, ${stops.join(",")})`;
}

/** One colour for the thumbnail of a scene that wears Blender's colours: the brightest of its strip. */
function blenderThumbColor(sc) {
  if (!blenderColorsOn(sc)) return null;
  const pic = BSHOW.pictures[sc.blender.show + "/" + sc.blender.lights];
  if (!pic) return "#bbbbbb";
  let best = [150, 150, 150], top = -1;
  const row = Math.floor(pic.h / 2) * pic.w * 4;
  for (let x = 0; x < pic.w; x += Math.max(1, Math.floor(pic.w / 60))) {
    const i = row + x * 4, v = pic.data[i] + pic.data[i + 1] + pic.data[i + 2];
    if (v > top) { top = v; best = [pic.data[i], pic.data[i + 1], pic.data[i + 2]]; }
  }
  return "#" + best.map((v) => v.toString(16).padStart(2, "0")).join("");
}

/** What the timeline writes on the flight into a scene. */
function travelLabel(sc) {
  if (sc.travel !== null && sc.travel !== undefined && state.scenes.indexOf(sc) > 0) {
    const t = Math.round(sc.travel * 10) / 10;
    return `${t}s` + (sc.extra_transition ? ` +${sc.extra_transition}s` : "");
  }
  return sc.extra_transition ? `auto +${sc.extra_transition}s` : "auto";
}

/** Scene panel: the tick for Blender's colours and the flight time taken from Blender. */
function blenderCards(sc, soft) {
  const b = blenderRef(sc), out = [];
  if (!b) return out;
  const first = state.scenes.indexOf(sc) === 0;
  if (b.lights) {
    const on = b.colors !== false;
    out.push(el("div", { class: "card blender-card" },
      el("div", { class: "card-head" }, el("h3", {}, "Colors from Blender"), switchBox(on, (v) => {
        b.colors = v;
        // ticked: the composer's looks step aside (they stay in the list, switch one on to put it on top)
        if (v) { sc.layers.forEach((l) => { l.enabled = false; }); (sc.groups || []).forEach((g) => { g.enabled = false; }); if (sc.transition) sc.transition.enabled = false; }
        else if (sc.transition) sc.transition.enabled = true;
        // without Blender's colours a scene needs a look of its own, and its flight in gets its look back
        if (!v && !onLooks(sc.layers).length) {
          if (sc.layers.length) sc.layers[0].enabled = true;
          else sc.layers.push(newLook("gradient", LIB.palettes[state.scenes.indexOf(sc) % LIB.palettes.length].colors, { direction: "b2t" }));
        }
        soft(true);
      })),
      el("div", { class: "note" }, on
        ? "This scene wears the colours it has in the Blender file, frame by frame" + (first ? "" : ", and so does the flight into it") + ". To change them, switch on a look below: it plays on top (Normal replaces Blender's colours, Screen or Lighten adds to them). Paint groups work the same way."
        : "Off: the scene wears only the looks of the composer. Tick it again and the colours of the Blender file are back.")));
  }
  if (!first && typeof b.travel === "number") {
    const fixed = sc.travel !== null && sc.travel !== undefined;
    out.push(el("div", { class: "card blender-card" },
      el("div", { class: "card-head" }, el("h3", {}, "Flight time from Blender"), switchBox(fixed, (v) => { sc.travel = v ? b.travel : null; soft(true); })),
      fixed ? numberRow("Flight into this shape", sc.travel, 1, Math.max(60, Math.ceil(b.travel * 2)), 0.5, (v, done) => { sc.travel = v; save(); if (done) renderTimeline(); }, "s") : null,
      el("div", { class: "note" }, fixed
        ? `In Blender this flight takes ${Math.round(b.travel * 100) / 100} s. Skybrush plans the flight inside that time; the export's flight check tells you if it is too short for the speed limits.`
        : `Off: Skybrush works out the fastest safe flight. In Blender it takes ${Math.round(b.travel * 100) / 100} s.`)));
  }
  return out;
}

/** Takeoff and Return + Land panels: the lights these parts have in the Blender file. */
function blenderSegmentCard(key, soft) {
  const show = blenderShowOf();
  if (!show) return null;
  const n = state.scenes.length, edge = key === "takeoff" ? state.scenes[0] : state.scenes[n - 1];
  const has = key === "takeoff" ? show.has_in : show.has_out, field = key === "takeoff" ? "takeoff" : "landing";
  const b = blenderRef(edge), inPlace = b && blenderColorsOn(edge) && b.index === (key === "takeoff" ? 0 : show.scenes - 1);
  if (!has) return null;
  if (!inPlace) {
    return el("div", { class: "card blender-card" }, el("div", { class: "card-head" }, el("h3", {}, "Colors from Blender")),
      el("div", { class: "note" }, key === "takeoff"
        ? "The takeoff lights of the Blender file play when the show starts with the first scene of that file, with its Blender colours on."
        : "The landing lights of the Blender file play when the show ends with the last scene of that file, with its Blender colours on."));
  }
  const on = show[field] !== false;
  const list = key === "takeoff" ? state.takeoff_layers : state.landing_layers;
  return el("div", { class: "card blender-card" },
    el("div", { class: "card-head" }, el("h3", {}, "Colors from Blender"), switchBox(on, (v) => {
      show[field] = v;
      if (!v && !onLooks(list).length && list.length) list[0].enabled = true;
      soft(true);
    })),
    el("div", { class: "note" }, on
      ? (key === "takeoff"
        ? "From lift-off to the first shape the drones wear the lights of the Blender file. The takeoff itself is the composer's own, so if it takes longer than in Blender the first moment of those lights is held, and if it is shorter their beginning is left out. Looks below play on top."
        : "From the last shape to the ground the drones wear the lights of the Blender file. The return is the composer's own: if it takes longer than in Blender the last moment of those lights is held. Looks below play on top.")
      : "Off: only the looks below play."));
}

/** Whether takeoff ("takeoff") or return and landing ("landing") wear the lights of the Blender file. */
function blenderSegmentOn(key) {
  const show = blenderShowOf();
  if (!show || !(key === "takeoff" ? show.has_in && show.takeoff !== false : show.has_out && show.landing !== false)) return false;
  const edge = key === "takeoff" ? state.scenes[0] : state.scenes[state.scenes.length - 1];
  return blenderColorsOn(edge) && edge.blender.index === (key === "takeoff" ? 0 : show.scenes - 1);
}

/** Puts an imported show on the timeline as it is in Blender. `show` is what the import (or /api/blender-show) returned. */
async function openBlenderShow(show, useColors) {
  if (!show || !show.scenes || !show.scenes.length) return toast("That file has no show to put on the timeline.");
  if (state.scenes.length && !confirm(`Put “${show.name}” on the timeline?\n\nIt replaces the show that is on the timeline now. Undo (Ctrl+Z) brings that one back; Save keeps it as a file.`)) return;
  if (typeof exitFlight === "function" && flight) exitFlight();
  await loadLibrary(show.drone_count);
  const p = newProject(show.drone_count);
  p.name = show.name;
  p.fps = show.fps;
  for (const key of ["venue", "fence", "report", "planner", "live_plan"]) if (state[key] !== undefined) p[key] = clone(state[key]);
  const pad = show.pad || {};
  if (pad.rows * pad.columns >= show.drone_count && pad.spacing >= 0.5) Object.assign(p.takeoff, { rows: pad.rows, columns: pad.columns, grid_spacing: pad.spacing });
  const prevState = state;
  state = p;                                   // newScene-style helpers read the project in the making
  const missing = [];
  p.scenes = [];
  show.scenes.forEach((s, k) => {
    const shape = shapesById[s.shape_id];
    if (!shape) { missing.push(s.name); return; }
    const lit = useColors && !!s.lights;
    p.scenes.push({
      uid: uid(), shape_id: shape.id, name: s.name,
      hold: s.hold, extra_transition: 0,
      travel: p.scenes.length && typeof s.travel === "number" ? s.travel : null,
      layers: [{ ...newLook("gradient", LIB.palettes[k % LIB.palettes.length].colors, { direction: "b2t" }), enabled: !lit }],
      reveal: null,
      // paint groups saved with the shape come along switched off, so that Blender's colours show
      groups: clone(shape.groups || []).map((g) => ({ ...g, uid: uid(), enabled: lit ? false : g.enabled })),
      anim: shape.animation ? { ...blankAnim(), useClip: true, clipMode: "once" } : null,      // the motion at the speed it has in Blender
      transition: { ...clone(p.transition_look), enabled: !lit },
      blender: { show: show.id, index: k, colors: useColors, lights: s.lights ? s.lights.file : null, frames: s.lights ? s.lights.frames : 0,
        fps: show.fps, shape: shape.id, travel: typeof s.travel === "number" ? s.travel : null },
    });
  });
  if (!p.scenes.length) { state = prevState; await loadLibrary(state.drone_count); return toast("The shapes of that show are not in the library. Import the .blend again."); }
  p.blender = { show: show.id, name: show.name, scenes: show.scenes.length, duration: show.duration,
    has_in: !!show.lead_in, has_out: !!show.lead_out, takeoff: useColors && !!show.lead_in, landing: useColors && !!show.lead_out };
  if (p.blender.takeoff) p.takeoff_layers.forEach((l) => { l.enabled = false; });
  if (p.blender.landing) p.landing_layers.forEach((l) => { l.enabled = false; });
  state = migrate(p);
  FORMS = null; selSet.clear();
  selected = state.scenes[0].uid;
  $("showName").value = state.name;
  fillCounts(); renderLibrary(); renderShowTab(); refresh();
  toast(`“${show.name}” is on the timeline: ${state.scenes.length} scenes` + (useColors ? " with their Blender colours" : "") + (missing.length ? `. Not found in the library: ${missing.join(", ")}` : "."), true);
}

/** Tick all scenes at once (Show settings). */
function blenderShowCard(soft) {
  const show = blenderShowOf();
  if (!show) return null;
  const mine = state.scenes.filter((s) => blenderRef(s) && s.blender.lights), on = mine.filter(blenderColorsOn).length;
  const setAll = (v) => {
    for (const sc of mine) {
      sc.blender.colors = v;
      if (v) { sc.layers.forEach((l) => { l.enabled = false; }); (sc.groups || []).forEach((g) => { g.enabled = false; }); if (sc.transition) sc.transition.enabled = false; }
      else {
        if (!onLooks(sc.layers).length && sc.layers.length) sc.layers[0].enabled = true;
        if (sc.transition) sc.transition.enabled = true;
      }
    }
    if (show.has_in) { show.takeoff = v; state.takeoff_layers.forEach((l, i) => { l.enabled = v ? false : i === 0 || l.enabled; }); }
    if (show.has_out) { show.landing = v; state.landing_layers.forEach((l, i) => { l.enabled = v ? false : i === 0 || l.enabled; }); }
    soft(true); renderShowTab();
  };
  return el("div", { class: "card blender-card" },
    el("div", { class: "card-head" }, el("h3", {}, "Imported from Blender"), el("span", { class: "muted" }, `${on} of ${mine.length} scenes`)),
    el("div", { class: "note" }, `“${show.name}”: ${on} of ${mine.length} scenes wear the colours of the Blender file. Each scene has its own tick in its panel; these buttons set all of them, with the takeoff and landing lights.`),
    el("div", { class: "actions" },
      el("button", { class: "btn tiny", title: "Every scene, the flights between them, takeoff and landing wear Blender's colours; the composer's looks are switched off", onclick: () => setAll(true) }, "All colors from Blender"),
      el("button", { class: "btn tiny", title: "Every scene wears the composer's looks instead", onclick: () => setAll(false) }, "All composer looks")));
}
