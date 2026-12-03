/* Flybit Composer - environment samples.
   Night scenes painted in the browser (no pictures to download): the show is
   placed in them exactly as in a venue photo, seen from where the audience
   stands. Used by the composer's flight preview and by the client's review
   page, where the client switches between the ones the studio offers. */
"use strict";

const ENV = (() => {
  const W = 2048, H = 1024, HORIZON = 0.78, FOV = 90, Y0 = Math.round(H * HORIZON);
  const PX = (W / 2) / Math.tan(FOV * Math.PI / 360);          // pixels of one metre of height, one metre away
  const cache = {};

  function tools(c, seed) {
    let s = seed;
    const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    const grad = (x0, y0, x1, y1, stops) => { const g = c.createLinearGradient(x0, y0, x1, y1); stops.forEach(([at, col]) => g.addColorStop(at, col)); return g; };
    const sky = (stops) => { c.fillStyle = grad(0, 0, 0, Y0, stops); c.fillRect(0, 0, W, Y0 + 2); };
    const ground = (stops) => { c.fillStyle = grad(0, Y0, 0, H, stops); c.fillRect(0, Y0, W, H - Y0); };
    const stars = (n, alpha = 1) => {
      for (let i = 0; i < n; i++) {
        const x = rnd() * W, y = rnd() ** 1.5 * Y0 * 0.95, r = 0.5 + rnd() ** 4 * 1.6;
        c.fillStyle = `rgba(${220 + rnd() * 35 | 0},${225 + rnd() * 30 | 0},255,${(0.25 + rnd() * 0.75) * alpha * (1 - y / Y0 * 0.7)})`;
        c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
      }
    };
    const glow = (x, y, r, col, a = 1) => { const g = c.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, col); g.addColorStop(1, "rgba(0,0,0,0)"); c.globalAlpha = a; c.fillStyle = g; c.fillRect(x - r, y - r, 2 * r, 2 * r); c.globalAlpha = 1; };
    const moon = (x, y, r, col = "#fff6dc") => {
      c.globalCompositeOperation = "lighter"; glow(x, y, r * 9, "rgba(120,150,220,0.22)"); glow(x, y, r * 3, "rgba(255,240,200,0.35)"); c.globalCompositeOperation = "source-over";
      c.fillStyle = col; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
      c.fillStyle = "rgba(170,160,140,0.25)"; for (let i = 0; i < 6; i++) { c.beginPath(); c.arc(x + (rnd() - 0.5) * r * 1.2, y + (rnd() - 0.5) * r * 1.2, r * (0.08 + rnd() * 0.14), 0, 7); c.fill(); }
    };
    /** A ridge across the picture: height in pixels above the horizon as a function of x. */
    const ridge = (height, rough, col, base = Y0 + 2) => {
      const f = Array.from({ length: 5 }, (_, i) => [rnd() * 7, (i + 1) * (1.2 + rnd())]);
      const h = (x) => height * (0.55 + 0.45 * f.reduce((a, [p, k], i) => a + Math.sin(p + x / W * k * 6.283) / (i + 1), 0) / 2.28) + (rough ? rough * Math.sin(x * 0.21 + f[0][0]) * Math.sin(x * 0.057) : 0);
      c.fillStyle = col; c.beginPath(); c.moveTo(0, base);
      for (let x = 0; x <= W; x += 4) c.lineTo(x, Y0 - Math.max(0, h(x)));
      c.lineTo(W, base); c.fill();
      return h;
    };
    const trees = (y, minH, maxH, col, gap = 14) => {
      c.fillStyle = col;
      for (let x = -20; x < W + 20; x += gap * (0.5 + rnd())) {
        const h = minH + rnd() * (maxH - minH), w = h * (0.35 + rnd() * 0.3);
        c.beginPath(); c.ellipse(x, y - h * 0.55, w / 2, h * 0.55, 0, 0, 7); c.fill();
        c.fillRect(x - 1.5, y - h * 0.2, 3, h * 0.2 + 2);
      }
    };
    const palm = (x, y, h, col, lean = 0) => {
      c.strokeStyle = col; c.lineWidth = Math.max(3, h * 0.035); c.lineCap = "round";
      const tx = x + lean * h, ty = y - h;
      c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + lean * h * 0.2, y - h * 0.6, tx, ty); c.stroke();
      c.lineWidth = Math.max(2, h * 0.02);
      for (let i = 0; i < 9; i++) { const a = -Math.PI * (0.02 + i / 8 * 0.96), l = h * (0.3 + rnd() * 0.12); c.beginPath(); c.moveTo(tx, ty); c.quadraticCurveTo(tx + Math.cos(a) * l * 0.7, ty + Math.sin(a) * l * 0.9 - l * 0.15, tx + Math.cos(a) * l, ty + Math.sin(a) * l * 0.4 + l * 0.3); c.stroke(); }
    };
    /** Lights on the ground or water mirrored below the horizon as soft streaks. */
    const streak = (x, len, col, wide = 5) => { c.globalCompositeOperation = "lighter"; c.fillStyle = grad(0, Y0, 0, Y0 + len, [[0, col], [1, "rgba(0,0,0,0)"]]); for (let i = 0; i < 5; i++) c.fillRect(x - wide / 2 + (rnd() - 0.5) * wide, Y0 + 1 + i * len / 6, wide * (0.6 + rnd()), len / 5); c.globalCompositeOperation = "source-over"; };
    const ripples = (alpha) => { for (let y = Y0 + 4; y < H; y += 3 + (y - Y0) * 0.06) { c.fillStyle = `rgba(160,190,255,${alpha * rnd()})`; const x = rnd() * W, w = 30 + rnd() * 160 * (1 + (y - Y0) / 60); c.fillRect(x, y, w, 1); } };
    return { rnd, grad, sky, ground, stars, glow, moon, ridge, trees, palm, streak, ripples };
  }

  const list = [
    { id: "meadow", name: "Open ground", paint(c, t) {
      t.sky([[0, "#02040d"], [0.6, "#071230"], [1, "#16284f"]]); t.stars(520); t.moon(W * 0.82, Y0 * 0.2, 30);
      t.ridge(46, 0, "#0a1326"); t.trees(Y0 + 2, 18, 52, "#050a14", 16);
      t.ground([[0, "#0b1a17"], [0.5, "#081210"], [1, "#030706"]]);
      for (let i = 0; i < 2600; i++) { const y = Y0 + t.rnd() ** 2 * (H - Y0), k = (y - Y0) / (H - Y0); c.fillStyle = `rgba(60,110,80,${0.05 + t.rnd() * 0.12})`; c.fillRect(t.rnd() * W, y, 1 + k * 2, 2 + k * 10); }
    } },
    { id: "city", name: "City skyline", paint(c, t) {
      t.sky([[0, "#03040c"], [0.55, "#0c1232"], [0.9, "#2b2350"], [1, "#5a3550"]]); t.stars(260, 0.7);
      c.globalCompositeOperation = "lighter"; t.glow(W / 2, Y0, 900, "rgba(255,150,80,0.20)"); c.globalCompositeOperation = "source-over";
      for (const [far, col, lit] of [[1, "#141a36", 0.25], [0, "#070a18", 0.6]]) {
        for (let x = -10; x < W; ) {
          const w = 26 + t.rnd() * 60, h = (far ? 40 : 60) + t.rnd() ** 2 * (far ? 150 : 250), top = Y0 - h;
          c.fillStyle = col; c.fillRect(x, top, w, h + 3);
          if (t.rnd() < 0.25) { c.fillRect(x + w * 0.4, top - 20 - t.rnd() * 30, 3, 50); c.fillStyle = "#ff3b3b"; c.fillRect(x + w * 0.4, top - 22 - t.rnd() * 28, 3, 3); }
          for (let wy = top + 6; wy < Y0 - 6; wy += 9) for (let wx = x + 4; wx < x + w - 5; wx += 7) if (t.rnd() < lit) {
            c.fillStyle = t.rnd() < 0.8 ? `rgba(255,${190 + t.rnd() * 50 | 0},${110 + t.rnd() * 60 | 0},${0.5 + t.rnd() * 0.5})` : "rgba(170,220,255,0.8)"; c.fillRect(wx, wy, 3, 4);
          }
          if (!far && t.rnd() < 0.5) t.streak(x + w / 2, 60 + t.rnd() * 120, `rgba(255,${150 + t.rnd() * 80 | 0},90,0.10)`, w * 0.5);
          x += w + (far ? 2 : 4 + t.rnd() * 14);
        }
      }
      c.globalCompositeOperation = "destination-over"; t.ground([[0, "#141526"], [0.4, "#0a0b16"], [1, "#04050a"]]); c.globalCompositeOperation = "source-over";
    } },
    { id: "beach", name: "Beach by the sea", paint(c, t) {
      t.sky([[0, "#02030c"], [0.5, "#081a3c"], [0.88, "#1d3a66"], [1, "#44597e"]]); t.stars(420); const mx = W * 0.3; t.moon(mx, Y0 * 0.36, 44);
      t.ground([[0, "#16335c"], [0.3, "#0a1c3a"], [0.55, "#061226"], [0.56, "#2a2418"], [1, "#0d0b07"]]);
      c.save(); c.beginPath(); c.rect(0, Y0, W, (H - Y0) * 0.55); c.clip(); t.ripples(0.22);
      c.globalCompositeOperation = "lighter"; for (let y = Y0 + 2; y < Y0 + (H - Y0) * 0.55; y += 3) { const k = (y - Y0) / 120, w = 20 + k * 150 * (0.5 + t.rnd()); c.fillStyle = `rgba(255,240,200,${0.3 * (1 - k * 0.6) * t.rnd()})`; c.fillRect(mx - w / 2 + (t.rnd() - 0.5) * w * 0.5, y, w, 2); }
      c.restore(); c.globalCompositeOperation = "source-over";
      c.strokeStyle = "rgba(230,240,255,0.35)"; c.lineWidth = 2; c.beginPath(); for (let x = 0; x <= W; x += 16) c.lineTo(x, Y0 + (H - Y0) * 0.555 + Math.sin(x * 0.012) * 5 + Math.sin(x * 0.05) * 2); c.stroke();
      for (const [x, h, l] of [[70, 330, 0.16], [200, 250, 0.3], [W - 90, 350, -0.14], [W - 250, 240, -0.3], [W - 420, 190, -0.1]]) t.palm(x, H - 40 + t.rnd() * 30, h, "#03060c", l);
    } },
    { id: "palace", name: "Heritage palace", paint(c, t) {
      t.sky([[0, "#04030d"], [0.5, "#131033"], [0.9, "#3a2148"], [1, "#6b3a45"]]); t.stars(380, 0.9); t.moon(W * 0.16, Y0 * 0.24, 28);
      c.globalCompositeOperation = "lighter"; t.glow(W / 2, Y0 - 40, 700, "rgba(255,170,70,0.25)"); c.globalCompositeOperation = "source-over";
      t.trees(Y0 + 2, 20, 46, "#07060f", 18);
      const wall = "#1b1220", warm = (a) => `rgba(255,${170 + t.rnd() * 40 | 0},80,${a})`;
      const dome = (x, y, r) => { c.fillStyle = wall; c.beginPath(); c.moveTo(x - r, y); c.bezierCurveTo(x - r * 1.25, y - r * 1.1, x - r * 0.3, y - r * 1.35, x, y - r * 1.75); c.bezierCurveTo(x + r * 0.3, y - r * 1.35, x + r * 1.25, y - r * 1.1, x + r, y); c.fill(); c.fillRect(x - 1.5, y - r * 2.1, 3, r * 0.4); c.fillStyle = "#ffd27a"; c.beginPath(); c.arc(x, y - r * 2.12, 2.5, 0, 7); c.fill(); };
      const block = (x, w, h, arches) => {
        c.fillStyle = wall; c.fillRect(x, Y0 - h, w, h + 3);
        for (let i = 0; i < w / 14; i++) c.fillRect(x + i * 14, Y0 - h - 6, 8, 6);            // battlements
        const n = Math.max(1, Math.round(w / arches)), aw = w / n;
        for (let row = 0; row < Math.floor(h / 62); row++) for (let i = 0; i < n; i++) {
          const ax = x + i * aw + aw * 0.22, ay = Y0 - 14 - row * 62, w2 = aw * 0.56, hh = 40;
          const g = c.createLinearGradient(0, ay - hh, 0, ay); g.addColorStop(0, warm(0.95)); g.addColorStop(1, "rgba(255,110,40,0.75)");
          c.fillStyle = g; c.beginPath(); c.moveTo(ax, ay); c.lineTo(ax, ay - hh * 0.55); c.quadraticCurveTo(ax, ay - hh * 0.95, ax + w2 / 2, ay - hh); c.quadraticCurveTo(ax + w2, ay - hh * 0.95, ax + w2, ay - hh * 0.55); c.lineTo(ax + w2, ay); c.fill();
        }
      };
      const cx = W / 2;
      block(cx - 520, 1040, 150, 52); block(cx - 300, 600, 215, 60); block(cx - 110, 220, 290, 74);
      for (const [dx, y, r] of [[0, 290, 62], [-240, 215, 36], [240, 215, 36], [-470, 150, 30], [470, 150, 30]]) dome(cx + dx, Y0 - y, r);
      for (const dx of [-560, 560]) { c.fillStyle = wall; c.fillRect(cx + dx - 22, Y0 - 250, 44, 253); dome(cx + dx, Y0 - 250, 30); c.fillStyle = warm(0.9); c.fillRect(cx + dx - 6, Y0 - 215, 12, 26); c.fillRect(cx + dx - 6, Y0 - 130, 12, 26); }
      t.ground([[0, "#1c1424"], [0.25, "#0e0b17"], [1, "#05040a"]]);
      c.save(); c.beginPath(); c.rect(cx - 600, Y0 + 24, 1200, 150); c.clip();                  // the pool mirrors the lit arches
      c.fillStyle = "#0b1020"; c.fillRect(cx - 600, Y0 + 24, 1200, 150);
      for (let i = 0; i < 46; i++) t.streak(cx - 500 + t.rnd() * 1000, 60 + t.rnd() * 110, "rgba(255,160,70,0.16)", 16);
      t.ripples(0.18); c.restore();
      for (let i = 0; i < 2; i++) for (let k = 0; k < 9; k++) { const x = cx + (i ? 1 : -1) * (640 + k * 4), y = Y0 + 30 + k * 22; c.fillStyle = "#ffcf7a"; c.beginPath(); c.arc(x, y, 2 + k * 0.35, 0, 7); c.fill(); c.globalCompositeOperation = "lighter"; t.glow(x, y, 16 + k * 3, "rgba(255,170,60,0.5)"); c.globalCompositeOperation = "source-over"; }
    } },
    { id: "lake", name: "Lakeside", paint(c, t) {
      t.sky([[0, "#02040d"], [0.55, "#0a1a3a"], [1, "#27456b"]]); t.stars(480); t.moon(W * 0.7, Y0 * 0.3, 34);
      t.ridge(150, 5, "#0f1c36"); t.ridge(90, 3, "#0a1428"); t.ridge(34, 6, "#050b16");
      t.ground([[0, "#22406a"], [0.12, "#0f2143"], [0.7, "#050c1c"], [1, "#02050c"]]);
      for (let i = 0; i < 26; i++) { const x = t.rnd() * W, col = t.rnd() < 0.7 ? "255,190,110" : "190,220,255"; c.fillStyle = `rgba(${col},0.95)`; c.fillRect(x, Y0 - 3 - t.rnd() * 6, 3, 3); t.streak(x + 1, 30 + t.rnd() * 70, `rgba(${col},0.22)`, 4); }
      t.ripples(0.2);
      c.globalCompositeOperation = "lighter"; for (let y = Y0 + 2; y < H; y += 3) { const k = (y - Y0) / 160, w = 16 + k * 120 * (0.5 + t.rnd()); c.fillStyle = `rgba(255,240,205,${0.22 * Math.max(0, 1 - k * 0.5) * t.rnd()})`; c.fillRect(W * 0.7 - w / 2, y, w, 2); } c.globalCompositeOperation = "source-over";
      c.fillStyle = "#03060c"; c.beginPath(); c.moveTo(0, H); c.lineTo(0, H - 70); c.quadraticCurveTo(W * 0.25, H - 26, W * 0.5, H - 34); c.quadraticCurveTo(W * 0.8, H - 44, W, H - 90); c.lineTo(W, H); c.fill();
    } },
    { id: "mountains", name: "Mountain valley", paint(c, t) {
      t.sky([[0, "#01030a"], [0.5, "#061433"], [1, "#1c3560"]]); t.stars(760); t.moon(W * 0.2, Y0 * 0.18, 26);
      c.globalCompositeOperation = "lighter"; for (let i = 0; i < 900; i++) { const u = t.rnd(), x = u * W + (t.rnd() - 0.5) * 90, y = Y0 * (0.62 - u * 0.5) + (t.rnd() - 0.5) * 110; c.fillStyle = `rgba(150,170,255,${t.rnd() * 0.10})`; c.beginPath(); c.arc(x, y, 1 + t.rnd() * 7, 0, 7); c.fill(); } c.globalCompositeOperation = "source-over";
      const peaks = t.ridge(330, 26, "#16254a");
      c.fillStyle = "rgba(215,228,255,0.5)"; for (let x = 0; x < W; x += 3) { const h = peaks(x); if (h > 215) c.fillRect(x, Y0 - h, 3, Math.min(h - 215, 16 + 22 * Math.abs(Math.sin(x * 0.07)))); }
      t.ridge(200, 14, "#0e1933"); t.ridge(110, 8, "#081022"); t.trees(Y0 + 2, 14, 40, "#040812", 9);
      t.ground([[0, "#0a1420"], [1, "#030609"]]);
      for (let i = 0; i < 9; i++) { const x = W * 0.25 + t.rnd() * W * 0.5; c.fillStyle = "rgba(255,190,110,0.9)"; c.fillRect(x, Y0 - 4 - t.rnd() * 40, 3, 3); }
    } },
    { id: "desert", name: "Desert dunes", paint(c, t) {
      t.sky([[0, "#03030c"], [0.5, "#131238"], [0.88, "#44305a"], [1, "#8a5a52"]]); t.stars(620); t.moon(W * 0.74, Y0 * 0.34, 62, "#ffeccb");
      t.ridge(60, 0, "#2a1d2e"); t.ridge(38, 0, "#1c1422");
      t.ground([[0, "#2b1c22"], [0.4, "#170f14"], [1, "#07050a"]]);
      for (let k = 0; k < 4; k++) { const y = Y0 + 30 + k * 52; c.fillStyle = `rgba(${70 - k * 8},${46 - k * 6},${44 - k * 4},0.6)`; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W; x += 8) c.lineTo(x, y + Math.sin(x * 0.004 + k * 2.1) * 24 + Math.sin(x * 0.011 + k) * 9); c.lineTo(W, H); c.fill(); }
      for (const [x, s] of [[W * 0.2, 1], [W * 0.26, 0.8], [W * 0.83, 0.9]]) { c.fillStyle = "#0b070c"; c.beginPath(); c.moveTo(x - 46 * s, Y0 + 26); c.lineTo(x, Y0 - 30 * s + 26); c.lineTo(x + 46 * s, Y0 + 26); c.fill(); c.fillStyle = "rgba(255,170,70,0.95)"; c.beginPath(); c.moveTo(x - 9 * s, Y0 + 26); c.lineTo(x, Y0 + 2 * s); c.lineTo(x + 9 * s, Y0 + 26); c.fill(); c.globalCompositeOperation = "lighter"; t.glow(x, Y0 + 22, 130 * s, "rgba(255,140,50,0.30)"); c.globalCompositeOperation = "source-over"; }
    } },
    { id: "garden", name: "Wedding lawn", paint(c, t) {
      t.sky([[0, "#03040d"], [0.55, "#0c1535"], [0.92, "#2a2a58"], [1, "#4b3a60"]]); t.stars(420); t.moon(W * 0.88, Y0 * 0.2, 24);
      t.trees(Y0 + 2, 60, 150, "#070b16", 46); t.trees(Y0 + 2, 26, 70, "#04070f", 20);
      t.ground([[0, "#12241a"], [0.4, "#0a1610"], [1, "#040906"]]);
      const tent = (x, w, h) => {
        const g = c.createLinearGradient(0, Y0 - h, 0, Y0); g.addColorStop(0, "#fff1d6"); g.addColorStop(1, "#ffb667");
        c.globalCompositeOperation = "lighter"; t.glow(x, Y0 - h * 0.4, w * 1.3, "rgba(255,180,90,0.28)"); c.globalCompositeOperation = "source-over";
        c.fillStyle = g; c.beginPath(); c.moveTo(x - w / 2, Y0 + 2); c.lineTo(x - w / 2, Y0 - h * 0.45); c.quadraticCurveTo(x - w * 0.2, Y0 - h * 0.62, x, Y0 - h); c.quadraticCurveTo(x + w * 0.2, Y0 - h * 0.62, x + w / 2, Y0 - h * 0.45); c.lineTo(x + w / 2, Y0 + 2); c.fill();
        c.fillStyle = "rgba(120,50,30,0.35)"; for (let i = 1; i < 5; i++) c.fillRect(x - w / 2 + i * w / 5 - 1, Y0 - h * 0.45, 2, h * 0.45);
        c.fillStyle = "#ffd98a"; c.fillRect(x - 1, Y0 - h - 16, 2, 16);
      };
      tent(W * 0.14, 250, 120); tent(W * 0.86, 280, 130); tent(W * 0.31, 130, 74); tent(W * 0.7, 130, 74);
      for (const [x0, y0, x1, y1, sag] of [[0, Y0 - 250, W * 0.33, Y0 - 190, 70], [W * 0.33, Y0 - 190, W * 0.67, Y0 - 190, 80], [W * 0.67, Y0 - 190, W, Y0 - 250, 70], [0, Y0 - 150, W * 0.5, Y0 - 120, 50], [W * 0.5, Y0 - 120, W, Y0 - 150, 50]]) {
        c.strokeStyle = "rgba(20,20,30,0.9)"; c.lineWidth = 1.5; c.beginPath(); c.moveTo(x0, y0); c.quadraticCurveTo((x0 + x1) / 2, (y0 + y1) / 2 + sag * 2, x1, y1); c.stroke();
        for (let i = 0; i <= 44; i++) { const u = i / 44, x = (1 - u) * (1 - u) * x0 + 2 * u * (1 - u) * (x0 + x1) / 2 + u * u * x1, y = (1 - u) * (1 - u) * y0 + 2 * u * (1 - u) * ((y0 + y1) / 2 + sag * 2) + u * u * y1; c.fillStyle = "#fff0c0"; c.beginPath(); c.arc(x, y + 3, 2.2, 0, 7); c.fill(); c.globalCompositeOperation = "lighter"; t.glow(x, y + 3, 13, "rgba(255,190,90,0.45)"); c.globalCompositeOperation = "source-over"; }
      }
      for (let i = 0; i < 2; i++) for (let k = 0; k < 8; k++) { const u = k / 7, x = W / 2 + (i ? 1 : -1) * (90 + u * u * 560), y = Y0 + 16 + u * u * 190; c.fillStyle = "#ffe2a0"; c.beginPath(); c.arc(x, y, 2 + u * 4, 0, 7); c.fill(); c.globalCompositeOperation = "lighter"; t.glow(x, y, 18 + u * 46, "rgba(255,170,70,0.4)"); c.globalCompositeOperation = "source-over"; }
    } },
  ];
  const byId = Object.fromEntries(list.map((e) => [e.id, e]));

  /** The painted scene as a canvas (made once), or null for an unknown name. */
  function make(id) {
    if (!byId[id]) return null;
    if (!cache[id]) {
      const canvas = document.createElement("canvas");
      canvas.width = W; canvas.height = H;
      const c = canvas.getContext("2d");
      byId[id].paint(c, tools(c, 7 + list.indexOf(byId[id]) * 7919));
      // the far edge of the ground meets the sky softly, as it does at night
      const haze = c.createLinearGradient(0, Y0 - 26, 0, Y0 + 30); haze.addColorStop(0, "rgba(20,26,50,0)"); haze.addColorStop(0.5, "rgba(20,26,50,0.22)"); haze.addColorStop(1, "rgba(20,26,50,0)");
      c.fillStyle = haze; c.fillRect(0, Y0 - 26, W, 56);
      cache[id] = canvas;
    }
    return cache[id];
  }

  /** A small picture of the scene, for a button. */
  function thumb(id, w = 132, h = 74) {
    const src = make(id), canvas = document.createElement("canvas");
    canvas.width = w * 2; canvas.height = h * 2; canvas.style.width = w + "px"; canvas.style.height = h + "px";
    if (src) { const sh = W * h / w, sy = Math.min(H - sh, Y0 - sh * 0.7); canvas.getContext("2d").drawImage(src, 0, sy, W, sh, 0, 0, canvas.width, canvas.height); }
    return canvas;
  }

  /** How the scene is "photographed": the settings the flight view needs to place the show in it. */
  const camera = (base = {}) => ({ distance: 150, side: 0, eye: 1.6, ...base, fov: FOV, horizon: HORIZON, pan: 0, night: 0, guides: false });

  return { list, ids: list.map((e) => e.id), name: (id) => (byId[id] ? byId[id].name : ""), has: (id) => !!byId[id], make, thumb, camera };
})();
