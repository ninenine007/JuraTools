// PDF Compressor engine. No DOM: the page, its worker and the tests all load this file.
//   Pixels  resize → sort the page (text / colour / keep) → black and white → dust off → CCITT G4
//   PDF     find the one full-page scan on each page, and swap that image, touching nothing else
(function (root) {
  'use strict';

  // ── CCITT Group 4 (ITU-T T.6) ───────────────────────────
  // Lossless, and far quicker to decode than JBIG2: readers felt the difference.
  var WHITE = '00110101 000111 0111 1000 1011 1100 1110 1111 10011 10100 00111 01000 001000 000011 110100 110101 101010 101011 0100111 0001100 0001000 0010111 0000011 0000100 0101000 0101011 0010011 0100100 0011000 00000010 00000011 00011010 00011011 00010010 00010011 00010100 00010101 00010110 00010111 00101000 00101001 00101010 00101011 00101100 00101101 00000100 00000101 00001010 00001011 01010010 01010011 01010100 01010101 00100100 00100101 01011000 01011001 01011010 01011011 01001010 01001011 00110010 00110011 00110100';
  var WHITE64 = '11011 10010 010111 0110111 00110110 00110111 01100100 01100101 01101000 01100111 011001100 011001101 011010010 011010011 011010100 011010101 011010110 011010111 011011000 011011001 011011010 011011011 010011000 010011001 010011010 011000 010011011';
  var BLACK = '0000110111 010 11 10 011 0011 0010 00011 000101 000100 0000100 0000101 0000111 00000100 00000111 000011000 0000010111 0000011000 0000001000 00001100111 00001101000 00001101100 00000110111 00000101000 00000010111 00000011000 000011001010 000011001011 000011001100 000011001101 000001101000 000001101001 000001101010 000001101011 000011010010 000011010011 000011010100 000011010101 000011010110 000011010111 000001101100 000001101101 000011011010 000011011011 000001010100 000001010101 000001010110 000001010111 000001100100 000001100101 000001010010 000001010011 000000100100 000000110111 000000111000 000000100111 000000101000 000001011000 000001011001 000000101011 000000101100 000001011010 000001100110 000001100111';
  var BLACK64 = '0000001111 000011001000 000011001001 000001011011 000000110011 000000110100 000000110101 0000001101100 0000001101101 0000001001010 0000001001011 0000001001100 0000001001101 0000001110010 0000001110011 0000001110100 0000001110101 0000001110110 0000001110111 0000001010010 0000001010011 0000001010100 0000001010101 0000001011010 0000001011011 0000001100100 0000001100101';
  var LONG64 = ' 00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101 000000010110 000000010111 000000011100 000000011101 000000011110 000000011111';
  function codes(s) { return s.split(' ').map(function (c) { return [parseInt(c, 2), c.length]; }); }
  var TERM = [codes(WHITE), codes(BLACK)], MAKE = [codes(WHITE64 + LONG64), codes(BLACK64 + LONG64)];
  var PASS = [1, 4], HORIZ = [1, 3], VERT = codes('0000010 000010 010 1 011 000011 0000011');   // a1 − b1 = −3 … 3

  // rows[y] = [start, end, start, end, …] of the black runs on that line, end exclusive.
  function encodeG4(rows, w) {
    var out = new Uint8Array(65536), n = 0, acc = 0, bits = 0;
    function put(c) {
      acc = (acc << c[1]) | c[0]; bits += c[1];
      while (bits >= 8) {
        bits -= 8;
        if (n === out.length) { var o = new Uint8Array(n * 2); o.set(out); out = o; }
        out[n++] = acc >>> bits; acc &= (1 << bits) - 1;
      }
    }
    function run(len, colour) {
      while (len >= 2560) { put(MAKE[colour][39]); len -= 2560; }
      if (len >= 64) { put(MAKE[colour][(len >> 6) - 1]); len &= 63; }
      put(TERM[colour][len]);
    }
    var ref = [];
    for (var y = 0; y < rows.length; y++) {
      var cur = rows[y], a0 = -1, colour = 0, i = 0, j = 0;
      while (a0 < w) {
        var a1 = i < cur.length ? cur[i] : w;
        j = Math.max(0, j - 2); if ((j & 1) !== colour) j++;
        while (j < ref.length && ref[j] <= a0) j += 2;
        var b1 = j < ref.length ? ref[j] : w, b2 = j + 1 < ref.length ? ref[j + 1] : w, d = a1 - b1;
        if (b2 < a1) { put(PASS); a0 = b2; }
        else if (d >= -3 && d <= 3) { put(VERT[d + 3]); a0 = a1; colour ^= 1; i++; }
        else {
          var a2 = i + 1 < cur.length ? cur[i + 1] : w;
          put(HORIZ); run(a1 - Math.max(a0, 0), colour); run(a2 - a1, colour ^ 1); a0 = a2; i += 2;
        }
      }
      ref = cur;
    }
    put([1, 12]); put([1, 12]);
    if (bits) put([0, 8 - bits]);
    return out.slice(0, n);
  }

  // ── Rasters { w, h, n: 1 grey | 3 RGB, data } ───────────
  // Area averaging, fed in bands: a 600 DPI page is too big a canvas for some tablets.
  function createResizer(w, h, n, W, H) {
    var data = new Uint8ClampedArray(W * H * n), line = new Float32Array(W * n), sum = new Float32Array(W * n);
    var sx = w / W, sy = h / H, area = 1 / (sx * sy), y = 0, Y = 0;
    var from = new Int32Array(W), to = new Int32Array(W), first = new Float32Array(W), last = new Float32Array(W);
    for (var X = 0; X < W; X++) {
      var a = X * sx, b = Math.min(w, (X + 1) * sx);
      from[X] = Math.floor(a); to[X] = Math.max(from[X], Math.ceil(b - 1e-6) - 1);
      first[X] = Math.min(b, from[X] + 1) - a; last[X] = b - to[X];
    }
    return {
      // px holds `rows` whole source lines, `step` values a pixel (4 = canvas RGBA)
      push: function (px, rows, step) {
        for (var r = 0; r < rows; r++, y++) {
          var base = r * w * step, X, c, i, s;
          for (X = 0; X < W; X++) for (c = 0; c < n; c++) {
            i = base + from[X] * step + c; s = px[i] * first[X];
            if (to[X] > from[X]) { for (var k = from[X] + 1; k < to[X]; k++) { i += step; s += px[i]; } s += px[i + step] * last[X]; }
            line[X * n + c] = s;
          }
          var top = y;
          while (Y < H) {
            var end = Y === H - 1 ? h : (Y + 1) * sy, part = Math.min(end, y + 1) - top;
            for (i = 0; i < line.length; i++) sum[i] += line[i] * part;
            if (end > y + 1 + 1e-6) break;
            for (i = 0, c = Y * W * n; i < sum.length; i++) { data[c + i] = sum[i] * area; sum[i] = 0; }
            Y++; top = end;
            if (top >= y + 1 - 1e-6) break;
          }
        }
      },
      done: function () { return { w: W, h: H, n: n, data: data }; }
    };
  }
  function resize(img, W, H) {
    if (W === img.w && H === img.h) return img;
    var r = createResizer(img.w, img.h, img.n, W, H); r.push(img.data, img.h, img.n); return r.done();
  }
  function grey(img) {
    if (img.n === 1) return img;
    var d = img.data, out = new Uint8ClampedArray(img.w * img.h);
    for (var i = 0, j = 0; i < out.length; i++, j += 3) out[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29 + 128) >> 8;
    return { w: img.w, h: img.h, n: 1, data: out };
  }
  function percentile(hist, total, p) { for (var v = 0, s = 0; v < 256; v++) { s += hist[v]; if (s > total * p) return v; } return 255; }
  function paperLevel(g) {
    var hist = new Uint32Array(256); for (var i = 0; i < g.data.length; i++) hist[g.data[i]]++;
    return Math.max(110, percentile(hist, g.data.length, .9));
  }

  // ── Black and white ─────────────────────────────────────
  // The cut is a share of how white the paper is *there*, so the shadow in a book's gutter
  // stays paper. On clean white paper it is a plain 150. A block that is dark all over is
  // ink, not shadow: its paper is never taken for darker than 0.6 of the page's.
  function cutLines(g, dpi, dark) {
    var B = Math.max(16, Math.round(dpi * .24)), bw = Math.ceil(g.w / B), bh = Math.ceil(g.h / B), paper = paperLevel(g), cut = new Float32Array(bw * bh), hist = new Uint32Array(256);
    for (var by = 0; by < bh; by++) for (var bx = 0; bx < bw; bx++) {
      hist.fill(0); var n = 0;
      for (var y = by * B; y < Math.min(g.h, (by + 1) * B); y += 2) for (var x = bx * B; x < Math.min(g.w, (bx + 1) * B); x += 2) { hist[g.data[y * g.w + x]]++; n++; }
      cut[by * bw + bx] = Math.max(percentile(hist, n, .9), paper * .6) * dark / 255;
    }
    return { size: B, w: bw, h: bh, cut: cut };
  }
  function toRows(g, dpi, dark) {
    var c = cutLines(g, dpi, dark), rows = new Array(g.h), line = new Float32Array(g.w);
    for (var y = 0; y < g.h; y++) {
      var fy = Math.min(c.h - 1, Math.max(0, (y + .5) / c.size - .5)), y0 = Math.floor(fy), y1 = Math.min(c.h - 1, y0 + 1), ty = fy - y0;
      for (var x = 0; x < g.w; x++) {
        var fx = Math.min(c.w - 1, Math.max(0, (x + .5) / c.size - .5)), x0 = fx | 0, x1 = x0 + 1 < c.w ? x0 + 1 : x0, tx = fx - x0;
        line[x] = (c.cut[y0 * c.w + x0] * (1 - tx) + c.cut[y0 * c.w + x1] * tx) * (1 - ty) + (c.cut[y1 * c.w + x0] * (1 - tx) + c.cut[y1 * c.w + x1] * tx) * ty;
      }
      var r = [], on = false, o = y * g.w;
      for (x = 0; x < g.w; x++) if ((g.data[o + x] < line[x]) !== on) { r.push(x); on = !on; }
      if (on) r.push(g.w);
      rows[y] = r;
    }
    return rows;
  }
  // Drop every mark smaller than `min` pixels (touching corners count as joined).
  function despeckle(rows, min) {
    var up = [], area = [], prev = [], pids = [], ids = [], removed = 0;
    function find(i) { while (up[i] !== i) i = up[i] = up[up[i]]; return i; }
    rows.forEach(function (r, y) {
      var mine = [], p = 0;
      for (var k = 0; k < r.length; k += 2) {
        var id = up.length; up.push(id); area.push(r[k + 1] - r[k]); mine.push(id);
        while (p < prev.length && prev[p + 1] < r[k]) p += 2;
        for (var q = p; q < prev.length && prev[q] <= r[k + 1]; q += 2) {
          var a = find(id), b = find(pids[q >> 1]);
          if (a !== b) { up[a] = b; area[b] += area[a]; }
        }
      }
      ids[y] = mine; prev = r; pids = mine;
    });
    for (var i = 0; i < up.length; i++) if (up[i] === i && area[i] < min) removed++;
    if (!removed) return { rows: rows, removed: 0 };
    return { removed: removed, rows: rows.map(function (r, y) {
      var out = [];
      ids[y].forEach(function (id, k) { if (area[find(id)] >= min) out.push(r[k * 2], r[k * 2 + 1]); });
      return out;
    }) };
  }
  function fromRows(rows, w) {
    var d = new Uint8ClampedArray(w * rows.length).fill(255);
    rows.forEach(function (r, y) { for (var k = 0; k < r.length; k += 2) d.fill(0, y * w + r[k], y * w + r[k + 1]); });
    return { w: w, h: rows.length, n: 1, data: d };
  }

  // ── What kind of page is it? ────────────────────────────
  // tone (a picture) > colour > faint (pencil) > text, measured at about 100 DPI in 2 mm cells.
  // Colour scans of plain type are never quite colourless: the three channels sit a hair
  // apart, paper browns towards its edges, spots of age are brown, the lid shows at the rim.
  // Each of those is discounted below; what is left is colour somebody put there.
  function blur(d, W, H, n) {                                       // 5 × 5 mean, 1.3 mm
    var t = new Float32Array(d.length), out = new Uint8ClampedArray(d.length), x, y, c, k, s;
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) for (c = 0; c < n; c++) { for (s = 0, k = -2; k < 3; k++) s += d[(y * W + Math.min(W - 1, Math.max(0, x + k))) * n + c]; t[(y * W + x) * n + c] = s; }
    for (y = 0; y < H; y++) for (x = 0; x < W * n; x++) { for (s = 0, k = -2; k < 3; k++) s += t[Math.min(H - 1, Math.max(0, y + k)) * W * n + x]; out[y * W * n + x] = s / 25; }
    return out;
  }
  // Lay red and blue back over green. Scanners read the three a moment apart, which leaves a
  // coloured edge on black type. One small shift for the whole page, by least squares.
  function align(d, W, H) {
    var out = d;
    [0, 2].forEach(function (c) {
      var sx = 0, sy = 0;
      function at(x, y) {
        var X = Math.min(W - 1.001, Math.max(0, x + sx)), Y = Math.min(H - 1.001, Math.max(0, y + sy)), a = X | 0, b = Y | 0, u = X - a, v = Y - b, o = (b * W + a) * 3 + c, p = o + W * 3;
        return (d[o] * (1 - u) + d[o + 3] * u) * (1 - v) + (d[p] * (1 - u) + d[p + 3] * u) * v;
      }
      for (var turn = 0; turn < 4; turn++) {
        var xx = 0, xy = 0, yy = 0, xe = 0, ye = 0;
        for (var y = 2; y < H - 2; y += 2) for (var x = 2; x < W - 2; x++) {
          var o = (y * W + x) * 3 + 1, gx = (d[o + 3] - d[o - 3]) / 2, gy = (d[o + W * 3] - d[o - W * 3]) / 2;
          if (gx * gx + gy * gy < 400) continue;
          var e = at(x, y) - d[o]; if (Math.abs(e) > 120) continue;
          xx += gx * gx; xy += gx * gy; yy += gy * gy; xe += gx * e; ye += gy * e;
        }
        var det = xx * yy - xy * xy; if (!(det > 1)) return;
        sx -= (yy * xe - xy * ye) / det; sy -= (xx * ye - xy * xe) / det;
        if (!(Math.abs(sx) < 1.6 && Math.abs(sy) < 1.6)) return;    // not a scanner's doing
      }
      if (out === d) out = d.slice();
      for (y = 0; y < H; y++) for (x = 0; x < W; x++) out[(y * W + x) * 3 + c] = at(x, y);
    });
    return out;
  }
  // Cells that touch, as groups, leaving out bands along a side of the sheet (shadow, lid, next page).
  function groups(on, w, h) {
    var seen = new Uint8Array(w * h), out = [];
    for (var i = 0; i < on.length; i++) if (on[i] && !seen[i]) {
      var g = [i], x0 = w, x1 = 0, y0 = h, y1 = 0; seen[i] = 1;
      for (var q = 0; q < g.length; q++) {
        var x = g[q] % w, y = (g[q] - x) / w; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        for (var dy = -1; dy < 2; dy++) for (var dx = -1; dx < 2; dx++) { var X = x + dx, Y = y + dy, j = Y * w + X; if (X >= 0 && Y >= 0 && X < w && Y < h && on[j] && !seen[j]) { seen[j] = 1; g.push(j); } }
      }
      var left = 0, right = 0, top = 0, foot = 0, deep = 0;
      g.forEach(function (j) { var x = j % w, y = (j - x) / w; if (x < 2) left++; if (x > w - 3) right++; if (y < 2) top++; if (y > h - 3) foot++; if (Math.min(x / w, 1 - (x + 1) / w, y / h, 1 - (y + 1) / h) > .16) deep++; });
      var band = Math.max(left, right) > h * .5 || Math.max(top, foot) > w * .5;
      if (!band || deep > g.length * .1) out.push(g);
    }
    return out;
  }
  function classify(img, dpi) {
    var k = Math.min(1, 100 / dpi), s = resize(img, Math.max(1, Math.round(img.w * k)), Math.max(1, Math.round(img.h * k)));
    var n = s.n, W = s.w, H = s.h, mm = dpi * k / 25.4, x, y, c, i;
    var paper = Array.from({ length: n }, function (_, c) { var h = new Uint32Array(256); for (var i = c; i < s.data.length; i += n) h[s.data[i]]++; return Math.max(110, percentile(h, W * H, .85)); });
    // The paper around each spot, 12 mm at a time, may be browner than the sheet as a whole, but only browner
    var T = Math.max(8, Math.round(mm * 12)), tw = Math.ceil(W / T), th = Math.ceil(H / T), tint = new Float32Array(tw * th * n);
    for (var ty = 0; ty < th; ty++) for (var tx = 0; tx < tw; tx++) {
      var q = paper.map(function (p, c) {
        var h = new Uint32Array(256), m = 0;
        for (var y = ty * T; y < Math.min(H, ty * T + T); y++) for (var x = tx * T; x < Math.min(W, tx * T + T); x++) { h[s.data[(y * W + x) * n + c]]++; m++; }
        return Math.min(1, percentile(h, m, .8) / p);
      }), brown = n === 3 && q[0] >= q[1] - .02 && q[1] >= q[2] - .02 && q[2] > .55 && q[0] > .75;
      for (c = 0; c < n; c++) tint[(ty * tw + tx) * n + c] = paper[c] * (brown ? q[c] : 1);
    }
    var d = new Uint8ClampedArray(s.data.length);
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
      var fy = Math.min(th - 1, Math.max(0, (y + .5) / T - .5)), fx = Math.min(tw - 1, Math.max(0, (x + .5) / T - .5)), a = fy | 0, b = fx | 0, a1 = Math.min(th - 1, a + 1), b1 = Math.min(tw - 1, b + 1);
      for (c = 0; c < n; c++) {
        var t = (tint[(a * tw + b) * n + c] * (1 - fx + b) + tint[(a * tw + b1) * n + c] * (fx - b)) * (1 - fy + a) + (tint[(a1 * tw + b) * n + c] * (1 - fx + b) + tint[(a1 * tw + b1) * n + c] * (fx - b)) * (fy - a);
        i = (y * W + x) * n + c; d[i] = s.data[i] * 255 / t;
      }
    }
    var B = Math.max(4, Math.round(mm * 2)), bw = Math.floor(W / B), bh = Math.floor(H / B), g = n === 3 ? grey({ w: W, h: H, n: 3, data: d }).data : d, soft = n === 3 ? blur(align(d, W, H), W, H, 3) : null;
    function middle(x, y, ink) {                                    // is this about where the stroke is darkest?
      for (var Y = Math.max(0, y - 2); Y <= Math.min(H - 1, y + 2); Y++) for (var X = Math.max(0, x - 2); X <= Math.min(W - 1, x + 2); X++) {
        var o = (Y * W + X) * 3; if (255 - Math.min(soft[o], soft[o + 1], soft[o + 2]) > ink * 1.4) return false;
      }
      return true;
    }
    var tone = new Uint8Array(bw * bh), hue = new Uint16Array(bw * bh), kind = new Uint8Array(bw * bh);
    for (var by = 0; by < bh; by++) for (var bx = 0; bx < bw; bx++) {
      var max = 0, lo = 255, hi = 0, sum = 0, pale = 0, tinted = 0, at = by * bw + bx;
      for (y = by * B; y < by * B + B; y++) for (x = bx * B; x < bx * B + B; x++) {
        i = y * W + x; var v = g[i]; if (v > hi) hi = v; if (v < lo) lo = v; sum += v; if (v < 222) pale++;
        if (n === 1) { if (v > max) max = v; continue; }
        // The brightest channel: highlighter over white paper is bright, a photograph is not
        i *= 3; max = Math.max(max, d[i], d[i + 1], d[i + 2]);
        // How coloured the ink is, however thin: blurring lightens a stroke but keeps this ratio,
        // while the red and blue sides of a fringe cancel out in the middle of the stroke.
        var least = Math.min(soft[i], soft[i + 1], soft[i + 2]), most = Math.max(soft[i], soft[i + 1], soft[i + 2]);
        if (255 - least > 26 && most - least > (255 - least) * .3 && middle(x, y, 255 - least)) tinted++;
      }
      var rim = bx * B < W * .08 || (bx + 1) * B > W * .92 || by * B < H * .04 || (by + 1) * B > H * .96;
      tone[at] = max < 215 && sum / (B * B) > 40 ? 1 : 0;           // no paper showing in 2 × 2 mm: not type
      hue[at] = tinted >= B * B / 8 ? tinted : 0;
      // a shadow fades slowly; a pencil line is a step within the 2 mm
      kind[at] = lo < 160 ? 2 : !rim && pale >= B * B * .08 && hi - lo > 40 ? 1 : 0;
    }
    if (groups(tone, bw, bh).some(function (g) { return g.length * 4 > 150; })) return 'tone';      // 1.5 cm² in one piece
    if (groups(hue, bw, bh).some(function (g) { return g.reduce(function (s, j) { return s + hue[j]; }, 0) > 5 * mm * mm; })) return 'colour';    // 5 mm² in one piece: about 3 cm of thin pen
    var faint = 0;                                                  // pale marks with no ink near them
    for (by = 1; by < bh - 1; by++) for (bx = 1; bx < bw - 1; bx++) if (kind[by * bw + bx] === 1) {
      for (var near = false, dy = -1; dy < 2; dy++) for (var dx = -1; dx < 2; dx++) if (kind[(by + dy) * bw + bx + dx] === 2) near = true;
      if (!near) faint++;
    }
    return faint >= 10 ? 'faint' : 'text';
  }

  function blackAndWhite(img, dpi, dark) {
    var d = despeckle(toRows(grey(img), dpi, dark), Math.round(20 * dpi * dpi / 360000));
    return { w: img.w, h: img.h, rows: d.rows, specks: d.removed, bytes: encodeG4(d.rows, img.w) };
  }

  // ── Pictures inside a PDF ───────────────────────────────
  // A camera's “turn me” note and colour profile are not used by PDF readers, but browsers obey them.
  function plainJpeg(b) {
    if (b[0] !== 255 || b[1] !== 0xD8) return null;
    var parts = [b.subarray(0, 2)], p = 2, n = 0, w = 0, h = 0;
    while (p + 4 <= b.length) {
      if (b[p] !== 255) return null;
      var m = b[p + 1]; if (m === 255) { p++; continue; }
      var len = b[p + 2] << 8 | b[p + 3];
      if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) { h = b[p + 5] << 8 | b[p + 6]; w = b[p + 7] << 8 | b[p + 8]; n = b[p + 9]; if (b[p + 4] !== 8) return null; }
      if (m === 0xDA) { parts.push(b.subarray(p)); return n && w && h ? { n: n, w: w, h: h, parts: parts } : null; }
      if (m !== 0xE1 && m !== 0xE2) parts.push(b.subarray(p, p + 2 + len));
      p += 2 + len;
    }
    return null;
  }
  function unpredict(b, w, h, n, predictor) {
    if (predictor < 2) return b.length >= w * h * n ? b : null;
    if (predictor < 10 || b.length < (w * n + 1) * h) return null;
    var row = w * n, out = new Uint8Array(row * h);
    for (var y = 0, s = 0; y < h; y++) {
      var t = b[s++], o = y * row;
      for (var x = 0; x < row; x++, s++) {
        var a = x >= n ? out[o + x - n] : 0, u = y ? out[o + x - row] : 0, c = x >= n && y ? out[o + x - row - n] : 0, v = 0;
        if (t === 1) v = a; else if (t === 2) v = u; else if (t === 3) v = (a + u) >> 1;
        else if (t === 4) { var q = a + u - c, pa = Math.abs(q - a), pb = Math.abs(q - u), pc = Math.abs(q - c); v = pa <= pb && pa <= pc ? a : pb <= pc ? u : c; }
        else if (t) return null;
        out[o + x] = b[s] + v;
      }
    }
    return out;
  }

  // ── Reading a page's drawing instructions ───────────────
  // Only enough of the language to know which picture is drawn where, and whether there is text.
  var OPEN = '()<>[]{}/%'; function space(c) { return c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0; }
  function scan(b, op) {
    var p = 0, args = [], L = b.length;
    while (p < L) {
      var c = b[p];
      if (space(c)) { p++; continue; }
      if (c === 37) { while (p < L && b[p] !== 10 && b[p] !== 13) p++; continue; }
      if (c === 40) { var deep = 0; do { if (b[p] === 92) p++; else if (b[p] === 40) deep++; else if (b[p] === 41) deep--; p++; } while (deep && p < L); args.push(null); continue; }
      if (c === 60 && b[p + 1] !== 60) { while (p < L && b[p] !== 62) p++; p++; args.push(null); continue; }
      if (c === 60 || c === 62) { p += 2; continue; }
      if (c === 91 || c === 93 || c === 123 || c === 125 || c === 41) { p++; continue; }
      var s = p++; while (p < L && !space(b[p]) && OPEN.indexOf(String.fromCharCode(b[p])) < 0) p++;
      var w = ''; for (var i = s; i < p; i++) w += String.fromCharCode(b[i]);
      if (c === 47) { args.push(w); continue; }
      if (/^[-+.\d]/.test(w)) { args.push(parseFloat(w)); continue; }
      if (w === 'BI') {                                              // a picture written into the page itself
        while (p < L && !(b[p] === 73 && b[p + 1] === 68 && space(b[p + 2]) && space(b[p - 1]))) p++;
        p += 3; while (p < L && !(b[p] === 69 && b[p + 1] === 73 && space(b[p - 1]) && (p + 2 >= L || space(b[p + 2])))) p++;
        p += 2;
      }
      op(w, args); args = [];
    }
  }
  function mul(m, n) { return [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]]; }

  function openPdf(P, doc) {
    var ctx = doc.context, N = function (s) { return P.PDFName.of(s); };
    function look(d, k) { return d && d.lookup ? d.lookup(N(k)) : undefined; }
    function num(x) { return x instanceof P.PDFNumber ? x.asNumber() : undefined; }
    function plain(s) { return s instanceof P.PDFRawStream ? P.decodePDFRawStream(s).decode() : s.getContents(); }
    function filters(s) { var f = look(s.dict, 'Filter'); return !f ? [] : f instanceof P.PDFArray ? f.asArray().map(function (x) { return ctx.lookup(x).toString().slice(1); }) : [f.toString().slice(1)]; }

    function walk(bytes, res, m, seen, found) {
      var stack = [], ctm = m;
      scan(bytes, function (op, a) {
        if (op === 'q') stack.push(ctm); else if (op === 'Q') ctm = stack.pop() || ctm;
        else if (op === 'cm' && a.length >= 6) ctm = mul(a.slice(-6), ctm);
        else if (op === 'Tj' || op === 'TJ' || op === "'" || op === '"') found.text = true;
        else if (op === 'Do') {
          var xs = look(res, 'XObject'), ref = xs && xs.get(N(String(a[a.length - 1]).slice(1).replace(/#([0-9a-f]{2})/gi, function (_, h) { return String.fromCharCode(parseInt(h, 16)); }))), x = ref && ctx.lookup(ref);
          if (!x || !x.dict) return;
          var type = String(look(x.dict, 'Subtype'));
          if (type === '/Image') found.images.push({ ref: ref, stream: x, m: ctm });
          else if (type === '/Form' && seen.indexOf(x) < 0) {
            var fm = look(x.dict, 'Matrix'); fm = fm ? fm.asArray().map(function (v) { return num(ctx.lookup(v)); }) : [1, 0, 0, 1, 0, 0];
            walk(plain(x), look(x.dict, 'Resources') || res, mul(fm, ctm), seen.concat(x), found);
          }
        }
      });
    }
    function contents(page) {
      var c = page.node.Contents(); if (!c) return new Uint8Array();
      var list = c instanceof P.PDFArray ? c.asArray().map(function (r) { return ctx.lookup(r); }) : [c], out = [], n = 0;
      list.forEach(function (s) { var b = plain(s); out.push(b); n += b.length + 1; });
      var all = new Uint8Array(n).fill(10); n = 0; out.forEach(function (b) { all.set(b, n); n += b.length + 1; });
      return all;
    }
    // → { why } to leave the picture alone, or its pixels: { jpeg | raw, w, h, n }
    function pixels(s) {
      var d = s.dict, f = filters(s), last = f[f.length - 1], w = num(look(d, 'Width')), h = num(look(d, 'Height'));
      if (/^(CCITTFaxDecode|JBIG2Decode)$/.test(last)) return { why: 'mono' };
      if (String(look(d, 'ImageMask')) === 'true' || look(d, 'SMask') || look(d, 'Mask')) return { why: 'layered' };
      if (last === 'JPXDecode') return { why: 'format' };
      if (num(look(d, 'BitsPerComponent')) === 1) return { why: 'mono' };
      if (look(d, 'Decode') && !/^\[ (0 1 ?)+\]$/.test(look(d, 'Decode').toString())) return { why: 'format' };
      var cs = look(d, 'ColorSpace'), name = cs instanceof P.PDFArray ? ctx.lookup(cs.get(0)).toString() : String(cs), n = /Gray$/.test(name) ? 1 : /RGB$/.test(name) ? 3 : name === '/ICCBased' ? num(look(ctx.lookup(cs.get(1)).dict, 'N')) : 0;
      if (n !== 1 && n !== 3) return { why: 'format' };
      if (last === 'DCTDecode') {
        var bytes = s.getContents();
        if (f.length > 1) {
          var inner = P.PDFDict.withContext(ctx); inner.set(N('Filter'), ctx.obj(f.slice(0, -1)));
          bytes = P.decodePDFRawStream(P.PDFRawStream.of(inner, bytes)).decode();
        }
        var j = plainJpeg(bytes);
        return j && j.n === n && j.w === w && j.h === h ? { jpeg: j.parts, w: w, h: h, n: n } : { why: 'format' };
      }
      if (num(look(d, 'BitsPerComponent')) !== 8 || f.some(function (x) { return !/^(FlateDecode|LZWDecode|ASCII85Decode|ASCIIHexDecode|RunLengthDecode)$/.test(x); })) return { why: 'format' };
      var dp = look(d, 'DecodeParms'); if (dp instanceof P.PDFArray) dp = ctx.lookup(dp.get(dp.size() - 1));
      var raw = unpredict(plain(s), w, h, n, num(look(dp, 'Predictor')) || 1);
      return raw ? { raw: raw, w: w, h: h, n: n } : { why: 'format' };
    }

    // One entry a page: { ref, dpi, w, h, turn, text } for a scan, { why, text } otherwise.
    function survey(i) {
      var page = doc.getPage(i), box = page.getCropBox(), found = { text: false, images: [] };
      try { walk(contents(page), page.node.Resources(), [1, 0, 0, 1, 0, 0], [], found); } catch (e) { return { why: 'unread', text: found.text }; }
      var full = found.images.filter(function (x) {
        var m = x.m, xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]], ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]];
        var W = Math.min(box.x + box.width, Math.max.apply(0, xs)) - Math.max(box.x, Math.min.apply(0, xs)), H = Math.min(box.y + box.height, Math.max.apply(0, ys)) - Math.max(box.y, Math.min.apply(0, ys));
        return W > 0 && H > 0 && W * H > .8 * box.width * box.height;
      });
      if (!found.images.length || !full.length) return { why: 'notscan', text: found.text };
      if (full.length > 1 || !(full[0].ref instanceof P.PDFRef)) return { why: 'layered', text: found.text };
      var x = full[0], w = num(look(x.stream.dict, 'Width')), m = x.m;
      var turn = Math.round(Math.atan2(-m[1], m[0]) * 2 / Math.PI) * 90 + page.getRotation().angle;
      return { ref: x.ref, dpi: w / (Math.hypot(m[0], m[1]) / 72), w: w, h: num(look(x.stream.dict, 'Height')), size: x.stream.getContentsSize(), turn: ((turn % 360) + 360) % 360, text: found.text };
    }

    // swaps: [{ ref, type: 'g4' | 'jpeg', w, h, bytes }]. The document is put back as it was afterwards.
    async function write(swaps) {
      var before = [];
      try {
        swaps.forEach(function (s) {
          var old = ctx.lookup(s.ref); before.push([s.ref, old]);
          var d = { Type: 'XObject', Subtype: 'Image', Width: s.w, Height: s.h };
          if (s.type === 'g4') Object.assign(d, { BitsPerComponent: 1, ColorSpace: 'DeviceGray', Filter: 'CCITTFaxDecode', DecodeParms: { K: -1, Columns: s.w, Rows: s.h } });
          else Object.assign(d, { BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'DCTDecode' });
          var made = ctx.stream(s.bytes, d);
          if (s.type !== 'g4' && s.n === 3) made.dict.set(N('ColorSpace'), old.dict.get(N('ColorSpace')));
          ['StructParent', 'OC'].forEach(function (k) { var v = old.dict.get(N(k)); if (v) made.dict.set(N(k), v); });
          ctx.assign(s.ref, made);
        });
        ctx.enumerateIndirectObjects().forEach(function (e) {        // drawing instructions some scanners leave unpacked
          var s = e[1]; if (!(s instanceof P.PDFRawStream) || s.dict.get(N('Filter')) || s.dict.get(N('Type')) || s.contents.length < 200) return;
          var z = ctx.flateStream(s.contents); if (z.contents.length >= s.contents.length) return;
          s.dict.entries().forEach(function (kv) { if (kv[0] !== N('Length')) z.dict.set(kv[0], kv[1]); });
          ctx.assign(e[0], z);
        });
        return await doc.save({ useObjectStreams: true, updateFieldAppearances: false });
      } finally { before.forEach(function (b) { ctx.assign(b[0], b[1]); }); }
    }
    return { pages: doc.getPageCount(), survey: survey, pixels: function (ref) { return pixels(ctx.lookup(ref)); }, write: write };
  }

  // “1-20, 35, ๔๐–๕๒” → { pages: [1, 2, …], bad: [the parts that are not pages of this file] }
  function parsePages(text, count) {
    var on = {}, bad = [];
    text.replace(/[๐-๙]/g, function (c) { return c.charCodeAt(0) - 0x0E50; }).replace(/\s*(?:-|–|—|ถึง)\s*/g, '-').split(/[\s,;]+/).filter(Boolean).forEach(function (part) {
      var m = /^(\d+)(?:-(\d+))?$/.exec(part), a = m && +m[1], b = m && +(m[2] || m[1]);
      if (!m || !a || !b || Math.max(a, b) > count) { bad.push(part); return; }
      for (var i = Math.min(a, b); i <= Math.max(a, b); i++) on[i] = 1;
    });
    return { pages: Object.keys(on).map(Number), bad: bad };
  }

  // ── ZIP, stored: the PDFs inside are compressed already ─
  function zip(files) {
    var table = zip.t || (zip.t = Array.from({ length: 256 }, function (_, n) { for (var k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; }));
    function crc(b) { for (var c = ~0, i = 0; i < b.length; i++) c = table[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; }
    function rec(l) { var b = []; l.forEach(function (x) { for (var i = 0, v = x[0]; i < x[1]; i++) { b.push(v % 256); v = Math.floor(v / 256); } }); return new Uint8Array(b); }
    var out = [], dir = [], pos = 0, d = new Date(), t = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), dt = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    files.forEach(function (f) {
      var name = new TextEncoder().encode(f.name), n = f.data.length, common = [[20, 2], [0x0800, 2], [0, 2], [t, 2], [dt, 2], [crc(f.data), 4], [n, 4], [n, 4], [name.length, 2], [0, 2]], h = rec([[0x04034b50, 4]].concat(common));
      dir.push(rec([[0x02014b50, 4], [20, 2]].concat(common, [[0, 2], [0, 2], [0, 2], [0, 4], [pos, 4]])), name);
      out.push(h, name, f.data); pos += h.length + name.length + n;
    });
    var size = dir.reduce(function (s, x) { return s + x.length; }, 0);
    return out.concat(dir, [rec([[0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [size, 4], [pos, 4], [0, 2]])]);
  }

  root.PdfCompressor = { encodeG4: encodeG4, createResizer: createResizer, resize: resize, grey: grey, classify: classify, toRows: toRows, despeckle: despeckle, fromRows: fromRows, blackAndWhite: blackAndWhite, plainJpeg: plainJpeg, unpredict: unpredict, scan: scan, openPdf: openPdf, parsePages: parsePages, zip: zip };
})(typeof self !== 'undefined' ? self : globalThis);
