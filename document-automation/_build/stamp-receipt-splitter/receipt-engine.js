/* ── Receipt engine — ใบเสร็จรับเงิน ภ.ส.1ง ────────────────────────────────
   Finds the Revenue Department's stamp-duty receipts on a scanned page,
   straightens each one, and reads its document number (เลขระบุเอกสาร) and
   receipt number (เลขที่ใบเสร็จ). Pure: pixels in, plain objects out. No DOM.

   Everything works at 300 dpi (DPI below); the caller renders pages at that.

   Why it looks for the printed ink and not the yellow paper: receipts laid 1 mm
   apart on the glass merge into one yellow shape, but the black print on each
   sits at least 6 mm from its neighbour's. The ink says how many receipts there
   are and which way up; the yellow pattern then says where the paper ends.     */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ReceiptEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DPI = 300, MM = DPI / 25.4;

  // The paper, measured on 25 receipts: 69.4 mm wide, torn at 155.6–158.6 mm.
  var PAPER_W = 69.4, PAPER_H = 157.2;
  // The document number: 29 cells of a fixed-pitch dot-matrix font.
  var CELL_W = 18, CELL_H = 40, DOC_LEN = 29, REC_LEN = 6;
  var DASHES = [8, 17, 19, 22];
  // Start of the receipt number, measured from the start of the document number.
  var REC_DX = 22;
  // The document number starts 267 px from the paper's left edge, and its top sits on
  // average 98 px below the middle of the paper (63–160 on the receipts measured: the
  // printer does not feed evenly, so the real top and bottom are looked for).
  var DOC_LEFT = 267, DOC_BELOW = 98;
  var LOW = 0.62, MARGIN = 0.06;   // below either, a digit is flagged for checking

  // ── Small raster helpers ─────────────────────────────────────────────────
  function inkOf(r) { return r >= 190 ? 0 : r <= 110 ? 1 : (190 - r) / 80; }
  // The pattern is yellow: far less blue than red. White paper and grey print are not.
  function isYellow(r, b) { return r - b > 45 && r > 150; }

  /* The page rotated by `deg` (clockwise to upright) about (cx, cy), as a w×h patch.
     channel 'ink' → Float32 0..1 · 'yellow' → 0/1 · 'rgba' → pixels */
  function patch(img, cx, cy, deg, w, h, kind) {
    var a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    var d = img.data, W = img.width, H = img.height;
    var out = kind === 'rgba' ? new Uint8ClampedArray(w * h * 4) : new Float32Array(w * h);
    var straight = Math.abs(s) < 1e-9 || Math.abs(c) < 1e-9;
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
      var dx = x + .5 - w / 2, dy = y + .5 - h / 2;
      var sx = cx + dx * c + dy * s - .5, sy = cy - dx * s + dy * c - .5, i = y * w + x;
      if (kind !== 'rgba' || straight) {
        var nx = Math.round(sx), ny = Math.round(sy);
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) { if (kind === 'rgba') out.fill(255, i * 4, i * 4 + 4); continue; }
        var p = (ny * W + nx) * 4;
        if (kind === 'ink') out[i] = inkOf(d[p]);
        else if (kind === 'yellow') out[i] = isYellow(d[p], d[p + 2]) ? 1 : 0;
        else { out[i * 4] = d[p]; out[i * 4 + 1] = d[p + 1]; out[i * 4 + 2] = d[p + 2]; out[i * 4 + 3] = 255; }
        continue;
      }
      var x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
      if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) { out.fill(255, i * 4, i * 4 + 4); continue; }
      var q = (y0 * W + x0) * 4, r = q + W * 4;
      for (var k = 0; k < 3; k++)
        out[i * 4 + k] = (d[q + k] * (1 - fx) + d[q + 4 + k] * fx) * (1 - fy) + (d[r + k] * (1 - fx) + d[r + 4 + k] * fx) * fy;
      out[i * 4 + 3] = 255;
    }
    return out;
  }

  function integral(a, w, h) {
    var t = new Float64Array((w + 1) * (h + 1));
    for (var y = 0; y < h; y++) for (var x = 0, s = 0; x < w; x++) {
      s += a[y * w + x];
      t[(y + 1) * (w + 1) + x + 1] = t[y * (w + 1) + x + 1] + s;
    }
    return function (x0, y0, x1, y1) {
      x0 = x0 < 0 ? 0 : x0 > w ? w : x0; x1 = x1 < 0 ? 0 : x1 > w ? w : x1;
      y0 = y0 < 0 ? 0 : y0 > h ? h : y0; y1 = y1 < 0 ? 0 : y1 > h ? h : y1;
      var n = w + 1;
      return t[y1 * n + x1] - t[y0 * n + x1] - t[y1 * n + x0] + t[y0 * n + x0];
    };
  }

  // ── 1. Ink blocks — one per receipt ──────────────────────────────────────
  var B = 5;                       // working block: 5 px at 300 dpi = 0.42 mm
  function inkBlocks(img) {
    var W = Math.floor(img.width / B), H = Math.floor(img.height / B), d = img.data;
    var m = new Uint8Array(W * H), x, y, i;
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
      var n = 0;
      for (var v = 0; v < B; v++) for (var u = 0; u < B; u++)
        if (d[((y * B + v) * img.width + x * B + u) * 4] < 140) n++;
      if (n >= 3) m[y * W + x] = 1;
    }
    // grow by 2.1 mm so that the lines of one receipt join and two receipts do not
    var R = 5, sum = integral(m, W, H), g = new Uint8Array(W * H);
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) if (sum(x - R, y - R, x + R + 1, y + R + 1) > 0) g[y * W + x] = 1;
    var out = [], stack = [];
    for (i = 0; i < W * H; i++) {
      if (g[i] !== 1) continue;
      var b = { x0: W, y0: H, x1: 0, y1: 0, n: 0 };
      stack.push(i); g[i] = 2;
      while (stack.length) {
        var p = stack.pop(), px = p % W, py = (p - px) / W;
        if (m[p]) { b.n++; if (px < b.x0) b.x0 = px; if (px > b.x1) b.x1 = px; if (py < b.y0) b.y0 = py; if (py > b.y1) b.y1 = py; }
        if (px > 0 && g[p - 1] === 1) { g[p - 1] = 2; stack.push(p - 1); }
        if (px < W - 1 && g[p + 1] === 1) { g[p + 1] = 2; stack.push(p + 1); }
        if (py > 0 && g[p - W] === 1) { g[p - W] = 2; stack.push(p - W); }
        if (py < H - 1 && g[p + W] === 1) { g[p + W] = 2; stack.push(p + W); }
      }
      if (b.n > 3) out.push(b);
    }
    return joinParts(out).map(function (b) {
      return { cx: (b.x0 + b.x1 + 1) / 2 * B, cy: (b.y0 + b.y1 + 1) / 2 * B, w: (b.x1 - b.x0 + 1) * B / MM, h: (b.y1 - b.y0 + 1) * B / MM, n: b.n };
    });
  }
  /* The last lines often stand apart (a wrapped payer name, the amount in words).
     Two parts belong to one receipt when, together, they still fit inside one
     receipt's print: 62 × 78 mm, either way round, with room for the signature. */
  function joinParts(parts) {
    var mm = MM / B, again = true;
    while (again) {
      again = false;
      var best = null;
      for (var i = 0; i < parts.length; i++) for (var j = i + 1; j < parts.length; j++) {
        var a = parts[i], b = parts[j];
        var w = (Math.max(a.x1, b.x1) - Math.min(a.x0, b.x0)) / mm, h = (Math.max(a.y1, b.y1) - Math.min(a.y0, b.y0)) / mm;
        if (Math.min(w, h) > 72 || Math.max(w, h) > 90) continue;
        var gx = Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1), gy = Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1), gap = Math.max(gx, gy, 0) / mm;
        if (gap <= 8 && (!best || gap < best.gap)) best = { gap: gap, i: i, j: j };
      }
      if (best) {
        a = parts[best.i]; b = parts.splice(best.j, 1)[0];
        a.x0 = Math.min(a.x0, b.x0); a.y0 = Math.min(a.y0, b.y0); a.x1 = Math.max(a.x1, b.x1); a.y1 = Math.max(a.y1, b.y1); a.n += b.n;
        again = true;
      }
    }
    return parts;
  }

  // ── 2. Skew — the angle at which the printed lines are sharpest ──────────
  function sharpness(pts, deg) {
    var a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), bins = new Float64Array(1200), t = 0;
    for (var i = 0; i < pts.length; i += 2) bins[Math.floor((pts[i] * s + pts[i + 1] * c) / 2) + 600]++;
    for (i = 0; i < 1200; i++) t += bins[i] * bins[i];
    return t;
  }
  function skew(img, blk) {
    var half = Math.round(Math.max(blk.w, blk.h) * MM / 2), pts = [];
    for (var y = -half; y < half; y += 2) for (var x = -half; x < half; x += 2) {
      var px = Math.round(blk.cx + x), py = Math.round(blk.cy + y);
      if (Math.abs(x) > blk.w * MM / 2 || Math.abs(y) > blk.h * MM / 2 || px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
      if (img.data[(py * img.width + px) * 4] < 140) pts.push(x, y);
    }
    var best = null;
    function trial(deg) { var v = sharpness(pts, deg); if (!best || v > best.v) best = { v: v, deg: deg }; }
    for (var base = 0; base <= 90; base += 90) for (var o = -12; o <= 12; o += .5) trial(base + o);
    var c0 = best.deg; for (o = -.5; o <= .5; o += .1) trial(c0 + o);
    return best.deg;
  }

  // ── 3. Reading the two numbers ───────────────────────────────────────────
  function cellVec(ink, w, h, x, y) {
    var v = new Float32Array(CELL_W * CELL_H), m = 0, n = 0, i = 0, u, t;
    for (var r = 0; r < CELL_H; r++) for (var c = 0; c < CELL_W; c++, i++) {
      u = x + c; t = y + r;
      if (u > 0 && t > 0 && u < w - 1 && t < h - 1) {
        var p = t * w + u;        // light blur: the dots never land on the same pixel twice
        v[i] = (ink[p] * 4 + (ink[p - 1] + ink[p + 1] + ink[p - w] + ink[p + w]) * 2 +
                ink[p - w - 1] + ink[p - w + 1] + ink[p + w - 1] + ink[p + w + 1]) / 16;
      }
      m += v[i];
    }
    m /= v.length;
    for (i = 0; i < v.length; i++) { v[i] -= m; n += v[i] * v[i]; }
    n = Math.sqrt(n) || 1;
    for (i = 0; i < v.length; i++) v[i] /= n;
    return v;
  }
  function dot(a, b) { for (var s = 0, i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }

  function readCell(ink, w, h, x, y, glyphs) {
    var top = -1, ch = '', second = -1, score = {};
    for (var dy = -2; dy <= 2; dy++) for (var dx = -2; dx <= 2; dx++) {
      var v = cellVec(ink, w, h, x + dx, y + dy);
      for (var k = 0; k < 10; k++) { var s = dot(v, glyphs[k]); if (!(score[k] >= s)) score[k] = s; }
    }
    for (k = 0; k < 10; k++) if (score[k] > top) { second = top; top = score[k]; ch = String(k); } else if (score[k] > second) second = score[k];
    return { ch: ch, score: top, margin: top - second };
  }

  // Where the 29 cells are: four dashes (ink in the middle only) between digits.
  function locateDoc(ink, w, h) {
    var sum = integral(ink, w, h), best = [];
    var isDash = {}; DASHES.forEach(function (i) { isDash[i] = 1; });
    for (var y = 0; y < h - CELL_H; y += 2) for (var x = 0; x < w - DOC_LEN * CELL_W; x += 2) {
      if (sum(x, y, x + DOC_LEN * CELL_W, y + CELL_H) < 900) continue;
      var s = 0;
      for (var i = 0; i < DOC_LEN && s > -4; i++) {
        var X = x + i * CELL_W;
        if (isDash[i]) {
          s += Math.min(1, sum(X + 2, y + 15, X + 16, y + 26) / 25) * 2 - Math.min(1, (sum(X, y, X + 18, y + 13) + sum(X, y + 28, X + 18, y + 40)) / 25) * 2;
        } else {
          var full = sum(X, y, X + CELL_W, y + CELL_H);
          s += full > 50 && full < 330 ? .25 : -.5;
        }
      }
      // nothing printed just left of the number, just above it or just below it
      s -= Math.min(1, sum(x - 40, y + 4, x - 4, y + 36) / 60);
      if (s > 5) best.push({ s: s, x: x, y: y });
    }
    best.sort(function (a, b) { return b.s - a.s; });
    var keep = [];
    best.forEach(function (b) { if (keep.length < 4 && !keep.some(function (k) { return Math.abs(k.x - b.x) < 9 && Math.abs(k.y - b.y) < 9; })) keep.push(b); });
    return keep;
  }

  function readRun(ink, w, h, x, y, n, glyphs, skip) {
    var out = { text: '', cells: [], score: 0 }, cnt = 0;
    for (var i = 0; i < n; i++) {
      if (skip && skip.indexOf(i) >= 0) { out.text += '-'; continue; }
      var c = readCell(ink, w, h, x + i * CELL_W, y, glyphs);
      out.text += c.ch; out.cells.push(c); out.score += c.score; cnt++;
    }
    out.score /= cnt;
    out.sure = out.cells.every(function (c) { return c.score >= LOW && c.margin >= MARGIN; });
    return out;
  }
  // Settle (x, y) to the pixel before reading, on a handful of cells.
  function settle(ink, w, h, x, y, cells, glyphs, r) {
    var best = { s: -1 };
    for (var dy = -r; dy <= r; dy++) for (var dx = -r; dx <= r; dx++) {
      var s = 0;
      for (var i = 0; i < cells.length; i++) {
        var v = cellVec(ink, w, h, x + dx + cells[i] * CELL_W, y + dy), t = -1;
        for (var k = 0; k < 10; k++) t = Math.max(t, dot(v, glyphs[k]));
        s += t;
      }
      if (s > best.s) best = { s: s, x: x + dx, y: y + dy };
    }
    return best;
  }

  function readDoc(ink, w, h, glyphs) {
    var best = null;
    locateDoc(ink, w, h).forEach(function (c) {
      var p = settle(ink, w, h, c.x, c.y, [0, 6, 12, 18, 24, 28], glyphs, 4);
      var r = readRun(ink, w, h, p.x, p.y, DOC_LEN, glyphs, DASHES);
      r.x = p.x; r.y = p.y;
      if (!best || r.score > best.score) best = r;
    });
    return best && best.score > .5 ? best : null;
  }

  // เลขที่ใบเสร็จ: six digits then blank, five to seven lines above.
  function readReceiptNo(ink, w, h, doc, glyphs) {
    var sum = integral(ink, w, h), best = null;
    for (var y = doc.y - 370; y < doc.y - 230; y += 3) {
      var x = doc.x + REC_DX;
      if (sum(x + 6.5 * CELL_W | 0, y + 4, x + 9 * CELL_W, y + 36) > 40) continue;
      if (sum(x, y, x + 6 * CELL_W, y + CELL_H) < 300) continue;
      var p = settle(ink, w, h, x, y, [0, 2, 5], glyphs, 4);
      var r = readRun(ink, w, h, p.x, p.y, REC_LEN, glyphs);
      r.x = p.x; r.y = p.y;
      if (!best || r.score > best.score) best = r;
    }
    return best && best.score > .5 ? best : null;
  }

  // ── 4. The paper's edges, from the yellow pattern ────────────────────────
  // Along `prof`, the span [a, a+len) with most yellow inside and least just outside.
  // The whole span counts, not only its ends: a strip of bare glass inside costs as
  // much as a strip of paper left out. `len` is drawn towards the usual length.
  function fitSpan(prof, guess, reach, lens, usual, rim) {
    var n = prof.length, c = new Float64Array(n + 1), best = null;
    for (var i = 0; i < n; i++) c[i + 1] = c[i] + prof[i];
    function s(a, b) { a = Math.max(0, Math.min(n, a)); b = Math.max(0, Math.min(n, b)); return c[b] - c[a]; }
    lens.forEach(function (len) {
      for (var a = guess - reach; a <= guess + reach; a++) {
        var v = s(a, a + len) + s(a, a + 24) + s(a + len - 24, a + len) - s(a - rim, a) * 2 - s(a + len, a + len + rim) * 2 - Math.abs(len - usual) * .06;
        if (!best || v > best.v) best = { v: v, a: a, len: len };
      }
    });
    return best;
  }
  /* The pattern is printed in lines about 3.9 mm apart. Each row's yellow is weighed by
     whether it keeps step with the lines in the middle of this receipt: +1 on a line,
     −1 between lines. A neighbour lying 1 mm away, turned or shifted, cancels out. */
  function inStep(rows, y0, y1) {
    var best = { v: -1 };
    for (var P = 43; P <= 49; P += .05) {
      for (var re = 0, im = 0, y = y0; y < y1; y++) { re += rows[y] * Math.cos(2 * Math.PI * y / P); im += rows[y] * Math.sin(2 * Math.PI * y / P); }
      var v = re * re + im * im;
      if (v > best.v) best = { v: v, P: P, ph: Math.atan2(im, re) };
    }
    return rows.map(function (r, y) { return r * Math.cos(2 * Math.PI * y / best.P - best.ph); });
  }
  function edges(img, cx, cy, deg, docX, docY, w, h) {
    // a patch centred on the expected paper, a little larger than it
    var PW = Math.round((PAPER_W + 16) * MM), PH = Math.round((PAPER_H + 40) * MM), a = deg * Math.PI / 180;
    var left = docX - DOC_LEFT, midX = left + PAPER_W * MM / 2 - w / 2, midY = docY - DOC_BELOW - h / 2;
    var X = cx + midX * Math.cos(a) + midY * Math.sin(a), Y = cy - midX * Math.sin(a) + midY * Math.cos(a);
    var yel = patch(img, X, Y, deg, PW, PH, 'yellow'), cols = new Float32Array(PW), rows = new Float32Array(PH), x, y;
    var core0 = Math.round(PH / 2 - 50 * MM), core1 = Math.round(PH / 2 + 50 * MM);
    for (y = core0; y < core1; y++) for (x = 0; x < PW; x++) cols[x] += yel[y * PW + x] / (core1 - core0);
    var W = Math.round(PAPER_W * MM), fx = fitSpan(cols, Math.round(PW / 2 - W / 2), Math.round(4 * MM), [W - 3, W, W + 3], W, 12);
    for (y = 0; y < PH; y++) for (x = fx.a + 12; x < fx.a + fx.len - 12; x++) rows[y] += yel[y * PW + x] / (fx.len - 24);
    var beat = inStep(rows, core0, core1);
    var lens = []; for (var l = 155.5; l <= 158.5; l += .25) lens.push(Math.round(l * MM));
    var fy = fitSpan(beat, Math.round(PH / 2 - PAPER_H * MM / 2), Math.round(16 * MM), lens, PAPER_H * MM, 46);
    var tot = 0;
    for (y = fy.a; y < fy.a + fy.len; y++) tot += rows[y] || 0;
    // no yellow to go by (a grey scan): the usual place, and say so
    if (tot / fy.len < .05) return { cx: X, cy: Y, w: W, h: Math.round(PAPER_H * MM), sure: false };
    var ox = fx.a + fx.len / 2 - PW / 2, oy = fy.a + fy.len / 2 - PH / 2;
    return { cx: X + ox * Math.cos(a) + oy * Math.sin(a), cy: Y - ox * Math.sin(a) + oy * Math.cos(a), w: fx.len, h: fy.len, sure: true };
  }

  // ── 5. One block → one receipt ───────────────────────────────────────────
  function readAt(img, cx, cy, deg, w, h, glyphs) {
    var ink = patch(img, cx, cy, deg, w, h, 'ink'), doc = readDoc(ink, w, h, glyphs);
    return doc && { doc: doc, rec: readReceiptNo(ink, w, h, doc, glyphs), w: w, h: h };
  }
  function norm(d) { d = d % 360; return d < 0 ? d + 360 : d; }

  function readBlock(img, blk, glyphs) {
    var s = skew(img, blk), best = null, side = Math.round((Math.max(blk.w, blk.h) + 8) * MM);
    // the printed lines give the angle to within a half-turn; the number settles which way is up
    [0, 180, 90, 270].forEach(function (q, i) {
      if (i >= 2 && best && best.doc.score > .7) return;
      var r = readAt(img, blk.cx, blk.cy, s + q, side, side, glyphs);
      if (r && (!best || r.doc.score > best.doc.score)) { best = r; best.deg = s + q; }
    });
    if (!best) return { deg: norm(s), cx: blk.cx, cy: blk.cy, w: Math.round(PAPER_W * MM), h: Math.round(PAPER_H * MM), doc: '', receipt: '', docSure: false, receiptSure: false, edgeSure: false, read: false };
    var e = edges(img, blk.cx, blk.cy, best.deg, best.doc.x, best.doc.y, side, side);
    var a = best.deg * Math.PI / 180, dx = e.cx - blk.cx, dy = e.cy - blk.cy;
    return { deg: norm(best.deg), cx: e.cx, cy: e.cy, w: e.w, h: e.h, edgeSure: e.sure,
      // where the document number starts, in pixels of the finished crop
      docAt: { x: Math.round(e.w / 2 + best.doc.x - side / 2 - (dx * Math.cos(a) - dy * Math.sin(a))), y: Math.round(e.h / 2 + best.doc.y - side / 2 - (dx * Math.sin(a) + dy * Math.cos(a))) },
      doc: best.doc.text, docSure: best.doc.sure, docScore: best.doc.score,
      receipt: best.rec ? best.rec.text : '', receiptSure: !!best.rec && best.rec.sure, read: true };
  }

  /* find(img, glyphs) → { receipts: [...], skipped: n }
     skipped = printed blocks at least 25 mm across that are not receipts, so the
     page can say so instead of dropping them silently. */
  function find(img, glyphs) {
    var out = [], skipped = 0;
    inkBlocks(img).forEach(function (b) {
      var lo = Math.min(b.w, b.h), hi = Math.max(b.w, b.h);
      if (lo < 45 || hi > 110) { if (hi >= 25 && lo >= 8) skipped++; return; }
      out.push(readBlock(img, b, glyphs));
    });
    out.sort(function (a, b) { return Math.abs(a.cy - b.cy) > 60 * MM ? a.cy - b.cy : a.cx - b.cx; });
    return { receipts: out, skipped: skipped };
  }

  // The straightened receipt, with `pad` mm of the surrounding scan.
  function crop(img, r, pad) {
    var p = Math.round((pad || 0) * MM), w = Math.round(r.w) + 2 * p, h = Math.round(r.h) + 2 * p;
    return { width: w, height: h, data: patch(img, r.cx, r.cy, r.deg, w, h, 'rgba') };
  }

  // ── 6. What a document number must look like ─────────────────────────────
  // office(8) - B.E. date yyyymmdd(8) - 1 - machine(2) - running number(6)
  function checkDoc(s) {
    var m = /^(\d{8})-(\d{4})(\d\d)(\d\d)-(\d)-(\d\d)-(\d{6})$/.exec(s);
    if (!m) return null;
    var y = +m[2] - 543, mo = +m[3], d = +m[4], t = new Date(Date.UTC(y, mo - 1, d));
    if (y < 2000 || y > 2100 || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
    return { office: m[1], date: y + '-' + m[3] + '-' + m[4], machine: m[6], run: m[7] };
  }

  function unpack(b64) {      // glyphs.json → ten unit vectors
    var raw = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary'), N = CELL_W * CELL_H, g = [];
    for (var k = 0; k < 10; k++) {
      var v = new Float32Array(N), m = 0, n = 0, i;
      for (i = 0; i < N; i++) { v[i] = raw.charCodeAt(k * N + i); m += v[i]; }
      m /= N;
      for (i = 0; i < N; i++) { v[i] -= m; n += v[i] * v[i]; }
      n = Math.sqrt(n); for (i = 0; i < N; i++) v[i] /= n;
      g.push(v);
    }
    return g;
  }

  return { DPI: DPI, MM: MM, PAPER_W: PAPER_W, PAPER_H: PAPER_H, CELL_W: CELL_W, CELL_H: CELL_H, DOC_LEN: DOC_LEN, DASHES: DASHES,
    find: find, crop: crop, checkDoc: checkDoc, unpack: unpack, readBlock: readBlock,
    _: { inkBlocks: inkBlocks, skew: skew, patch: patch, locateDoc: locateDoc, cellVec: cellVec } };
});
