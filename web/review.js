/* Flybit Composer - the client's review page.
   Plays the exported show (the same night scene the studio sees), over the
   photo of the venue when there is one, with the music; the client comments
   on moments of the show and approves it or asks for changes. */
"use strict";

(() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, attrs = {}, ...kids) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === "class") node.className = v; else if (k.startsWith("on")) node[k] = v; else node.setAttribute(k, v); }
    node.append(...kids.filter((k) => k !== null && k !== undefined));
    return node;
  };
  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const BASE = location.pathname.replace(/\/+$/, "");
  const remember = (key, value) => { try { if (value === undefined) return localStorage.getItem(key) || ""; localStorage.setItem(key, value); } catch (e) { /* private window */ } return ""; };

  let info = null, flight = null, playing = false, lastTick = 0, parts = [];

  function toast(message, ok = false) {
    const t = $("toast");
    t.className = "toast" + (ok ? " ok" : ""); t.textContent = message; t.hidden = false;
    clearTimeout(toast.timer); toast.timer = setTimeout(() => (t.hidden = true), 5000);
  }

  async function call(path, body) {
    const res = await fetch(BASE + path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
    const data = await res.json().catch(() => ({ error: "No answer from the studio's computer." }));
    if (!res.ok || data.error) throw new Error(data.error || "Request failed");
    return data;
  }

  const picture = (src) => new Promise((done) => { const img = new Image(); img.onload = () => done(img); img.onerror = () => done(null); img.src = src; });

  /* ---------------------------------------------------------------- music */

  const sound = { ctx: null, buffers: {}, voices: [], anchor: null, loading: null };

  function loadMusic() {
    if (!info.audio.length) return Promise.resolve();
    if (sound.loading) return sound.loading;
    sound.ctx = sound.ctx || new (window.AudioContext || window.webkitAudioContext)();
    const files = [...new Set(info.audio.map((c) => c.file))];
    sound.loading = Promise.all(files.map(async (file) => {
      try {
        const raw = await (await fetch(`${BASE}/audio/${file}`)).arrayBuffer();
        sound.buffers[file] = await sound.ctx.decodeAudioData(raw);
      } catch (e) { /* this track stays silent */ }
    }));
    return sound.loading;
  }

  function stopMusic() {
    for (const v of sound.voices) { try { v.stop(); } catch (e) { /* already stopped */ } }
    sound.voices = []; sound.anchor = null;
  }

  /** Starts every clip so that show time T is heard right now. */
  function playMusicFrom(T) {
    stopMusic();
    const ctx = sound.ctx;
    if (!ctx || !info.audio.length) return;
    if (ctx.state === "suspended") ctx.resume();
    const now = ctx.currentTime + 0.04;
    for (const c of info.audio) {
      const buffer = sound.buffers[c.file];
      if (!buffer) continue;
      const total = c.len || Math.max(0.05, buffer.duration - c.in), end = c.start + total;
      if (end <= T) continue;
      const into = Math.max(0, T - c.start), when = now + Math.max(0, c.start - T), len = total - into, level = c.level || 1;
      const src = ctx.createBufferSource(), gain = ctx.createGain();
      src.buffer = buffer;
      gain.gain.setValueAtTime(c.fadeIn > 0 ? level * Math.min(1, into / c.fadeIn) : level, when);
      if (c.fadeIn > into) gain.gain.linearRampToValueAtTime(level, when + (c.fadeIn - into));
      if (c.fadeOut > 0) { const fo = when + Math.max(0, len - c.fadeOut); gain.gain.setValueAtTime(level, Math.max(fo, when + Math.max(0, c.fadeIn - into))); gain.gain.linearRampToValueAtTime(0, when + len); }
      src.connect(gain); gain.connect(ctx.destination);
      src.start(when, c.in + into, len);
      sound.voices.push(src);
    }
    sound.anchor = now - T;
  }

  /* ---------------------------------------------------------------- transport */

  function setPlaying(on) {
    playing = on;
    $("play").innerHTML = on ? "&#10074;&#10074;" : "&#9654;";
    $("bigPlay").hidden = on || !flight;
    if (!on) return stopMusic();
    if (flight.t >= flight.duration - 0.1) flight.t = 0;
    if (info.audio.length) loadMusic().then(() => { if (playing) playMusicFrom(flight.t); });
  }

  function seek(t) {
    flight.t = Math.max(0, Math.min(flight.duration - 0.01, t));
    if (playing && sound.anchor !== null) playMusicFrom(flight.t);
    paint();
  }

  function paint() {
    $("scrub").value = Math.round((flight.t / flight.duration) * 1000);
    const part = parts.filter((p) => p.start <= flight.t + 0.01).pop();
    $("time").textContent = `${fmt(flight.t)} / ${fmt(flight.duration)}`;
    $("atLabel").textContent = `at ${fmt(flight.t)} of the show`;
    for (const b of $("parts").children) b.classList.toggle("on", !!part && b.dataset.start === String(part.start));
  }

  function tick(now) {
    requestAnimationFrame(tick);
    const dt = Math.min(0.1, (now - lastTick) / 1000);
    lastTick = now;
    if (!flight || !SKY.ok) return;
    if (playing) {
      const heard = sound.anchor !== null && sound.ctx ? sound.ctx.currentTime - sound.anchor : null;
      flight.t = heard !== null && heard >= 0 ? heard : flight.t + dt;
      if (flight.t >= flight.duration) { flight.t = flight.duration - 0.01; setPlaying(false); }
      paint();
    }
    const stage = $("stage");
    SKY.render(flight, stage.clientWidth, stage.clientHeight, Math.min(window.devicePixelRatio || 1, 2), dt);
  }

  function controls() {
    const stage = $("stage"), cam = $("cam");
    const toggle = () => setPlaying(!playing);
    $("play").onclick = toggle; $("bigPlay").onclick = toggle;
    $("scrub").oninput = () => seek(($("scrub").value / 1000) * flight.duration);
    cam.onchange = () => { if (cam.value !== "free") SKY.preset(cam.value); };
    const freed = () => { if (SKY.mode !== "venue") cam.value = "free"; };
    // look around: drag with a mouse or one finger, zoom with the wheel or two fingers
    const touches = new Map();
    let pinch = 0, moved = 0;
    stage.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      touches.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; pinch = 0;
      stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener("pointermove", (e) => {
      const last = touches.get(e.pointerId);
      if (!last) return;
      if (touches.size === 1) { SKY.drag(e.clientX - last[0], e.clientY - last[1]); moved += Math.abs(e.clientX - last[0]) + Math.abs(e.clientY - last[1]); if (moved > 4) freed(); }
      touches.set(e.pointerId, [e.clientX, e.clientY]);
      if (touches.size === 2) {
        const [a, b] = [...touches.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (pinch) { SKY.zoom(pinch / Math.max(d, 1)); freed(); }
        pinch = d; moved = 99;
      }
    });
    for (const type of ["pointerup", "pointercancel"]) stage.addEventListener(type, (e) => {
      if (touches.delete(e.pointerId) && type === "pointerup" && moved < 5 && touches.size === 0 && !e.target.closest("button")) toggle();
      pinch = 0;
    });
    stage.addEventListener("wheel", (e) => { e.preventDefault(); SKY.zoom(Math.exp(e.deltaY * 0.0012)); freed(); }, { passive: false });
    const full = () => { if (document.fullscreenElement) document.exitFullscreen(); else if (stage.requestFullscreen) stage.requestFullscreen(); };
    $("full").onclick = full;
    if (!stage.requestFullscreen) $("full").hidden = true;
    document.addEventListener("fullscreenchange", () => { $("full").textContent = document.fullscreenElement ? "Exit full screen" : "Full screen"; $("caption").hidden = !document.fullscreenElement; });
    window.addEventListener("keydown", (e) => {
      if (["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === " ") { e.preventDefault(); toggle(); } else if (e.key.toLowerCase() === "f") full();
      else if (e.key === "ArrowRight") seek(flight.t + 5); else if (e.key === "ArrowLeft") seek(flight.t - 5);
    });
  }

  /* ---------------------------------------------------------------- where the show is seen */

  const pics = { photo: null, map: null };
  let scene = null;

  function sceneThumb(kind) {
    const c = document.createElement("canvas"), g = c.getContext("2d");
    c.width = 264; c.height = 148;
    const img = pics[kind === "site" ? "map" : kind];
    if (img) {
      const iw = img.naturalWidth, ih = img.naturalHeight, k = Math.max(c.width / iw, c.height / ih) * (kind === "site" ? 1.7 : 1);
      g.drawImage(img, (c.width - iw * k) / 2, (c.height - ih * k) / 2, iw * k, ih * k);
      g.fillStyle = kind === "site" ? "rgba(6,10,24,0.35)" : `rgba(4,8,20,${0.5 * (info.venue.night ?? 0.7)})`; g.fillRect(0, 0, c.width, c.height);
      if (kind === "site") { g.strokeStyle = "#ffc247"; g.lineWidth = 3; g.beginPath(); g.arc(c.width / 2, c.height / 2, 9, 0, 7); g.stroke(); g.fillStyle = "#ff8a1f"; g.beginPath(); g.arc(c.width / 2, c.height / 2, 3.5, 0, 7); g.fill(); }
    } else {
      const sky = g.createLinearGradient(0, 0, 0, c.height); sky.addColorStop(0, "#02040c"); sky.addColorStop(1, "#0d1836"); g.fillStyle = sky; g.fillRect(0, 0, c.width, c.height);
      for (let i = 0; i < 70; i++) { g.fillStyle = `rgba(230,236,255,${0.2 + ((i * 37) % 80) / 100})`; g.fillRect((i * 97) % c.width, (i * 53) % c.height, 1.5, 1.5); }
    }
    return c;
  }

  /** The satellite picture, brighter: on its own the ground is the subject, lit as under a full moon. */
  function moonlit() {
    if (!pics.bright && pics.map) {
      const c = document.createElement("canvas"), k = Math.min(1, 2048 / Math.max(pics.map.naturalWidth, pics.map.naturalHeight)), g = c.getContext("2d");
      c.width = Math.round(pics.map.naturalWidth * k); c.height = Math.round(pics.map.naturalHeight * k);
      g.drawImage(pics.map, 0, 0, c.width, c.height);
      g.globalCompositeOperation = "lighter"; g.drawImage(pics.map, 0, 0, c.width, c.height); g.globalAlpha = 0.5; g.drawImage(pics.map, 0, 0, c.width, c.height);
      pics.bright = c;
    }
    return pics.bright || pics.map;
  }

  /** The places the client may look at the show in: the studio's photo, the samples it offers, the real site, the plain night. */
  function scenes() {
    const v = info.venue || {}, out = [];
    if (pics.photo) out.push({ id: "photo", name: "Venue photo", thumb: () => sceneThumb("photo") });
    if (pics.map) out.push({ id: "site", name: v.site ? "Real location" : "Site map", thumb: () => sceneThumb("site") });
    for (const id of (Array.isArray(v.envs) ? v.envs : ENV.ids)) if (ENV.has(id)) out.push({ id, name: ENV.name(id), thumb: () => ENV.thumb(id) });
    out.push({ id: "sky", name: "Night sky", thumb: () => sceneThumb("sky") });
    return out;
  }

  function setScene(id) {
    const v = info.venue || {}, cam = $("cam");
    scene = id;
    if (id === "photo") SKY.setVenue(v, pics.photo, pics.map);
    else if (id === "site") SKY.setVenue(v, null, moonlit());
    else if (id === "sky") SKY.setVenue(null, null, null);
    else SKY.setVenue(ENV.camera(v), ENV.make(id), pics.map);
    cam.options[0].hidden = !SKY.hasVenue();
    if (SKY.hasVenue()) { cam.value = "venue"; SKY.preset("venue"); }
    else { cam.value = id === "site" ? "wide" : "audience"; SKY.preset(cam.value); }
    for (const b of $("envs").children) b.classList.toggle("on", b.dataset.id === id);
    remember("flybit-review-scene", id);
  }

  function sceneBar() {
    const all = scenes(), v = info.venue || {};
    $("envBar").hidden = all.length < 2;
    $("envs").replaceChildren(...all.map((s) => { const b = el("button", { class: "env", type: "button", title: `See the show here: ${s.name}`, onclick: () => setScene(s.id) }, s.thumb(), el("span", {}, s.name)); b.dataset.id = s.id; return b; }));
    const want = [remember("flybit-review-scene"), v.backdrop, "photo", "site"].find((id) => all.some((s) => s.id === id)) || all[0].id;
    setScene(want);
    const site = $("site");
    site.hidden = !v.site;
    if (v.site) {
      const deg = (x, pos, neg) => `${Math.abs(x).toFixed(5)}° ${x >= 0 ? pos : neg}`;
      site.replaceChildren(el("span", {}, "Launch pad at ", el("b", {}, `${deg(v.site.lat, "N", "S")}, ${deg(v.site.lng, "E", "W")}`)),
        v.site.alat !== undefined && v.distance ? el("span", {}, "Audience ", el("b", {}, `${Math.round(v.distance)} m`), " away") : null,
        el("a", { href: `https://www.google.com/maps?q=${v.site.lat},${v.site.lng}`, target: "_blank", rel: "noopener" }, "Open in Google Maps ↗"),
        v.map_credit ? el("span", { class: "credit" }, v.map_credit) : null);
    }
  }

  /* ---------------------------------------------------------------- comments and the decision */

  const when = (at) => new Date(at * 1000).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  function renderInfo() {
    $("name").textContent = info.name;
    document.title = `${info.name} · review`;
    $("caption").textContent = info.name;
    const bits = [info.client && `For ${info.client}`, info.place, info.show_date, `${info.drones} drones`, `${fmt(info.duration)} min`];
    $("sub").textContent = bits.filter(Boolean).join("  ·  ");
    $("note").hidden = !info.note; $("note").textContent = info.note || "";
    const pill = $("status"), banner = $("banner");
    pill.hidden = false;
    pill.className = "pill " + (info.status === "open" ? "" : info.status);
    pill.textContent = info.status === "approved" ? "Approved" : info.status === "changes" ? "Changes requested" : "Waiting for your review";
    banner.hidden = info.status === "open";
    if (info.status !== "open") {
      banner.className = "banner " + info.status;
      banner.replaceChildren(info.status === "approved" ? `Approved by ${info.decided_by}. Thank you!` : `Changes requested by ${info.decided_by}.`,
        el("small", {}, `${when(info.decided_at)} · The studio has been told.`));
    }
    $("approve").textContent = info.status === "approved" ? "Approved ✓" : "Approve this show";
    $("approve").disabled = info.status === "approved";

    const thread = $("thread"), stick = thread.scrollTop + thread.clientHeight >= thread.scrollHeight - 30;
    thread.replaceChildren(...info.comments.map((c) => el("div", { class: `msg ${c.who} ${c.kind}` },
      el("div", { class: "head" }, el("b", {}, c.name), c.who === "studio" ? el("span", { class: "tag" }, "Studio") : null, el("span", {}, when(c.at)),
        c.t !== undefined ? el("button", { class: "t", title: "Jump to this moment of the show", onclick: () => { seek(c.t); $("stage").scrollIntoView({ behavior: "smooth", block: "nearest" }); } }, fmt(c.t)) : null),
      el("div", { class: "body" }, c.text))));
    if (stick) thread.scrollTop = thread.scrollHeight;
    $("count").textContent = info.comments.length ? `(${info.comments.length})` : "";
    const duration = Math.max(info.duration, 1);
    $("marks").replaceChildren(...info.comments.filter((c) => c.t !== undefined).map((c) => { const dot = el("i", { class: c.who }); dot.style.left = `${Math.min(100, (c.t / duration) * 100)}%`; return dot; }));
  }

  function forms() {
    $("who").value = $("decideName").value = remember("flybit-review-name");
    $("commentForm").onsubmit = async (e) => {
      e.preventDefault();
      const button = e.target.querySelector("button");
      button.disabled = true;
      try {
        remember("flybit-review-name", $("who").value.trim());
        info = { ...info, ...(await call("/comment", { name: $("who").value, text: $("text").value, t: $("atTime").checked && flight ? flight.t : null })) };
        $("text").value = ""; $("decideName").value = $("who").value;
        renderInfo(); toast("Sent to the studio.", true);
      } catch (err) { toast(err.message); }
      button.disabled = false;
    };
    let pending = null;
    const ask = (decision) => {
      pending = decision;
      $("decideTitle").textContent = decision === "approved" ? "Approve the show as you see it here" : "Ask the studio for changes";
      $("decideText").placeholder = decision === "approved" ? "Anything to add? (optional)" : "What should change? You can also leave comments at moments of the show.";
      $("decideOk").textContent = decision === "approved" ? "Confirm approval" : "Send request";
      $("decideOk").className = "btn " + (decision === "approved" ? "approve" : "primary");
      $("decideForm").hidden = false; $("decideName").focus();
    };
    $("approve").onclick = () => ask("approved");
    $("changes").onclick = () => ask("changes");
    $("decideCancel").onclick = () => { $("decideForm").hidden = true; };
    $("decideForm").onsubmit = async (e) => {
      e.preventDefault();
      $("decideOk").disabled = true;
      try {
        remember("flybit-review-name", $("decideName").value.trim());
        info = { ...info, ...(await call("/decision", { name: $("decideName").value, decision: pending, text: $("decideText").value })) };
        $("decideForm").hidden = true; $("decideText").value = ""; $("who").value = $("decideName").value;
        renderInfo(); toast(pending === "approved" ? "Thank you. The studio has your approval." : "The studio has your request.", true);
      } catch (err) { toast(err.message); }
      $("decideOk").disabled = false;
    };
  }

  /* ---------------------------------------------------------------- start */

  function gone(message) {
    document.querySelector("main").replaceWith(el("div", { class: "gone" }, el("h1", {}, "This review is not available"), el("div", {}, message)));
  }

  async function start() {
    try { info = await call("/info?open=1"); } catch (e) { return gone(e.message); }
    renderInfo(); forms();
    if (!SKY.ok) {
      $("loadingText").textContent = "This device cannot draw the 3D preview. Please open the link on a newer phone or computer; your comments still work here.";
      document.querySelector(".spinner").hidden = true;
      return;
    }
    try {
      const [data, photo, map] = await Promise.all([
        fetch(BASE + "/flight").then((r) => r.json()),
        info.files.photo ? picture(BASE + "/photo") : null, info.files.map ? picture(BASE + "/map") : null]);
      flight = { ...data, t: 0, duration: data.frames / data.fps, fence: info.fence };
      parts = (data.timeline || []).filter((p) => p.name);
      SKY.load(flight);
      pics.photo = photo; pics.map = map;
      sceneBar();
      $("stage").prepend(SKY.canvas);
      $("parts").replaceChildren(...parts.map((p) => { const b = el("button", { onclick: () => seek(p.start) }, p.name); b.dataset.start = String(p.start); return b; }));
      $("loading").hidden = true; $("bigPlay").hidden = false;
      controls(); paint(); renderInfo();
      requestAnimationFrame((now) => { lastTick = now; tick(now); });
    } catch (e) { $("loadingText").textContent = "The show could not be loaded. Please try again in a moment."; }
    // answers from the studio arrive while the page is open
    setInterval(async () => { if (document.hidden) return; try { const fresh = await call("/info"); if (JSON.stringify(fresh.comments) !== JSON.stringify(info.comments) || fresh.status !== info.status) { info = { ...info, ...fresh }; renderInfo(); } } catch (e) { /* offline for a moment */ } }, 15000);
  }

  start();
})();
