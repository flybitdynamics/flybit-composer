/* Flybit Composer - the venue and the client's review.
   Venue: a photo taken from where the audience will stand (and, if wanted, a
   map of the site) is lined up with the show, so the flight preview shows the
   show in the real place. Review: an exported show is frozen into a link the
   client opens to watch it, comment on moments of it and approve it. */
"use strict";

/* ---------------------------------------------------------------- venue */

const VENUE_DEFAULT = { photo: null, map: null, fov: 66, horizon: 0.6, distance: 150, side: 0, eye: 1.6, pan: 0, night: 0.7, guides: false, map_width: 300, map_rot: 0, map_x: 0, map_y: 0, backdrop: null, envs: null, site: null, map_credit: "" };
const LENSES = [["Phone, main camera", 66], ["Phone, wide (0.5×)", 104], ["Phone, zoom (2×)", 36], ["Camera 24 mm", 74], ["Camera 35 mm", 54], ["Camera 50 mm", 40]];
const venueOf = () => (state.venue = { ...VENUE_DEFAULT, ...(state.venue || {}) });
const VENUE_IMG = { photo: null, map: null, files: {}, seen: null };

const loadPicture = (src) => new Promise((done) => { const img = new Image(); img.onload = () => done(img); img.onerror = () => done(null); img.src = src; });

/** Brings the pictures of the venue in line with the show's settings and hands them to the flight view. */
async function syncVenue() {
  const v = state.venue || {};
  for (const kind of ["photo", "map"]) {
    if ((v[kind] || null) === (VENUE_IMG.files[kind] || null)) continue;
    VENUE_IMG.files[kind] = v[kind] || null;
    VENUE_IMG[kind] = v[kind] ? await loadPicture(`/api/venue/${encodeURIComponent(v[kind])}`) : null;
  }
  VENUE_IMG.seen = state.venue || null;
  VENUE_IMG.sample = sampleKey(v);
  if (!SKY.ok) return;
  // an environment sample stands in for the photo: a painted night scene with its own "lens"
  const sample = v.backdrop && ENV.has(v.backdrop) ? ENV.make(v.backdrop) : null, photo = sample || VENUE_IMG.photo;
  SKY.setVenue(photo || VENUE_IMG.map ? (sample ? ENV.camera(state.venue) : state.venue) : null, photo, VENUE_IMG.map);
  const option = $("flightCam").querySelector('option[value="venue"]');
  if (option) option.hidden = !SKY.hasVenue();
  if (flight && !SKY.hasVenue() && $("flightCam").value === "venue") $("flightCam").value = "audience";
}

/** Called every frame of the flight preview: notices a venue changed by undo, redo or opening a project. */
function venueFrame() {
  const v = state.venue || null;
  if (v !== VENUE_IMG.seen || sampleKey(v || {}) !== VENUE_IMG.sample || (v && ((v.photo || null) !== (VENUE_IMG.files.photo || null) || (v.map || null) !== (VENUE_IMG.files.map || null)))) { VENUE_IMG.seen = v; syncVenue(); }
}

const sampleKey = (v) => (v.backdrop ? [v.backdrop, v.distance, v.side, v.eye].join("|") : "");

