/* ═══════════════════════════════════════════════════════════
   THE BEER LAB — can label composer (no libraries)
   Draws a 1200 x 1600 label onto a canvas. Every random choice
   comes from a PRNG seeded by a hash of the beer name, so the
   same name always gives the same layout.

   API (window.LabLabel):
     render(canvas, concept)  → Promise, draws the full label
     drawArt(image)           → Promise, redraws the last label with
                                an illustration in the art area
                                (Phase 2 hook; image is any
                                CanvasImageSource)
     drawCan(labelCanvas, [target]) → Promise<canvas>, the label
                                wrapped on a can photo (1536 x 1024)
   ═══════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var W = 1200;
  var H = 1600;
  var CREAM = '#F6EFE3';
  var INK = '#121212';
  var BADGE = '#141015';
  var MARKER = '"Permanent Marker", "Bebas Neue", cursive';
  var DISPLAY = '"Bebas Neue", sans-serif';
  var ART_TOP = Math.round(H * 0.55);   // art area = lower 45%
  var WORDMARK_SRC = '/images/wordmark-black.png';

  var state = { canvas: null, concept: null, art: null };
  var wordmarkPromise = null;

  // ─── Seeded random ───────────────────────────────────────
  function hashString(str) {
    var h = 2166136261 >>> 0; // FNV-1a
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeRng(name) {
    var r = mulberry32(hashString(String(name)));
    var rng = function () { return r(); };
    rng.range = function (min, max) { return min + r() * (max - min); };
    rng.int = function (min, max) { return Math.floor(min + r() * (max - min + 1)); };
    rng.sign = function () { return r() < 0.5 ? -1 : 1; };
    return rng;
  }

  // ─── Colour helpers ──────────────────────────────────────
  function hexToRgb(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return null;
    var n = parseInt(m[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  function rgba(hex, a) {
    var c = hexToRgb(hex) || { r: 0, g: 0, b: 0 };
    return 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' + a + ')';
  }

  function shade(hex, f) { // f < 0 darkens, f > 0 lightens
    var c = hexToRgb(hex) || { r: 0, g: 0, b: 0 };
    function ch(v) { return Math.round(f < 0 ? v * (1 + f) : v + (255 - v) * f); }
    return 'rgb(' + ch(c.r) + ',' + ch(c.g) + ',' + ch(c.b) + ')';
  }

  function luminance(hex) {
    var c = hexToRgb(hex) || { r: 0, g: 0, b: 0 };
    function lin(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  }

  function inkFor(hex) { return luminance(hex) > 0.35 ? INK : CREAM; }

  function palette(concept) {
    var p = (concept && concept.palette) || {};
    function ok(v, fb) { return hexToRgb(v) ? v : fb; }
    return {
      bg: ok(p.bg, '#FF1DBC'),
      bg2: ok(p.bg2, '#0B0B0C'),
      accent: ok(p.accent, '#0B0B0C'),
    };
  }

  // ─── Shapes ──────────────────────────────────────────────
  // Rectangle with jagged "torn paper" edges: walk each side in short
  // steps and push each point in or out by a seeded random amount.
  function tornRectPath(ctx, rng, x, y, w, h, jag) {
    var pts = [];
    function edge(x0, y0, x1, y1, nx, ny) {
      var len = Math.hypot(x1 - x0, y1 - y0);
      var steps = Math.max(2, Math.round(len / rng.range(14, 22)));
      for (var i = 0; i < steps; i++) {
        var t = i / steps;
        var off = (rng() - 0.5) * 2 * jag;
        pts.push([x0 + (x1 - x0) * t + nx * off, y0 + (y1 - y0) * t + ny * off]);
      }
    }
    edge(x, y, x + w, y, 0, 1);
    edge(x + w, y, x + w, y + h, 1, 0);
    edge(x + w, y + h, x, y + h, 0, 1);
    edge(x, y + h, x, y, 1, 0);
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
  }

  function fillTorn(ctx, rng, x, y, w, h, jag, colour, shadow) {
    if (shadow) {
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.35)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 8;
    }
    tornRectPath(ctx, rng, x, y, w, h, jag);
    ctx.fillStyle = colour;
    ctx.fill();
    if (shadow) ctx.restore();
  }

  function bolt(ctx, cx, cy, s, colour) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(s / 100, s / 100);
    ctx.beginPath();
    ctx.moveTo(12, -50);
    ctx.lineTo(-28, 8);
    ctx.lineTo(-2, 8);
    ctx.lineTo(-14, 50);
    ctx.lineTo(28, -12);
    ctx.lineTo(2, -12);
    ctx.closePath();
    ctx.fillStyle = colour;
    ctx.fill();
    ctx.restore();
  }

  // ─── Layers ──────────────────────────────────────────────
  function drawBackground(ctx, rng, pal) {
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, pal.bg);
    g.addColorStop(1, pal.bg2);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // Brush strokes: fat, wobbly, semi-transparent sweeps.
    var strokes = rng.int(3, 5);
    for (var s = 0; s < strokes; s++) {
      var y0 = rng.range(80, H * 0.9);
      var x0 = rng.range(-150, 100);
      var x1 = rng.range(W - 100, W + 150);
      var y1 = y0 + rng.range(-220, 220);
      var cx = rng.range(W * 0.3, W * 0.7);
      var cy = (y0 + y1) / 2 + rng.range(-180, 180);
      var width = rng.range(40, 110);
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = rgba(pal.accent, rng.range(0.22, 0.45));
      // A few offset passes give the bristle texture.
      for (var p = 0; p < 5; p++) {
        var dy = (p - 2) * width * 0.18 + rng.range(-6, 6);
        ctx.lineWidth = width * rng.range(0.25, 0.5);
        ctx.beginPath();
        ctx.moveTo(x0, y0 + dy);
        ctx.quadraticCurveTo(cx, cy + dy, x1, y1 + dy);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Spatter: clusters of dots plus a few big blobs with drips.
    ctx.fillStyle = pal.accent;
    var clusters = rng.int(4, 7);
    for (var c = 0; c < clusters; c++) {
      var ccx = rng.range(0, W);
      var ccy = rng.range(0, H);
      var spread = rng.range(80, 260);
      var dots = rng.int(25, 70);
      for (var d = 0; d < dots; d++) {
        var ang = rng() * Math.PI * 2;
        var dist = Math.pow(rng(), 1.6) * spread;
        var r = Math.max(1.2, rng.range(1, 12) * (1 - dist / spread));
        ctx.globalAlpha = rng.range(0.45, 0.95);
        ctx.beginPath();
        ctx.arc(ccx + Math.cos(ang) * dist, ccy + Math.sin(ang) * dist, r, 0, Math.PI * 2);
        ctx.fill();
      }
      // Main blob with a drip.
      var br = rng.range(14, 34);
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.arc(ccx, ccy, br, 0, Math.PI * 2);
      ctx.fill();
      if (rng() < 0.6) {
        var dripLen = rng.range(40, 160);
        ctx.fillRect(ccx - br * 0.18, ccy, br * 0.36, dripLen);
        ctx.beginPath();
        ctx.arc(ccx, ccy + dripLen, br * 0.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  function drawTopBanner(ctx, rng, wordmark) {
    var x = 70, y = 52, w = W - 140, h = 180;
    fillTorn(ctx, rng, x, y, w, h, 7, CREAM, true);
    if (wordmark) {
      var maxW = w - 120, maxH = h - 50;
      var scale = Math.min(maxW / wordmark.naturalWidth, maxH / wordmark.naturalHeight);
      var iw = wordmark.naturalWidth * scale;
      var ih = wordmark.naturalHeight * scale;
      ctx.drawImage(wordmark, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
    }
  }

  function splitName(name) {
    var upper = String(name).toUpperCase();
    if (upper.length <= 12) return [upper];
    var mid = upper.length / 2;
    var best = -1;
    for (var i = 0; i < upper.length; i++) {
      if (upper[i] === ' ' && (best === -1 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
    }
    if (best === -1) return [upper];
    return [upper.slice(0, best).trim(), upper.slice(best + 1).trim()].filter(Boolean);
  }

  // Returns the bottom y of the banner so later layers can sit under it.
  function drawNameBanner(ctx, rng, name) {
    var lines = splitName(name);
    var maxTextW = 900;
    var size = lines.length === 1 ? 190 : 140;
    ctx.font = size + 'px ' + MARKER;
    var widest = Math.max.apply(null, lines.map(function (l) { return ctx.measureText(l).width; }));
    if (widest > maxTextW) size = Math.floor(size * maxTextW / widest);
    size = Math.max(size, 40);

    var lineH = size * 1.08;
    var bannerH = lines.length * lineH + 70;
    var bannerW = W - 160;
    var cx = W / 2;
    var top = 272;
    var cy = top + bannerH / 2;
    var angle = rng.range(2, 4.5) * rng.sign() * Math.PI / 180;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    fillTorn(ctx, rng, -bannerW / 2, -bannerH / 2, bannerW, bannerH, 9, CREAM, true);

    ctx.fillStyle = INK;
    ctx.font = size + 'px ' + MARKER;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    var startY = -((lines.length - 1) * lineH) / 2 + size * 0.06;
    lines.forEach(function (line, i) {
      ctx.fillText(line, rng.range(-6, 6), startY + i * lineH);
    });
    ctx.restore();

    return top + bannerH + Math.abs(Math.sin(angle)) * bannerW / 2;
  }

  function drawStyleTag(ctx, rng, style, accent, y) {
    var label = String(style || '').toUpperCase();
    var size = 78;
    ctx.font = size + 'px ' + DISPLAY;
    var tw = ctx.measureText(label).width;
    var w = tw + 90, h = 110;
    var x = 110 + rng.range(-20, 20);
    ctx.save();
    ctx.translate(x + w / 2, y + h / 2);
    ctx.rotate(rng.range(-5, -1.5) * Math.PI / 180);
    fillTorn(ctx, rng, -w / 2, -h / 2, w, h, 6, accent, true);
    ctx.fillStyle = inkFor(accent);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.letterSpacing = '4px';
    ctx.fillText(label, 0, 6);
    ctx.restore();
  }

  function drawAbvBadge(ctx, rng, abv, accent, y) {
    var n = Number(abv);
    var label = (Number.isFinite(n) ? n.toFixed(1) : '5.0') + '% ABV';
    var size = 72;
    ctx.font = size + 'px ' + DISPLAY;
    var tw = ctx.measureText(label).width;
    var w = tw + 190, h = 130;
    var x = W - 110 - w + rng.range(-20, 20);
    ctx.save();
    ctx.translate(x + w / 2, y + h / 2 + 30);
    ctx.rotate(rng.range(1.5, 5) * Math.PI / 180);
    fillTorn(ctx, rng, -w / 2, -h / 2, w, h, 7, BADGE, true);
    var boltColour = luminance(accent) < 0.04 ? '#F6EFE3' : accent;
    bolt(ctx, -w / 2 + 52, 0, 64, boltColour);
    bolt(ctx, w / 2 - 52, 0, 64, boltColour);
    ctx.fillStyle = CREAM;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.letterSpacing = '3px';
    ctx.fillText(label, 0, 5);
    ctx.restore();
  }

  function drawArtArea(ctx, rng, pal, art) {
    var x = 60, y = ART_TOP, w = W - 120, h = H - ART_TOP - 60;
    ctx.save();
    tornRectPath(ctx, rng, x, y, w, h, 8);
    ctx.clip();
    if (art) {
      // Cover-fit the illustration into the art area.
      var aw = art.naturalWidth || art.videoWidth || art.width;
      var ah = art.naturalHeight || art.videoHeight || art.height;
      var s = Math.max(w / aw, h / ah);
      ctx.drawImage(art, x + (w - aw * s) / 2, y + (h - ah * s) / 2, aw * s, ah * s);
    } else {
      var g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, shade(pal.bg2, -0.35));
      g.addColorStop(1, shade(pal.bg2, -0.75));
      ctx.fillStyle = g;
      ctx.fillRect(x - 20, y - 20, w + 40, h + 40);
      var glow = ctx.createRadialGradient(W / 2, y + h / 2, 10, W / 2, y + h / 2, h * 0.6);
      glow.addColorStop(0, rgba(pal.accent, 0.35));
      glow.addColorStop(1, rgba(pal.accent, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(x, y, w, h);
      ctx.font = '320px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('🐷', W / 2, y + h / 2 + 10);
    }
    ctx.restore();
  }

  var grainCanvas = null;
  function grainPattern(ctx) {
    if (!grainCanvas) {
      grainCanvas = document.createElement('canvas');
      grainCanvas.width = grainCanvas.height = 256;
      var g = grainCanvas.getContext('2d');
      var img = g.createImageData(256, 256);
      var r = mulberry32(0xBE11F00D); // fixed seed: grain is the same on every label
      for (var i = 0; i < img.data.length; i += 4) {
        var v = Math.floor(r() * 255);
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
        img.data[i + 3] = 255;
      }
      g.putImageData(img, 0, 0);
    }
    return ctx.createPattern(grainCanvas, 'repeat');
  }

  function drawFinish(ctx) {
    ctx.save();
    ctx.globalAlpha = 0.07;
    ctx.globalCompositeOperation = 'overlay';
    ctx.fillStyle = grainPattern(ctx);
    ctx.fillRect(0, 0, W, H);
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, W - 10, H - 10);
    ctx.lineWidth = 3;
    ctx.strokeStyle = rgba(CREAM, 0.5);
    ctx.strokeRect(22, 22, W - 44, H - 44);
    ctx.restore();
  }

  // ─── Loading ─────────────────────────────────────────────
  function loadWordmark() {
    if (!wordmarkPromise) {
      wordmarkPromise = new Promise(function (resolve) {
        var img = new Image();
        img.onload = function () { resolve(img); };
        img.onerror = function () { resolve(null); };
        img.src = WORDMARK_SRC;
      });
    }
    return wordmarkPromise;
  }

  function loadFonts() {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    return Promise.all([
      document.fonts.load('100px "Permanent Marker"', 'ABC#&'),
      document.fonts.load('100px "Bebas Neue"', 'ABV%'),
    ]).catch(function () {});
  }

  // ─── Public ──────────────────────────────────────────────
  function compose(canvas, concept, art) {
    canvas.width = W;
    canvas.height = H;
    var ctx = canvas.getContext('2d');
    var pal = palette(concept);
    // One RNG stream per layer so a Phase 2 change to one layer never
    // shifts the random choices of another.
    var seed = String(concept.name || '');
    return Promise.all([loadFonts(), loadWordmark()]).then(function (res) {
      var wordmark = res[1];
      ctx.clearRect(0, 0, W, H);
      drawBackground(ctx, makeRng(seed + '|bg'), pal);
      drawArtArea(ctx, makeRng(seed + '|art'), pal, art);
      drawTopBanner(ctx, makeRng(seed + '|top'), wordmark);
      var nameBottom = drawNameBanner(ctx, makeRng(seed + '|name'), seed);
      var tagY = Math.min(Math.max(nameBottom + 30, 700), ART_TOP - 150);
      drawStyleTag(ctx, makeRng(seed + '|style'), concept.style, pal.accent, tagY);
      drawAbvBadge(ctx, makeRng(seed + '|abv'), concept.abv, pal.accent, tagY);
      drawFinish(ctx);
      return canvas;
    });
  }

  function render(canvas, concept) {
    state.canvas = canvas;
    state.concept = concept;
    state.art = null;
    return compose(canvas, concept, null);
  }

  function drawArt(image) {
    if (!state.canvas || !state.concept) return Promise.reject(new Error('Nothing rendered yet'));
    state.art = image || null;
    return compose(state.canvas, state.concept, state.art);
  }

  // ─── Can mockup (Phase 3A) ───────────────────────────────
  // Label area on /images/lab-can-blank.webp (1536x1024), measured by
  // pixel analysis of the cream region. The top and bottom edges are
  // ellipse arcs: y at the can's centre line, y at its sides.
  var CAN_SRC = '/images/lab-can-blank.webp';
  var CAN_W = 1536, CAN_H = 1024;
  var CAN_LEFT = 581, CAN_RIGHT = 960;
  var CAN_TOP_MID = 132, CAN_TOP_EDGE = 154;
  var CAN_BOT_MID = 902, CAN_BOT_EDGE = 888;
  var CAN_WRAP = 70 * Math.PI / 180; // half the visible wrap (140 degrees)
  var canPromise = null;

  function loadCan() {
    if (!canPromise) {
      canPromise = new Promise(function (resolve, reject) {
        var img = new Image();
        img.onload = function () { resolve(img); };
        img.onerror = function () { canPromise = null; reject(new Error('Can image failed to load')); };
        img.src = CAN_SRC;
      });
    }
    return canPromise;
  }

  // Draws the label wrapped on the can into target (or a new canvas).
  // Resolves with the canvas; rejects if anything goes wrong.
  function drawCan(labelCanvas, target) {
    return loadCan().then(function (can) {
      var out = target || document.createElement('canvas');
      out.width = CAN_W;
      out.height = CAN_H;
      var ctx = out.getContext('2d');
      ctx.drawImage(can, 0, 0, CAN_W, CAN_H);

      var cx = (CAN_LEFT + CAN_RIGHT) / 2;
      var hw = (CAN_RIGHT - CAN_LEFT) / 2;
      var x0 = CAN_LEFT, y0 = CAN_TOP_MID;
      var rw = CAN_RIGHT - CAN_LEFT + 1, rh = CAN_BOT_MID - CAN_TOP_MID + 1;

      // Pre-scale the label so nearest-neighbour sampling stays smooth.
      var sw = Math.round(rw * 1.5), sh = rh;
      var small = document.createElement('canvas');
      small.width = sw; small.height = sh;
      var sctx = small.getContext('2d');
      sctx.imageSmoothingQuality = 'high';
      sctx.drawImage(labelCanvas, 0, 0, sw, sh);
      var src = sctx.getImageData(0, 0, sw, sh).data;

      var region = ctx.getImageData(x0, y0, rw, rh);
      var px = region.data;
      var sinA = Math.sin(CAN_WRAP);

      function curve(t) { return 1 - Math.sqrt(Math.max(0, 1 - t * t)); }
      function lum(i) { return 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; }

      // Pass 1: per-column geometry and the label area's average luminance.
      var cols = [];
      var sum = 0, n = 0, x, y, i;
      for (x = 0; x < rw; x++) {
        var t = (x0 + x + 0.5 - cx) / hw;
        if (Math.abs(t) >= 1) { cols.push(null); continue; }
        var c = curve(t);
        var top = CAN_TOP_MID + (CAN_TOP_EDGE - CAN_TOP_MID) * c;
        var bot = CAN_BOT_MID + (CAN_BOT_EDGE - CAN_BOT_MID) * c;
        var u = (Math.asin(t * sinA) / CAN_WRAP + 1) / 2;
        cols.push({ t: t, top: top, bot: bot, sx: Math.min(sw - 1, Math.floor(u * sw)), side: hw * (1 - Math.abs(t)) });
        for (y = Math.ceil(top - y0); y <= Math.floor(bot - y0); y++) {
          sum += lum((y * rw + x) * 4); n++;
        }
      }
      if (!n) throw new Error('Empty can label area');
      var avg = sum / n;

      // Pass 2: sample the label, multiply in the can's lighting, and
      // feather the last pixel at every edge so the clip isn't jagged.
      for (x = 0; x < rw; x++) {
        var col = cols[x];
        if (!col) continue;
        var span = col.bot - col.top;
        for (y = 0; y < rh; y++) {
          var yy = y0 + y + 0.5;
          var edge = Math.min(col.side, yy - col.top, col.bot - yy) - 0.5;
          if (edge <= 0) continue;
          var a = Math.min(1, edge / 1.5);
          var v = (yy - col.top) / span;
          var sy = Math.min(sh - 1, Math.max(0, Math.floor(v * sh)));
          var si = (sy * sw + col.sx) * 4;
          i = (y * rw + x) * 4;
          var light = lum(i) / avg;
          for (var k = 0; k < 3; k++) {
            var lit = Math.min(255, src[si + k] * light);
            px[i + k] = Math.round(px[i + k] + (lit - px[i + k]) * a);
          }
        }
      }
      ctx.putImageData(region, x0, y0);
      return out;
    });
  }

  window.LabLabel = { render: render, drawArt: drawArt, drawCan: drawCan, hashString: hashString, size: { width: W, height: H } };
})();