/** Coordinates as Google Maps gives them: "23.0225, 72.5714", a maps link, or degrees-minutes-seconds. */
function parseCoords(text) {
  const t = String(text || "").trim();
  if (!t) return null;
  const r6 = (x) => Math.round(x * 1e6) / 1e6, ok = (lat, lng) => (isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat: r6(lat), lng: r6(lng) } : null);
  let m = t.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/) || t.match(/[?&](?:q|query|ll|destination|center)=(?:loc:)?(-?\d+(?:\.\d+)?)(?:,|%2C)\s*(-?\d+(?:\.\d+)?)/i) || t.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  if (m) return ok(parseFloat(m[1]), parseFloat(m[2]));
  const dms = [...t.matchAll(/(\d+(?:\.\d+)?)\s*°\s*(?:(\d+(?:\.\d+)?)\s*['′]\s*)?(?:(\d+(?:\.\d+)?)\s*["″]\s*)?([NSEW])/gi)];
  if (dms.length === 2) {
    const val = (d) => (parseFloat(d[1]) + (parseFloat(d[2]) || 0) / 60 + (parseFloat(d[3]) || 0) / 3600) * (/[SW]/i.test(d[4]) ? -1 : 1);
    const lat = dms.find((d) => /[NS]/i.test(d[4])), lng = dms.find((d) => /[EW]/i.test(d[4]));
    return lat && lng ? ok(val(lat), val(lng)) : null;
  }
  if (/^https?:/i.test(t)) return null;
  m = t.match(/^\(?\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*\)?$/);
  return m ? ok(parseFloat(m[1]), parseFloat(m[2])) : null;
}

/** Metres and compass direction (degrees clockwise from north) from one place to another. */
function metresBetween(a, b) {
  const rad = Math.PI / 180, R = 6371008.8, dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  const y = Math.sin(dLng) * Math.cos(b.lat * rad), x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos(dLng);
  return { distance: 2 * R * Math.asin(Math.sqrt(h)), bearing: (Math.atan2(y, x) / rad + 360) % 360 };
}

/** The exact place of the show: its satellite picture goes on the ground of the preview, turned the way the audience looks. */
async function placeSite(padText, audienceText) {
  const v = venueOf(), pad = parseCoords(padText), aud = audienceText.trim() ? parseCoords(audienceText) : null;
  if (!pad) throw new Error(/goo\.gl|maps\.app/i.test(padText) ? "Short Google Maps links hide the coordinates. In Google Maps, right-click the spot and click the two numbers at the top to copy them." : "Enter the coordinates of the launch pad as Google Maps gives them, like 23.0225, 72.5714.");
  if (audienceText.trim() && !aud) throw new Error("The audience coordinates could not be read. Use the same form, like 23.0214, 72.5709, or leave the box empty.");
  const leg = aud ? metresBetween(aud, pad) : null;
  if (leg && (leg.distance < 20 || leg.distance > 2000)) throw new Error(`Those two places are ${Math.round(leg.distance)} m apart: the audience should be 20 to 2000 m from the launch pad.`);
  const size = Math.max(700, leg ? Math.ceil(leg.distance * 2.6 / 50) * 50 : 0);
  const got = await api("/api/site-map", { lat: pad.lat, lng: pad.lng, size });
  Object.assign(v, { site: { lat: pad.lat, lng: pad.lng, ...(aud ? { alat: aud.lat, alng: aud.lng } : {}) }, map: got.file, map_width: got.width, map_x: 0, map_y: 0, map_credit: got.credit });
  if (leg) { v.distance = Math.round(leg.distance); v.side = 0; v.map_rot = Math.round(((leg.bearing + 540) % 360 - 180) * 10) / 10; }
  save(); await syncVenue();
  return leg;
}

async function uploadVenuePicture(file) {
  if (!/\.(jpe?g|png|webp)$/i.test(file.name)) throw new Error("Use a JPG, PNG or WebP picture.");
  const res = await fetch(`/api/venue?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error || "The picture could not be stored.");
  return data.file;
}

function pickPicture(onFile) {
  const input = el("input", { type: "file", accept: ".jpg,.jpeg,.png,.webp,image/*" });
  input.onchange = async () => { if (!input.files[0]) return; try { onFile(await uploadVenuePicture(input.files[0])); } catch (e) { toast(e.message); } };
  input.click();
}

/** Where a point of the show lands on the venue photo (photo pixels), or null behind the camera. */
function venueProjector(v, pw, ph) {
  const fpx = (pw / 2) / Math.tan(v.fov * Math.PI / 360), pitch = Math.atan((v.horizon - 0.5) * ph / fpx), yaw = -v.pan * Math.PI / 180;
  const f = [Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch)];
  const rl = Math.hypot(f[0], f[1]) || 1, r = [f[1] / rl, -f[0] / rl, 0];
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const eye = [-v.distance, -v.side, v.eye];
  return (x, y, z) => {
    const d = [x - eye[0], y - eye[1], z - eye[2]], cz = d[0] * f[0] + d[1] * f[1] + d[2] * f[2];
    if (cz < 0.5) return null;
    return [pw / 2 + fpx * (d[0] * r[0] + d[1] * r[1] + d[2] * r[2]) / cz, ph / 2 - fpx * (d[0] * u[0] + d[1] * u[1] + d[2] * u[2]) / cz];
  };
}

/** Lining the photo up: drag the horizon, set the distance and the lens; the space the show fills is drawn to scale. */
function lineUpDialog() {
  const v = venueOf(), img = VENUE_IMG.photo;
  if (!img) return toast("Choose a photo of the venue first.");
  const canvas = el("canvas", { class: "lineup" }), c2 = canvas.getContext("2d");
  const pw = img.naturalWidth, ph = img.naturalHeight, ext = showExtent(), pad = state.takeoff;
  // the space the planned flight really fills, when Skybrush has planned it; the shapes' own size before that
  const planned = currentReport() || (lastJob && lastJob.report), env = planned && planned.check && planned.check.envelope;
  const top = Math.max(env ? env.hi[2] : ext.z, 20), half = Math.max(env ? Math.max(-env.lo[1], env.hi[1]) : ext.y, 10), padX = (pad.rows - 1) * pad.grid_spacing / 2 + 2, padY = (pad.columns - 1) * pad.grid_spacing / 2 + 2;
  const draw = () => {
    const w = canvas.clientWidth || 900, h = Math.round(w * ph / pw), dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); canvas.style.height = h + "px";
    const k = canvas.width / pw, proj = venueProjector(v, pw, ph);
    c2.setTransform(1, 0, 0, 1, 0, 0);
    c2.drawImage(img, 0, 0, canvas.width, canvas.height);
    c2.fillStyle = `rgba(4,8,20,${0.55 * v.night})`; c2.fillRect(0, 0, canvas.width, canvas.height);
    const path = (pts, close) => { c2.beginPath(); let pen = false; for (const p of pts) { const q = proj(...p); if (!q) { pen = false; continue; } if (pen) c2.lineTo(q[0] * k, q[1] * k); else c2.moveTo(q[0] * k, q[1] * k); pen = true; } if (close) c2.closePath(); c2.stroke(); };
    c2.lineWidth = 1.5 * dpr;
    // the launch pad on the ground
    c2.strokeStyle = "#ffc247"; path([[-padX, -padY, 0], [padX, -padY, 0], [padX, padY, 0], [-padX, padY, 0]], true);
    // the space the show fills, seen from the front, with a mark every 20 m
    c2.strokeStyle = "rgba(0,200,255,0.95)"; path([[0, -half, 0], [0, -half, top], [0, half, top], [0, half, 0]], false);
    c2.fillStyle = "#bfefff"; c2.font = `${12 * dpr}px Segoe UI, sans-serif`;
    for (let z = 20; z <= top; z += 20) { path([[0, -half, z], [0, -half + Math.min(6, half / 3), z]], false); const q = proj(0, -half, z); if (q) c2.fillText(`${z} m`, q[0] * k + 6 * dpr, q[1] * k - 4 * dpr); }
    const head = proj(0, 0, top);
    if (head && head[1] < 0) { c2.textAlign = "center"; c2.fillText(`the show rises ${Math.round(top)} m, above this photo: the preview continues the sky and looks up`, canvas.width / 2, 18 * dpr); c2.textAlign = "left"; }
    else if (head) { c2.textAlign = "center"; c2.fillText(`the show: ${Math.round(half * 2)} m wide, ${Math.round(top)} m high`, head[0] * k, head[1] * k - 8 * dpr); c2.textAlign = "left"; }
    // the horizon handle
    const hy = v.horizon * canvas.height;
    c2.strokeStyle = "#ff8a1f"; c2.setLineDash([10 * dpr, 6 * dpr]); c2.beginPath(); c2.moveTo(0, hy); c2.lineTo(canvas.width, hy); c2.stroke(); c2.setLineDash([]);
    c2.fillStyle = "#ff8a1f"; c2.font = `600 ${12 * dpr}px Segoe UI, sans-serif`; c2.fillText("↕ horizon: drag onto the far edge of the ground", 12 * dpr, hy - 7 * dpr);
  };
  let dragging = false;
  const move = (e) => { const box = canvas.getBoundingClientRect(); v.horizon = Math.max(0.05, Math.min(0.95, (e.clientY - box.top) / box.height)); draw(); };
  canvas.onpointerdown = (e) => { dragging = true; canvas.setPointerCapture(e.pointerId); move(e); };
  canvas.onpointermove = (e) => { if (dragging) move(e); };
  canvas.onpointerup = canvas.onpointercancel = () => { if (dragging) { dragging = false; save(); } };
  const slide = (label, key, min, max, step, unit) => numberRow(label, v[key], min, max, step, (val, done) => { v[key] = val; draw(); if (done) save(); }, unit);
  const lens = el("select", { onchange: () => { v.fov = parseFloat(lens.value); save(); lineUpDialog(); } },
    ...LENSES.map(([name, deg]) => el("option", { value: deg, selected: Math.abs(deg - v.fov) < 0.6 }, name)),
    LENSES.some(([, deg]) => Math.abs(deg - v.fov) < 0.6) ? null : el("option", { value: v.fov, selected: true }, `Custom, ${v.fov}° wide`));
  showModal(
    el("h1", {}, "Line up the venue photo"),
    el("div", { class: "muted" }, "Three things place the show in the photo exactly: where the horizon is, how far the launch pad is from where the photo was taken, and the lens. The blue frame is the space your show fills, to scale; the yellow outline is the launch pad on the ground."),
    canvas,
    el("div", { class: "lineup-grid" },
      el("div", {},
        slide("Distance to launch pad", "distance", 20, 800, 5, " m"),
        slide("Launch pad is left / right", "pan", -40, 40, 0.5, "°"),
        slide("Camera height", "eye", 1, 40, 0.1, " m")),
      el("div", {},
        el("div", { class: "row two" }, el("label", {}, "Photo taken with"), lens),
        slide("Lens, field of view", "fov", 20, 120, 1, "°"),
        slide("Turn the photo into night", "night", 0, 1, 0.05, ""))),
    el("div", { class: "note" }, "Tip: measure the distance on a map, from the audience to the middle of the launch pad. A person standing at the pad should look about as tall as the 1.8 m they are: if the frame looks too big or too small, the lens setting is the one to change."),
    el("div", { class: "actions" },
      lastJob ? el("button", { class: "btn", onclick: () => { hideModal(); showAtVenue(); } }, "See the exported show here") : null,
      el("button", { class: "btn primary", onclick: () => { save(); hideModal(); renderShowTab(); } }, "Done")));
  $("modalCard").classList.add("wide");
  requestAnimationFrame(draw);
}

/** Opens the flight preview with the camera standing where the venue photo was taken. */
async function showAtVenue() {
  if (!lastJob) return toast("Export the show once: the venue view plays the flight exactly as Skybrush planned it.");
  if (!flight) await enterFlight();
  await syncVenue();
  if (flight && SKY.ok && SKY.hasVenue()) { SKY.preset("venue"); $("flightCam").value = "venue"; }
}

function venueCard() {
  const v = venueOf(), card = el("div", { class: "card" });
  const thumb = (kind) => v[kind] ? el("img", { class: "venue-thumb", src: `/api/venue/${encodeURIComponent(v[kind])}`, alt: "" }) : el("div", { class: "venue-thumb empty" }, kind === "photo" ? "no photo" : "no map");
  const choose = (kind) => pickPicture(async (file) => { v[kind] = file; save(); await syncVenue(); draw(); if (kind === "photo") lineUpDialog(); });
  const clear = (kind) => { v[kind] = null; if (kind === "map") { v.site = null; v.map_credit = ""; } save(); syncVenue(); draw(); };
  const offered = () => (Array.isArray(v.envs) ? v.envs : ENV.ids);
  const tile = (e) => {
    const box = el("input", { type: "checkbox", title: "Offer this environment to your client in the review link" });
    box.checked = offered().includes(e.id);
    box.onclick = (ev) => ev.stopPropagation();
    box.onchange = () => { v.envs = ENV.ids.filter((id) => (id === e.id ? box.checked : offered().includes(id))); save(); };
    return el("div", { class: "env-tile" + (v.backdrop === e.id ? " on" : ""), title: "Click to see your show here",
      onclick: async () => { v.backdrop = v.backdrop === e.id ? null : e.id; save(); await syncVenue(); draw(); if (flight && SKY.hasVenue()) { SKY.preset("venue"); $("flightCam").value = "venue"; } } },
      ENV.thumb(e.id), el("div", { class: "env-name" }, el("span", {}, e.name), box));
  };
  const padBox = el("input", { type: "text", placeholder: "Launch pad: 23.0225, 72.5714 or a Google Maps link", value: v.site ? `${v.site.lat}, ${v.site.lng}` : "" });
  const audBox = el("input", { type: "text", placeholder: "Audience (optional): 23.0214, 72.5709", value: v.site && v.site.alat !== undefined ? `${v.site.alat}, ${v.site.alng}` : "" });
  const locate = async (e) => {
    e.target.disabled = true; e.target.textContent = "Getting the satellite view…";
    try {
      const leg = await placeSite(padBox.value, audBox.value);
      toast(leg ? `Placed: the audience is ${Math.round(leg.distance)} m from the launch pad.` : "Placed. Turn the map until the audience side is at the bottom, seen from above.", true);
    } catch (err) { toast(err.message); }
    draw();
  };
  const draw = () => card.replaceChildren(
    el("div", { class: "card-head" }, el("h3", {}, "Venue preview")),
    el("div", { class: "note" }, "Show your client the show at the real place. Take a photo from where the audience will stand, looking at the launch pad, and line it up once."),
    el("div", { class: "venue-row" }, thumb("photo"),
      el("div", { class: "venue-side" }, el("b", {}, "Photo from the audience"),
        el("div", { class: "chips" },
          el("button", { class: "btn tiny", onclick: () => choose("photo") }, v.photo ? "Change" : "Choose photo…"),
          v.photo ? el("button", { class: "btn tiny accent", onclick: lineUpDialog }, "Line up") : null,
          v.photo ? el("button", { class: "btn tiny", onclick: () => clear("photo") }, "Remove") : null))),
    v.photo ? el("div", { class: "note" }, `Launch pad ${v.distance} m away · lens ${v.fov}° · horizon at ${Math.round(v.horizon * 100)}% of the photo.`) : null,
    v.photo ? el("div", { class: "row" }, el("label", {}, "Guides in the preview"), switchBox(!!v.guides, (on) => { v.guides = on; save(); })) : null,
    el("div", { class: "venue-row" }, thumb("map"),
      el("div", { class: "venue-side" }, el("b", {}, "Map of the site"),
        el("div", { class: "chips" },
          el("button", { class: "btn tiny", onclick: () => choose("map") }, v.map ? "Change" : "Choose map…"),
          v.map ? el("button", { class: "btn tiny", onclick: () => clear("map") }, "Remove") : null))),
    ...(v.map ? [
      numberRow("Map is this wide", v.map_width, 50, 2000, 10, (val) => { v.map_width = val; save(); }, " m"),
      numberRow("Turn the map", v.map_rot, -180, 180, 1, (val) => { v.map_rot = val; save(); }, "°"),
      numberRow("Move forward", v.map_x, -500, 500, 1, (val) => { v.map_x = val; save(); }, " m"),
      numberRow("Move right", v.map_y, -500, 500, 1, (val) => { v.map_y = val; save(); }, " m"),
      el("div", { class: "note" }, "The map lies on the ground of the flight preview, to scale (a satellite screenshot works well). Measure its width on the map itself. Watch it with the camera “From above” while you set it."),
    ] : []),
    el("b", {}, "Exact location"),
    el("div", { class: "note" }, "In Google Maps, right-click the middle of the launch pad and click the two numbers to copy them, then paste them here. Add the spot where the audience stands and the distance and the direction are set for you. The satellite picture is downloaded once and kept on this computer."),
    el("div", { class: "site-form" }, padBox, audBox,
      el("div", { class: "chips" }, el("button", { class: "btn tiny accent", onclick: locate }, v.site ? "Update the satellite view" : "Get the satellite view"),
        v.site ? el("a", { class: "btn tiny", href: `https://www.google.com/maps?q=${v.site.lat},${v.site.lng}`, target: "_blank", rel: "noopener" }, "Open in Google Maps") : null)),
    v.site ? el("div", { class: "note" }, `Launch pad at ${v.site.lat.toFixed(5)}, ${v.site.lng.toFixed(5)}` + (v.site.alat !== undefined ? ` · audience ${v.distance} m away` : "") + (v.map_credit ? ` · ${v.map_credit}` : "")) : null,
    el("b", {}, "Environment samples"),
    el("div", { class: "note" }, "Ready-made night scenes. Click one to see your show in it; tick the ones your client may switch between in the review link."),
    el("div", { class: "env-grid" }, ENV.list.map(tile)),
    v.photo ? null : numberRow("Audience stands this far away", v.distance, 20, 800, 5, (val, done) => { v.distance = val; if (done) save(); }, " m"),
    el("div", { class: "chips" },
      el("button", { class: "btn tiny", disabled: !lastJob || !(v.photo || v.map || v.backdrop) ? "" : null, title: lastJob ? "" : "Export the show first", onclick: showAtVenue }, "See the show at the venue"),
      el("button", { class: "btn tiny", onclick: reviewDialog }, "Share with the client…")));
  draw();
  return card;
}

/* ---------------------------------------------------------------- client review */

const REVIEWS = { shares: [], network: { on: false }, timer: null, loaded: false };

async function loadShares(quiet = true) {
  try {
    const data = await api("/api/shares");
    REVIEWS.shares = data.shares; REVIEWS.network = data.network; REVIEWS.loaded = true;
  } catch (e) { if (!quiet) toast(e.message); }
  reviewBadge();
  if (!REVIEWS.timer) REVIEWS.timer = setInterval(() => { if (!document.hidden && REVIEWS.shares.length) loadShares().then(() => { if (REVIEWS.open) REVIEWS.open(); }); }, 20000);
}

function reviewBadge() {
  const button = $("btnReview");
  if (!button) return;
  const unread = REVIEWS.shares.reduce((n, s) => n + s.unread, 0), approved = REVIEWS.shares.some((s) => s.status === "approved");
  button.replaceChildren("Client review", unread ? el("span", { class: "count-badge" }, String(unread)) : approved ? el("span", { class: "count-badge ok" }, "✓") : "");
  button.title = unread ? `${unread} new comment${unread === 1 ? "" : "s"} from your client` : "Send the exported show to your client: they watch it, comment and approve";
}

const shareLink = (s) => s.links.public || s.links.network || s.links.local;

function copyText(text) {
  const done = () => toast("Link copied.", true);
  if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(done, () => toast(text));
  const area = el("textarea", {}); area.value = text; document.body.append(area); area.select();
  try { document.execCommand("copy"); done(); } catch (e) { toast(text); }
  area.remove();
}

/** The sound of the show as the review page plays it: every audible clip with its place and level. */
function shareAudio() {
  const solo = tracks().some((tr) => tr.solo), out = [];
  for (const tr of tracks()) {
    if (tr.mute || (solo && !tr.solo)) continue;
    for (const c of tr.clips) if (SOUNDS[c.file]) out.push({ file: c.file, start: c.start, in: c.in || 0, len: clipLen(c), level: (c.gain ?? 1) * (tr.vol ?? 1), fadeIn: c.fadeIn || 0, fadeOut: c.fadeOut || 0 });
  }
  return out;
}

async function createShare(note) {
  const check = lastJob.report.check, area = check && check.fence;
  const share = await api("/api/share", {
    job: lastJob.id, preview: lastJob.report.files.preview, name: state.name || "Drone show", drones: state.drone_count, duration: check.duration,
    info: state.report_info || {}, venue: state.venue || {}, audio: shareAudio(), note,
    fence: area ? [-area.depth / 2, -area.width / 2, area.depth / 2, area.width / 2] : null });
  await loadShares();
  return share;
}

function shareCard(s, redraw) {
  const stamp = (at) => new Date(at * 1000).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const status = s.status === "approved" ? el("span", { class: "pill ok" }, `Approved by ${s.decided_by}`) : s.status === "changes" ? el("span", { class: "pill warn" }, `Changes asked by ${s.decided_by}`)
    : el("span", { class: "pill" }, s.views ? "Opened, waiting" : "Not opened yet");
  const reply = el("input", { type: "text", placeholder: "Answer your client…", maxlength: 1500 });
  const send = async () => {
    if (!reply.value.trim()) return;
    try { await api("/api/share/reply", { token: s.token, name: (state.report_info || {}).prepared_by || "Studio", text: reply.value }); await loadShares(); redraw(); } catch (e) { toast(e.message); }
  };
  reply.onkeydown = (e) => { if (e.key === "Enter") send(); };
  const linkRow = (label, url, hint) => url ? el("div", { class: "link-row" }, el("span", { class: "muted" }, label), el("input", { type: "text", readonly: "", value: url, title: hint, onfocus: (e) => e.target.select() }),
    el("button", { class: "btn tiny", onclick: () => copyText(url) }, "Copy"), el("a", { class: "btn tiny", href: url, target: "_blank", rel: "noopener" }, "Open")) : null;
  return el("div", { class: "share-card" + (s.unread ? " unread" : "") },
    el("div", { class: "share-head" }, el("b", {}, s.name), status, el("span", { class: "muted" }, `${s.drones} drones · ${fmt(s.duration)} · made ${stamp(s.created)}` + (s.views ? ` · opened ${s.views}×` : "")),
      el("button", { class: "btn tiny", style: "margin-left:auto", title: "Delete this link: it stops working for the client and its comments are removed", onclick: async () => {
        if (!confirm(`Delete the review link of “${s.name}”? It stops working for your client and its ${s.comments.length} comment(s) are removed. This cannot be undone.`)) return;
        try { await api("/api/share/delete", { token: s.token }); await loadShares(); redraw(); } catch (e) { toast(e.message); } } }, "Delete")),
    linkRow("Internet", s.links.public, "Through your public address"),
    linkRow("This network", s.links.network, "For phones and computers on the same Wi-Fi or office network"),
    linkRow("This computer", s.links.local, "Works in a browser on this computer only"),
    s.comments.length ? el("div", { class: "share-thread" }, s.comments.map((c) => el("div", { class: `msg ${c.who} ${c.kind}` },
      el("b", {}, c.name), c.who === "studio" ? el("span", { class: "muted" }, " (you)") : null, el("span", { class: "muted" }, " · " + stamp(c.at)),
      c.t !== undefined ? el("button", { class: "btn tiny time", title: "Jump to this moment in the flight preview", onclick: async () => { hideModal(); if (!flight && lastJob && lastJob.id === s.job) await enterFlight(); if (flight) { flight.t = Math.min(c.t, flight.duration - 0.1); playing = false; $("btnPlay").textContent = "Play"; stopAudio(); } else toast("Open the flight preview of that export to jump there."); } }, fmt(c.t)) : null,
      el("div", {}, c.text)))) : el("div", { class: "muted" }, "No comments yet."),
    el("div", { class: "link-row" }, reply, el("button", { class: "btn tiny", onclick: send }, "Send")));
}

async function reviewDialog() {
  await loadShares(false);
  const redraw = () => {
    const net = REVIEWS.network, fresh = lastJob && lastJob.report && lastJob.report.files && lastJob.report.files.preview;
    const changed = fresh && lastJob.planKey && lastJob.planKey !== planKey();
    const note = el("textarea", { rows: 2, maxlength: 400, placeholder: "A note for your client, shown under the show (optional)" });
    const publicUrl = el("input", { type: "text", value: net.public_url || "", placeholder: "https://review.yourcompany.com (optional)" });
    publicUrl.onchange = async () => { try { const d = await api("/api/share/network", { public_url: publicUrl.value }); REVIEWS.network = d.network; REVIEWS.shares = d.shares; redraw(); } catch (e) { toast(e.message); } };
    const v = state.venue || {};
    showModal(
      el("h1", {}, "Client review"),
      el("div", { class: "muted" }, "Your client opens a link, watches the show as it was exported (at the venue, with the music), leaves comments at moments of the show and approves it. Nothing else of the composer can be reached through the link."),
      el("div", { class: "card" },
        el("div", { class: "card-head" }, el("h3", {}, "New review link")),
        fresh ? el("div", { class: "note" }, `Shares the export “${lastJob.report.files.preview.replace("_preview.json", "")}”` + ` · venue photo: ${v.photo ? "yes" : "no"} · environments: ${(Array.isArray(v.envs) ? v.envs : ENV.ids).length} · exact location: ${v.site ? "yes" : "no"} · music: ${shareAudio().length ? "yes" : "no"}.`
          + (changed ? " You changed the show after this export: export again if the client should see the changes." : ""))
          : el("div", { class: "note" }, "Export the show first. The client sees the flight exactly as Skybrush planned it, so a link is made from an export."),
        fresh ? note : null,
        fresh ? el("div", { class: "actions" }, el("button", { class: "btn primary", onclick: async (e) => {
          e.target.disabled = true;
          try { const s = await createShare(note.value); redraw(); copyText(s.links.public || s.links.network || s.links.local); } catch (err) { toast(err.message); e.target.disabled = false; } } }, "Create link")) : null),
      el("div", { class: "card" },
        el("div", { class: "card-head" }, el("h3", {}, "Who can open the links"), switchBox(!!net.on, async (on) => {
          try { const d = await api("/api/share/network", { on }); REVIEWS.network = d.network; REVIEWS.shares = d.shares; if (d.network.error) toast(d.network.error); } catch (e) { toast(e.message); }
          redraw(); })),
        el("div", { class: "note" }, net.on
          ? `On: phones and computers on your network can open review links at ${net.address || "this computer"}:${net.port}. Only the review pages are served there. Windows may ask once to allow Python through the firewall. This computer must stay on with the composer running.`
          : "Off: links open on this computer only. Switch on to let other devices on your Wi-Fi or office network open them. Only the review pages are served to them, never the composer."),
        el("div", { class: "row two" }, el("label", { title: "If this computer is reachable from the internet under an address (a tunnel or your own domain pointing to the review port), enter it and links are made with it." }, "Public address"), publicUrl),
        el("div", { class: "note" }, `For clients outside your network the review port (${net.port || "the composer's port + 1"}) has to be reachable from the internet: through a tunnel service or your own domain. Enter that address here and every link uses it.`)),
      REVIEWS.shares.length ? el("div", { class: "share-list" }, REVIEWS.shares.map((s) => shareCard(s, redraw))) : el("div", { class: "muted" }, "No review links yet."),
      el("div", { class: "actions" }, el("button", { class: "btn primary", onclick: () => { REVIEWS.open = null; hideModal(); } }, "Close")));
    $("modalCard").classList.add("wide");
  };
  redraw();
  // what the client wrote has now been seen
  for (const s of REVIEWS.shares.filter((x) => x.unread)) { try { await api("/api/share/seen", { token: s.token }); } catch (e) { /* next time */ } }
  REVIEWS.open = () => { if (!$("modal").hidden && $("modalCard").querySelector(".share-list, .share-card") && document.activeElement.tagName !== "INPUT" && document.activeElement.tagName !== "TEXTAREA") redraw(); };
  loadShares();
}
