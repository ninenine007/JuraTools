/* Scan Cropper — finds the pieces lying on a scanned page and straightens them.
   Pure: pixels in, objects out. Runs in a worker on the page and in node for the tests.

   find()  takes the page at 127 dpi (5 px per mm) and returns one quad per piece, in mm.
   warp()  takes a region of the page at any resolution and returns the straightened piece.

   A quad is four corners [x, y] in mm: top-left, top-right, bottom-right, bottom-left. */
(function (root) {
  'use strict';

  var PX = 5;                    // px per mm while finding
  var DPI = PX * 25.4;           // 127
  var MIN_SIDE = 9;              // mm: anything thinner is dust, a shadow or a stray line
  var SCRAP = 4;                 // mm: the least that may be cut off, such as the corner of a neighbour
  var SHEETS = [[297, 210], [250, 176], [210, 148], [148, 105], [90, 55], [90, 54], [76, 76]];
  var SOLID = 0.8;               // share of its rectangle that a solid piece covers
  var CARD = [85.6, 54];         // ISO/IEC 7810 ID-1

  // ── Rasters ──────────────────────────────────────────────────────────────
  function boxBlur(a, w, h, r) {
    var t = new Float32Array(w * h), o = new Float32Array(w * h), n = 2 * r + 1, x, y, s, i;
    for (y = 0; y < h; y++) {
      for (s = 0, i = -r; i <= r; i++) s += a[y * w + Math.min(w - 1, Math.max(0, i))];
      for (x = 0; x < w; x++) { t[y * w + x] = s / n; s += a[y * w + Math.min(w - 1, x + r + 1)] - a[y * w + Math.max(0, x - r)]; }
    }
    for (x = 0; x < w; x++) {
      for (s = 0, i = -r; i <= r; i++) s += t[Math.min(h - 1, Math.max(0, i)) * w + x];
      for (y = 0; y < h; y++) { o[y * w + x] = s / n; s += t[Math.min(h - 1, y + r + 1) * w + x] - t[Math.max(0, y - r) * w + x]; }
    }
    return o;
  }
  // Square structuring element, side 2r+1. `v` = 1 dilates; `v` = 0 erodes (dilates the zeros).
  // Outside the page counts as the opposite of `v`, so a piece at the edge keeps its shape.
  function spread(m, w, h, r, v) {
    if (r < 1) return m;
    var t = new Uint8Array(m.length), o = new Uint8Array(m.length), x, y, last, i, n = 1 - v;
    function line(src, dst, start, step, len) {
      for (i = 0; i < len; i++) dst[start + i * step] = n;
      for (last = -1e9, i = 0; i < len; i++) { if (src[start + i * step] === v) last = i; if (i - last <= r) dst[start + i * step] = v; }
      for (last = 1e9, i = len - 1; i >= 0; i--) { if (src[start + i * step] === v) last = i; if (last - i <= r) dst[start + i * step] = v; }
    }
    for (y = 0; y < h; y++) line(m, t, y * w, 1, w);
    for (x = 0; x < w; x++) line(t, o, x, w, h);
    return o;
  }
  function label(m, w, h, want) {          // 4-connected areas where m === want
    var lab = new Int32Array(m.length), stack = [], sizes = [0], n = 0;
    for (var i = 0; i < m.length; i++) {
      if (m[i] !== want || lab[i]) continue;
      lab[i] = ++n; stack.push(i); var c = 0;
      while (stack.length) {
        var p = stack.pop(), x = p % w; c++;
        if (x > 0 && m[p - 1] === want && !lab[p - 1]) { lab[p - 1] = n; stack.push(p - 1); }
        if (x < w - 1 && m[p + 1] === want && !lab[p + 1]) { lab[p + 1] = n; stack.push(p + 1); }
        if (p >= w && m[p - w] === want && !lab[p - w]) { lab[p - w] = n; stack.push(p - w); }
        if (p < m.length - w && m[p + w] === want && !lab[p + w]) { lab[p + w] = n; stack.push(p + w); }
      }
      sizes.push(c);
    }
    return { lab: lab, n: n, sizes: sizes };
  }
  function fillHoles(m, w, h) {
    var L = label(m, w, h, 0), open = new Uint8Array(L.n + 1), x, y;
    for (x = 0; x < w; x++) { open[L.lab[x]] = 1; open[L.lab[(h - 1) * w + x]] = 1; }
    for (y = 0; y < h; y++) { open[L.lab[y * w]] = 1; open[L.lab[y * w + w - 1]] = 1; }
    var o = m.slice();
    for (var i = 0; i < m.length; i++) if (!m[i] && !open[L.lab[i]]) o[i] = 1;
    return o;
  }

  // ── What is the glass, and what is lying on it ───────────────────────────
  // The background is whatever colour runs round the rim of the page: a white lid, the dark
  // of an open one, or a sheet of coloured paper laid over the pieces. A sheet that does not
  // reach every side leaves two or three such colours.
  function grounds(img) {
    var w = img.width, h = img.height, d = img.data, e = Math.round(2 * PX), k = Math.round(4 * PX), px = [], out = [];   // 2 to 4 mm in: some scans have a blank margin
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
      if (x < e || y < e || x >= w - e || y >= h - e) continue;
      if (x >= k && y >= k && x < w - k && y < h - k) { x = w - k - 1; continue; }
      var i = (y * w + x) * 4; px.push([d[i], d[i + 1], d[i + 2]]);
    }
    for (var n = px.length, left = px; out.length < 3;) {
      var bin = {}, top = null;
      left.forEach(function (p) { var b = (p[0] >> 4) * 256 + (p[1] >> 4) * 16 + (p[2] >> 4); bin[b] = (bin[b] || 0) + 1; if (!top || bin[b] > bin[top]) top = b; });
      if (top === null) break;
      var c = [(top >> 8) * 16 + 8, (top >> 4 & 15) * 16 + 8, (top & 15) * 16 + 8], hist = [0, 1, 2].map(function () { return new Uint32Array(256); }), got = 0;
      left = left.filter(function (p) { if (far(p[0], p[1], p[2], c) > 26) return true; got++; hist[0][p[0]]++; hist[1][p[1]]++; hist[2][p[2]]++; return false; });
      if (got < 0.1 * n) break;
      out.push(hist.map(function (H) { for (var a = 0, v = 0; v < 255; v++) if ((a += H[v]) >= got / 2) break; return v; }));
      if (Math.max.apply(0, out[0]) < 60) break;    // dark glass: light at the rim is only leaking in
    }
    return out;
  }
  function far(a, b, c, g) { return Math.max(Math.abs(a - g[0]), Math.abs(b - g[1]), Math.abs(c - g[2])); }

  // ink: what is not background. strong: the same without shadows, where that can be told.
  function inkMap(img) {
    var w = img.width, h = img.height, d = img.data, n = w * h, i, c, G = grounds(img), v = new Float32Array(n), M = { w: w, h: h };
    M.kind = !G.length ? 'white' : Math.max.apply(0, G[0]) < 60 ? 'dark' : Math.min.apply(0, G[0]) > 222 && G.length < 2 ? 'white' : 'colour';
    M.dark = M.kind === 'dark';
    if (M.dark) {
      for (i = 0; i < n; i++) v[i] = Math.max(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
      var lows = new Uint32Array(256), acc = 0, med = 0, dark = 0;
      for (i = 0; i < n; i++) if (v[i] < 40) { lows[v[i]]++; dark++; }
      for (; med < 40 && acc < dark / 2; med++) acc += lows[med];
      M.ink = over(boxBlur(v, w, h, 2), med + 23); M.strong = M.ink; return M;
    }
    if (M.kind === 'white') {
      var hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
      for (i = 0; i < n; i++) for (c = 0; c < 3; c++) hist[c][d[i * 4 + c]]++;
      var bg = hist.map(function (H) { var b = 200; for (var j = 200; j < 256; j++) if (H[j] >= H[b]) b = j; return b; });
      for (i = 0; i < n; i++) v[i] = Math.max(bg[0] - d[i * 4], bg[1] - d[i * 4 + 1], bg[2] - d[i * 4 + 2], 0);
      v = boxBlur(v, w, h, 1); M.ink = over(v, 12); M.strong = over(v, 30); M.hair = hairlines(img);
      var rim = Math.round(1.2 * PX);              // the lid's own shadow round the glass
      for (i = 0; i < n; i++) if (i % w < rim || i % w >= w - rim || i < rim * w || i >= n - rim * w) M.ink[i] = M.strong[i] = 0;
      return M;
    }
    // Coloured or mixed: near one of the colours, and joined to the rim through that colour.
    var ink = new Uint8Array(n).fill(1);
    G.forEach(function (g) {
      var u = new Float32Array(n); for (var i = 0; i < n; i++) u[i] = far(d[i * 4], d[i * 4 + 1], d[i * 4 + 2], g);
      var m = over(boxBlur(u, w, h, 1), G.length > 1 ? 16 : 24), L = label(m, w, h, 0), rim = new Uint8Array(L.n + 1), x, y;
      for (x = 0; x < w; x++) rim[L.lab[x]] = rim[L.lab[n - w + x]] = 1;
      for (y = 0; y < h; y++) rim[L.lab[y * w]] = rim[L.lab[y * w + w - 1]] = 1;
      for (i = 0; i < n; i++) if (L.lab[i] && rim[L.lab[i]]) ink[i] = 0;
    });
    M.ink = M.strong = ink;
    if (G.some(function (g) { return Math.min.apply(0, g) > 235; })) M.hair = hairlines(img);
    return M;
  }
  // What rectangles are fitted to: pieces without their shadows, holes filled.
  function body(M, edges) {
    var b = fillHoles(M.strong, M.w, M.h);
    if (edges && M.hair) for (var i = 0; i < b.length; i++) if (M.hair[i]) b[i] = 1;
    return b;
  }
  function over(v, lim) { var o = new Uint8Array(v.length); for (var i = 0; i < v.length; i++) if (v[i] > lim) o[i] = 1; return o; }

  // White paper on a white lid: its edge still throws a hairline of shadow, a few levels
  // darker than either side. Found as what a small closing fills in, and kept where it runs
  // on for 8 mm or more.
  function hairlines(img) {
    var w = img.width, h = img.height, d = img.data, n = w * h, g = new Float32Array(n), i, r = 3;
    for (i = 0; i < n; i++) g[i] = Math.min(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
    function run(a, max, across) {                 // running extreme over 2r+1
      var o = new Float32Array(n), st = across ? 1 : w;
      for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
        var p = y * w + x, at = across ? x : y, len = across ? w : h, e = a[p];
        for (var k = -r; k <= r; k++) if (at + k >= 0 && at + k < len) { var q = a[p + k * st]; if (max ? q > e : q < e) e = q; }
        o[p] = e;
      }
      return o;
    }
    var sm = boxBlur(g, w, h, 1), cl = run(run(run(run(sm, 1, 1), 1, 0), 0, 1), 0, 0), m = new Uint8Array(n);
    for (i = 0; i < n; i++) if (cl[i] - sm[i] > 2.2) m[i] = 1;
    var L = label(spread(m, w, h, 1, 1), w, h, 1), box = [], x, y;
    for (i = 0; i < n; i++) { var id = L.lab[i]; if (!id) continue; x = i % w; y = (i / w) | 0; var b = box[id] || (box[id] = [x, y, x, y]); if (x < b[0]) b[0] = x; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; }
    for (i = 0; i < n; i++) { var q = box[L.lab[i]]; m[i] = m[i] && q && Math.max(q[2] - q[0], q[3] - q[1]) >= 8 * PX ? 1 : 0; }
    for (i = 0, r = Math.round(1.5 * PX); i < n; i++) if (m[i] && (i % w < r || i % w >= w - r || i < r * w || i >= n - r * w)) m[i] = 0;   // the lid's own edge
    return m;
  }

  // Fainter still: a step in tone of two or three levels out of 255. Too little to see in
  // one pixel, but it runs straight, so it
  // is looked for as the average along 5 mm, every 5 degrees, at half the resolution. What
  // is found is kept where it runs on for 14 mm or more.
  function faint(img) {
    var w = img.width >> 1, h = img.height >> 1, W = img.width, d = img.data, g = new Float32Array(w * h), x, y, i, a, p, s, F = 6;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      for (s = 0, i = 0; i < 4; i++) { p = ((2 * y + (i >> 1)) * W + 2 * x + (i & 1)) * 4; s += Math.min(d[p], d[p + 1], d[p + 2]); }
      g[y * w + x] = Math.max(225, s / 4);         // print must not drown the edge beside it
    }
    var m = new Uint8Array(w * h), best = new Float32Array(w * h), dirs = [];
    for (var o = 0; o < 2; o++) for (a = -45; a < 45; a += 5) {
      // sm: mean along the line, then compared with its neighbours across
      var t = Math.tan(a * Math.PI / 180), sh = [], sm = new Float32Array(w * h), st = o ? w : 1, c, my = F + 4, dir = dirs.length + 1;
      for (i = -F; i <= F; i++) sh.push(o ? i + Math.round(i * t) * w : i * w + Math.round(i * t));
      for (y = F; y < h - F; y++) for (x = F; x < w - F; x++) { p = y * w + x; for (s = 0, i = 0; i < sh.length; i++) s += g[p + sh[i]]; sm[p] = s / sh.length; }
      for (y = my; y < h - my; y++) for (x = my; x < w - my; x++) {
        p = y * w + x; c = sm[p]; var l = (sm[p - 2 * st] + sm[p - 3 * st]) / 2, u = (sm[p + 2 * st] + sm[p + 3 * st]) / 2;
        var step = Math.abs(sm[p - st] - sm[p + st]), dip = Math.min(l, u) - c;
        // a step counts only where the tone is level on both sides of it: shading is not
        if (dip > 1.3 || step > 1.3 && step > 2.5 * Math.max(Math.abs(sm[p - st] - sm[p - 3 * st]), Math.abs(sm[p + st] - sm[p + 3 * st]))) { s = Math.max(dip, step); if (s > best[p]) { best[p] = s; m[p] = dir; } }
      }
      dirs.push(o);
    }
    var kept = new Uint8Array(w * h), lines = [];
    dirs.forEach(function (o, k) {               // each point goes with the direction it answers to best; neighbours count too
      var hit = new Uint8Array(w * h), n = dirs.length;
      for (p = 0; p < hit.length; p++) if (m[p]) { c = Math.abs(m[p] - 1 - k); if (Math.min(c, n - c) <= 1) hit[p] = 1; }
      var L = label(spread(hit, w, h, 1, 1), w, h, 1), lo = new Int32Array(L.n + 1).fill(1e9), hi = new Int32Array(L.n + 1).fill(-1);
      for (p = 0; p < hit.length; p++) if ((i = L.lab[p])) { c = o ? p % w : (p / w) | 0; if (c < lo[i]) lo[i] = c; if (c > hi[i]) hi[i] = c; }
      for (p = 0; p < hit.length; p++) if (hit[p] && hi[L.lab[p]] - lo[L.lab[p]] > 7 * PX) kept[p] = 1;
      var sum = [];                                // each run as a straight line: its middle, angle and ends
      for (p = 0; p < hit.length; p++) if (hit[p] && kept[p] && hi[i = L.lab[p]] - lo[i] > 7 * PX) { var q = sum[i] || (sum[i] = [0, 0, 0, 0, 0, 0, [], 0]); q[7] += best[p]; x = p % w; y = (p / w) | 0; q[0]++; q[1] += x; q[2] += y; q[3] += x * x; q[4] += y * y; q[5] += x * y; q[6].push(x, y); }
      sum.forEach(function (q) {
        var n = q[0], X = q[1] / n, Y = q[2] / n, xx = q[3] / n - X * X, yy = q[4] / n - Y * Y, xy = q[5] / n - X * Y, t = Math.atan2(2 * xy, xx - yy) / 2, c = Math.cos(t), s = Math.sin(t), a = 1e9, b = -1e9;
        if (xx * s * s + yy * c * c - 2 * xy * s * c > 9) return;           // not a line
        for (var j = 0; j < q[6].length; j += 2) { var u = (q[6][j] - X) * c + (q[6][j + 1] - Y) * s; if (u < a) a = u; if (u > b) b = u; }
        // averaging carries a line past its ends, the further the darker it is
        var dark = q[7] / n, past = F * Math.max(0, 1 - 2.6 / dark);
        lines.push({ x: 2 * X + 1, y: 2 * Y + 1, t: t, a: 2 * (a + past), b: 2 * (b - past), dark: dark });
      });
    });
    var out = new Uint8Array(W * img.height), e = PX;                   // e, at half size, is 2 mm: the lid's own edge
    for (y = e; y < h - e; y++) for (x = e; x < w - e; x++) if (kept[y * w + x]) { p = 2 * y * W + 2 * x; out[p] = out[p + 1] = out[p + W] = out[p + W + 1] = 1; }
    out.lines = lines; out.force = best; out.half = w; return out;
  }

  // The other way to tell the glass from the pieces, for a background that is lit unevenly:
  // start at the rim and spread over everything that changes gradually. A piece is what a
  // sharp edge kept out.
  function flood(img) {
    var w = img.width, h = img.height, d = img.data, n = w * h, bar = new Uint8Array(n), x, y, p, c, e = Math.round(1.6 * PX);
    for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
      p = (y * w + x) * 4;
      for (c = 0; c < 3; c++) if (Math.abs(d[p - 4 + c] - d[p + 4 + c]) > 11 || Math.abs(d[p - w * 4 + c] - d[p + w * 4 + c]) > 11) { bar[y * w + x] = 1; break; }
    }
    bar = spread(bar, w, h, 1, 1);
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) if (x < e || y < e || x >= w - e || y >= h - e) bar[y * w + x] = 0;
    var L = label(bar, w, h, 0), out = new Uint8Array(n), rim = L.lab[0];   // the rim is one area, and joins whatever touches it
    for (p = 0; p < n; p++) if (L.lab[p] !== rim) out[p] = 1;
    return out;
  }
  // The share of a frame's outline that has a sharp edge in the picture under it.
  function outline(img, q) {
    var w = img.width, h = img.height, d = img.data, hit = 0, all = 0;
    for (var i = 0; i < 4; i++) {
      var a = q[i], b = q[(i + 1) % 4], len = dist(a, b), ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
      for (var t = 0.08 * len; t < 0.92 * len; t += 1) {
        var v = [], top = 0;
        for (var o = -6; o <= 6; o++) { var x = Math.min(w - 1, Math.max(0, Math.round((a[0] + ux * t) * PX - uy * o))), y = Math.min(h - 1, Math.max(0, Math.round((a[1] + uy * t) * PX + ux * o))); v.push((y * w + x) * 4); }
        for (o = 0; o < 11; o++) for (var c = 0; c < 3; c++) top = Math.max(top, Math.abs(d[v[o] + c] - d[v[o + 2] + c]));
        all++; if (top > 11) hit++;
      }
    }
    return hit / all;
  }

  // ── Fitting a rectangle ──────────────────────────────────────────────────
  // Only the first and last pixel of each row can be on the hull. `on(j)` picks points.
  function ends(p, on) {
    var q = [], y0 = 1e9, y1 = -1, j, y; for (j = 1; j < p.length; j += 2) { if (p[j] < y0) y0 = p[j]; if (p[j] > y1) y1 = p[j]; }
    if (y1 < 0) return q;
    var lo = new Int32Array(y1 - y0 + 1).fill(1e9), hi = new Int32Array(y1 - y0 + 1).fill(-1);
    for (j = 0; j < p.length; j += 2) {
      var x = p[j]; y = p[j + 1] - y0; if (x >= lo[y] && x <= hi[y] || on && !on(x, p[j + 1])) continue;
      if (x < lo[y]) lo[y] = x; if (x > hi[y]) hi[y] = x;
    }
    for (y = 0; y < lo.length; y++) if (hi[y] >= 0) { q.push([lo[y], y + y0]); if (hi[y] > lo[y]) q.push([hi[y], y + y0]); }
    return q;
  }
  function hull(q) {
    q.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    function half(l) {
      var s = [];
      l.forEach(function (c) {
        while (s.length > 1) { var a = s[s.length - 2], b = s[s.length - 1]; if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) <= 0) s.pop(); else break; }
        s.push(c);
      });
      s.pop(); return s;
    }
    return q.length < 3 ? q : half(q).concat(half(q.slice().reverse()));
  }
  function minRect(p, on) {                       // smallest rectangle round the points; angle in (-45°, 45°]
    var H = hull(ends(p, on)), best = null;
    if (H.length < 3) return null;
    for (var i = 0; i < H.length; i++) {
      var a = H[i], b = H[(i + 1) % H.length], t = Math.atan2(b[1] - a[1], b[0] - a[0]);
      t = ((t % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2); if (t > Math.PI / 4) t -= Math.PI / 2;
      var r = extent(H, t); r.area = (r.u1 - r.u0) * (r.v1 - r.v0);
      if (!best || r.area < best.area) best = r;
    }
    for (var k = 0, a2 = 0; k < H.length; k++) { var m = H[k], n = H[(k + 1) % H.length]; a2 += m[0] * n[1] - n[0] * m[1]; }
    best.fill = Math.abs(a2) / 2 / best.area;     // how much of the rectangle the outline takes up
    best.H = [].concat.apply([], H); return best;
  }
  function extent(H, t) {
    var c = Math.cos(t), s = Math.sin(t), r = { t: t, u0: 1e9, u1: -1e9, v0: 1e9, v1: -1e9 };
    H.forEach(function (q) {
      var u = q[0] * c + q[1] * s, v = -q[0] * s + q[1] * c;
      if (u < r.u0) r.u0 = u; if (u > r.u1) r.u1 = u; if (v < r.v0) r.v0 = v; if (v > r.v1) r.v1 = v;
    });
    return r;
  }
  // ── Sheets known by their edges alone ────────────────────────────────────
  // The faint edges come broken, and a side may be missing. So rectangles are supposed from
  // the lines there are, two parallel ones or two that meet, and each is judged by how much
  // of its four sides has a line under it. Lines alone are poor proof, so a sheet of a size
  // that paper comes in is believed on two sides, and any other only on nearly all four.
  function sheets(hair, ink, w, h, keep, blocked) {
    function mark(x, y) { x = Math.round(x); y = Math.round(y); return x >= 0 && y >= 0 && x < w && y < h && ink[y * w + x]; }
    // A row of print answers as a line too, but it has gaps, and ink a millimetre to the side.
    function print(l) {
      var c = Math.cos(l.t), s = Math.sin(l.t), n = 0, k = 0, on = 0;
      for (var a = l.a; a <= l.b; a += 3) { n++; for (var j = -2; j <= 2; j++) if (mark(l.x + c * a - s * j, l.y + s * a + c * j)) { on++; break; } }
      if (on > 0.85 * n) return false;
      for (a = l.a; a <= l.b; a += 3) for (var o = 5; o <= 8; o++) if (mark(l.x + c * a - s * o, l.y + s * a + c * o) || mark(l.x + c * a + s * o, l.y + s * a - c * o)) { k++; break; }
      return k > 0.3 * n;
    }
    var lines = hair.lines.filter(function (l) { return l.b - l.a > 8 * PX && keep(l) && !print(l); }), found = [];
    function ends2(l) { var c = Math.cos(l.t), s = Math.sin(l.t); return [[l.x + c * l.a, l.y + s * l.a], [l.x + c * l.b, l.y + s * l.b]]; }
    function backed(x0, y0, x1, y1) {              // share of this side with a line within 0.6 mm
      var len = Math.hypot(x1 - x0, y1 - y0), n = Math.max(4, Math.round(len / PX)), nx = -(y1 - y0) / len, ny = (x1 - x0) / len, got = 0, dark = 0, cut = 0;
      for (var i = 0, hit; i < n; i++, cut += hit ? 0 : mark(x, y) ? 1 : 0) for (var x = x0 + (x1 - x0) * (i + 0.5) / n, y = y0 + (y1 - y0) * (i + 0.5) / n, o = -3 + (hit = 0); o <= 3; o++) {
        var X = Math.round(x + nx * o), Y = Math.round(y + ny * o); if (X >= 0 && Y >= 0 && X < w && Y < h && hair[Y * w + X]) { got++; hit = 1; dark += hair.force[(Y >> 1) * hair.half + (X >> 1)]; break; }
      }
      return { on: got / n, dark: got ? dark / got : 0, cut: cut / n };
    }
    // Averaging leaves a pale echo on either side of a dark line.
    lines = lines.filter(function (l) {
      return !lines.some(function (o) {
        if (o.dark < 3 * l.dark || Math.abs(Math.atan(Math.tan(o.t - l.t))) > 0.05) return false;
        var x = l.x - o.x, y = l.y - o.y, u = x * Math.cos(o.t) + y * Math.sin(o.t); return Math.abs(-x * Math.sin(o.t) + y * Math.cos(o.t)) < 4.5 * PX && u > o.a - PX && u < o.b + PX;
      });
    });
    // Which way the sheets lie from their dark sides: towards the print. One answer for the
    // upright lines of the page and one for the level ones, since there is one lamp.
    var lean = [0, 0];
    function level(t) { return Math.abs(Math.cos(t)) > 0.707 ? 1 : 0; }
    function across(l) { var x = -Math.sin(l.t), y = Math.cos(l.t); return (level(l.t) ? y : x) < 0 ? [-x, -y] : [x, y]; }   // pointing right, or down
    lines.forEach(function (l) {
      if (l.dark < 6 || l.b - l.a < 40 * PX) return;
      var n = across(l), c = Math.cos(l.t), s = Math.sin(l.t), more = 0;
      for (var a = l.a; a < l.b; a += 5) for (var o = 10; o < 40 * PX; o += 5) more += (mark(l.x + c * a + n[0] * o, l.y + s * a + n[1] * o) ? 1 : 0) - (mark(l.x + c * a - n[0] * o, l.y + s * a - n[1] * o) ? 1 : 0);
      lean[level(l.t)] += more > 0 ? l.b - l.a : more < 0 ? l.a - l.b : 0;
    });
    // The lamp throws a sheet's shadow to one side, so opposite sides are never both dark:
    // that would be the far side of one sheet and the far side of the next.
    function twin(a, b) { return a.on > 0.5 && b.on > 0.5 && Math.min(a.dark, b.dark) > 6 && Math.min(a.dark, b.dark) > 0.5 * Math.max(a.dark, b.dark) ? 1 : 0; }
    function common(a, b) { return usual([a / PX, b / PX], 1.5); }
    function suppose(t, u0, u1, v0, v1) {
      if (u1 < u0) { var k = u0; u0 = u1; u1 = k; } if (v1 < v0) { k = v0; v0 = v1; v1 = k; }
      if (u1 - u0 < 25 * PX || v1 - v0 < 25 * PX) return;
      var c = Math.cos(t), s = Math.sin(t), P = function (u, v) { return [u * c - v * s, u * s + v * c]; }, A = P(u0, v0), B = P(u1, v0), C = P(u1, v1), D = P(u0, v1);
      if ([A, B, C, D].some(function (p) { return p[0] < -PX || p[1] < -PX || p[0] > w + PX || p[1] > h + PX; })) return;
      var S = [backed(A[0], A[1], D[0], D[1]), backed(B[0], B[1], C[0], C[1]), backed(A[0], A[1], B[0], B[1]), backed(D[0], D[1], C[0], C[1])], F = S, sum;
      if (F.some(function (f) { return f.cut > 0.12; }) || F[0].cut + F[1].cut + F[2].cut + F[3].cut > 0.16) return;    // it would cut through print
      S = F.map(function (f) { return f.on; }); sum = S[0] + S[1] + S[2] + S[3];
      var three = S.filter(function (x) { return x > 0.3; }).length > 2;
      var known = common(u1 - u0, v1 - v0), lone = known && F.some(function (f) { return f.on > 0.93 && f.dark > 6; }) ? 0.8 : 0;   // one whole dark side will do if (known ? sum < 1.5 && !lone : !(sum > 3.2 && three)) return;
      // Something must be printed on it; empty glass between two sheets has edges too.
      for (var had = 0, gu = 0.05; gu < 0.96 && had < 12; gu += 0.01) for (var gv = 0.05; gv < 0.96; gv += 0.01) { var g0 = P(u0 + (u1 - u0) * gu, v0 + (v1 - v0) * gv); if (mark(g0[0], g0[1])) had++; }
      if (had < 12) return;
      // At a real corner the edge stops. One that runs on belongs to a larger sheet.
      var runs = 0; [[A, D], [B, C], [A, B], [D, C]].forEach(function (l) {
        [[l[0], l[1]], [l[1], l[0]]].forEach(function (g) {
          var a = g[0], b = g[1], n = Math.hypot(a[0] - b[0], a[1] - b[1]), x = (a[0] - b[0]) / n * PX, y = (a[1] - b[1]) / n * PX;
          if (backed(a[0] + 2.5 * x, a[1] + 2.5 * y, a[0] + 8.5 * x, a[1] + 8.5 * y).on > 0.6) runs++;
        });
      });
      if (runs && sum < 1.5) return;               // the one side it rests on is part of a longer one
      found.push({ runs: runs, t: t, u0: u0, u1: u1, v0: v0, v1: v1, side: S, known: known, held: sum + (known ? 1.5 : 0) + lone, both: twin(F[0], F[1]) + twin(F[2], F[3]), area: (u1 - u0) * (v1 - v0) });
    }
    // Would the sheet lie on the wrong side of its dark edge? `side`: + along the line's own normal.
    function wrong(l, side) {
      var k = level(l.t); if (l.dark < 6 || !lean[k]) return false;
      var n = across(l), own = -Math.sin(l.t) * n[0] + Math.cos(l.t) * n[1]; return own * side * lean[k] < 0;
    }
    lines.forEach(function (A) {
      if (A.b - A.a < 30 * PX) return;
      var t = A.t, c = Math.cos(t), s = Math.sin(t), U = function (p) { return p[0] * c + p[1] * s; }, V = function (p) { return -p[0] * s + p[1] * c; };
      var m = U([A.x, A.y]), a0 = m + A.a, a1 = m + A.b, v = V([A.x, A.y]);
      SHEETS.forEach(function (z) {
        [z, [z[1], z[0]]].forEach(function (z) { if (Math.abs((a1 - a0) / PX - z[0]) < 1.5) { if (!wrong(A, 1)) suppose(t, a0, a1, v, v + z[1] * PX); if (!wrong(A, -1)) suppose(t, a0, a1, v, v - z[1] * PX); } });
      });
      lines.forEach(function (B) {
        if (B === A) return;
        var e = ends2(B), d = Math.abs(Math.atan(Math.tan(B.t - t))), u = [U(e[0]), U(e[1])].sort(function (x, y) { return x - y; }), y = [V(e[0]), V(e[1])];
        if (d < 0.05) {                            // parallel: the other side
          if (Math.min(a1, u[1]) - Math.max(a0, u[0]) < 0.3 * (u[1] - u[0]) || u[0] < a0 - 5 * PX && u[1] > a1 + 5 * PX) return;
          var bv = (y[0] + y[1]) / 2; if (wrong(A, bv - v) || wrong(B, v - bv)) return; suppose(t, a0, a1, v, bv);
          if (u[0] < a0 - PX || u[1] > a1 + PX) suppose(t, Math.min(a0, u[0]), Math.max(a1, u[1]), v, bv);
        } else if (d > 1.52) {                     // square to it, and starting at one of its ends
          var at = (u[0] + u[1]) / 2; if (Math.min(Math.abs(at - a0), Math.abs(at - a1)) > 3 * PX) return;
          var near = Math.min(Math.abs(y[0] - v), Math.abs(y[1] - v)), far = Math.abs(y[0] - v) > Math.abs(y[1] - v) ? y[0] : y[1]; if (near > 6 * PX || wrong(A, far - v)) return;
          if (Math.abs(at - a0) < Math.abs(at - a1)) suppose(t, at, a1, v, far); else suppose(t, a0, at, v, far);
        }
      });
    });
    // A line right across the middle says two sheets, not one.
    found.forEach(function (r) {
      var c = Math.cos(r.t), s = Math.sin(r.t), W = r.u1 - r.u0, H = r.v1 - r.v0, worst = 0;
      lines.forEach(function (l) {
        var d = Math.abs(Math.atan(Math.tan(l.t - r.t))), u = l.x * c + l.y * s, v = -l.x * s + l.y * c, len = l.b - l.a;
        if (d < 0.05 && v > r.v0 + 6 * PX && v < r.v1 - 6 * PX && u > r.u0 && u < r.u1) worst = Math.max(worst, len / W);
        if (d > 1.52 && u > r.u0 + 6 * PX && u < r.u1 - 6 * PX && v > r.v0 && v < r.v1) worst = Math.max(worst, len / H);
      });
      r.rank = r.held - (worst > 0.88 ? 1 : 0) - 1.2 * r.both - 0.6 * r.runs;
    });
    found.sort(function (a, b) { return b.rank - a.rank || b.area - a.area; });
    var out = [];
    found.forEach(function (r) {
      if (r.rank < 2.7) return; r.q = quadOf(r);
      var on = out.filter(function (o) { return shared(r.q, o.q) > 0.1 || shared(o.q, r.q) > 0.1; });
      if (!on.length) { out.push(r); return; }
      // print can make a neat box too: the sheet round it wins if it is nearly as well backed
      if (on.every(function (o) { return r.area > 1.25 * o.area && r.rank > o.rank - 0.9 && o.q.every(function (p) { return inside(r.q, p[0], p[1]); }); })) out = out.filter(function (o) { return on.indexOf(o) < 0; }).concat(r);
    });
    // One long dark side and nothing else: paper as white as the lid. The line gives that side
    // and its two ends; the far side is put just past the last of the print, before the next sheet.
    function clear(l, n) {                         // no ink for 3 mm on the outside: a line in a table has some
      var c = Math.cos(l.t), s = Math.sin(l.t), k = 0, all = 0;
      for (var a = l.a + 10; a < l.b - 10; a += 2) for (var o = 6; o < 15; o += 2, all++) if (mark(l.x + c * a - n[0] * o, l.y + s * a - n[1] * o)) k++;
      return k < 0.01 * all;
    }
    function bare(l, n) {                          // nor is there print right along it on the inside: a row of text is no edge
      var c = Math.cos(l.t), s = Math.sin(l.t), k = 0, all = 0;
      for (var a = l.a; a <= l.b; a += 3, all++) for (var o = 5; o <= 8; o++) if (mark(l.x + c * a + n[0] * o, l.y + s * a + n[1] * o)) { k++; break; }
      return k < 0.15 * all;
    }
    var edges = [];
    lines.forEach(function (l) {
      var k = level(l.t); if (l.dark < 6 || l.b - l.a < 70 * PX || !lean[k]) return;
      var n = across(l), f = lean[k] > 0 ? 1 : -1; n = [n[0] * f, n[1] * f]; if (clear(l, n) && bare(l, n)) edges.push({ l: l, n: n, out: l.x * n[0] + l.y * n[1] });
    });
    edges.sort(function (a, b) { return a.out - b.out; });                  // from the outside in
    edges.forEach(function (e) {
      var l = e.l, n = e.n, c = Math.cos(l.t), s = Math.sin(l.t), mid = (l.a + l.b) / 2, full = blocked.concat(out.map(function (o) { return o.q; }));
      function at(a, o) { return [l.x + c * a + n[0] * o, l.y + s * a + n[1] * o]; }
      function on(q, a, o) { var p = at(a, o); return inside(q, p[0] / PX, p[1] / PX); }
      // Already somebody's side? A frame that holds only a part of the line was a poor guess and gives way.
      full = full.filter(function (q) { return q.solid || on(q, l.a + 5 * PX, 2 * PX) === on(q, l.b - 5 * PX, 2 * PX); });
      // nor the near side of something solid just beyond it
      if ([l.a + 5 * PX, mid, l.b - 5 * PX].some(function (a) { return [-4, -2.5, -1].some(function (o) { return full.some(function (q) { return q.solid && on(q, a, o * PX); }); }); })) return;
      if (full.some(function (q) { return [l.a + 5 * PX, mid, l.b - 5 * PX].every(function (a) { return on(q, a, -3 * PX); }); })) return;
      function taken(a, o) { return full.some(function (q) { return on(q, a, o); }); }
      if (taken(mid, 2 * PX) || taken(l.a + 5 * PX, 2 * PX) || taken(l.b - 5 * PX, 2 * PX)) return;
      var last = 0, stop = 1e9;
      edges.forEach(function (o) {                 // the next sheet along
        var m = at(mid, 0), d = (o.l.x - m[0]) * n[0] + (o.l.y - m[1]) * n[1], u = (o.l.x - m[0]) * c + (o.l.y - m[1]) * s;
        if (d > 20 * PX && Math.abs(u) < (o.l.b - o.l.a + l.b - l.a) / 2) stop = Math.min(stop, d);
      });
      for (var o = 5; o < stop - 2 * PX && o - last < 40 * PX; o++) {
        var p = at(mid, o); if (p[0] < 0 || p[1] < 0 || p[0] >= w || p[1] >= h || taken(mid, o)) break;
        for (var a = l.a, run = 0, got = 0; a < l.b; a++) { p = at(a, o); run = mark(p[0], p[1]) ? run + 1 : 0; if (run > got) got = run; }
        if (got > 5) last = o;                    // a stroke, not dust
      }
      if (last < 20 * PX) return;
      last = Math.min(last + 5 * PX, stop - 2 * PX);
      var U = l.x * c + l.y * s, V = -l.x * s + l.y * c, dn = -n[0] * s + n[1] * c > 0 ? 1 : -1;
      var z = { t: l.t, u0: U + l.a, u1: U + l.b, v0: dn > 0 ? V : V - last, v1: dn > 0 ? V + last : V, side: dn > 0 ? [0, 0, 1, 0] : [0, 0, 0, 1], lone: true };
      z.q = quadOf(z); out.push(z);
    });
    return out;
  }
  // Its sides are then moved to where the faint line is, averaged along the whole side.
  function settle(img, r) {
    var w = img.width, h = img.height, d = img.data, c = Math.cos(r.t), s = Math.sin(r.t), q = { t: r.t, u0: r.u0, u1: r.u1, v0: r.v0, v1: r.v1 };
    ['u0', 'u1', 'v0', 'v1'].forEach(function (key, side) {
      if (r.side[side] < 0.6) return;             // hardly seen: leave it where the size puts it
      var P = [], out = side % 2 ? 1 : -1;
      for (var o = -4; o <= 9; o++) {                // from 0.8 mm outside to 1.8 mm inside
        var L = side < 2 ? r.v1 - r.v0 : r.u1 - r.u0, list = [];
        for (var a = 0.06 * L; a < 0.94 * L; a++) {
          var u = side < 2 ? r[key] - out * o : r.u0 + a, v = side < 2 ? r.v0 + a : r[key] - out * o, x = Math.round(u * c - v * s), y = Math.round(u * s + v * c);
          if (x < 0 || y < 0 || x >= w || y >= h) continue; var p = (y * w + x) * 4; list.push(Math.max(225, Math.min(d[p], d[p + 1], d[p + 2])));
        }
        list.sort(function (a, b) { return a - b; }); for (var i = list.length >> 2, m = 0, n = 0; i < list.length * 0.75; i++, n++) m += list[i]; P.push(m / n);
      }
      var top = 0, at = null;
      for (o = 1; o < P.length - 1; o++) { var e = Math.max(Math.min(P[Math.max(0, o - 2)], P[Math.min(P.length - 1, o + 2)]) - P[o], Math.abs(P[o + 1] - P[o - 1])); if (e > top) { top = e; at = o - 4; } }
      if (top > 0.8) q[key] = r[key] - out * at;
    });
    return q;
  }
  // A torn corner or an open flap pushes one side of the rectangle out. Bring each side in to
  // where at least a sixth of its length has something on it: by no more than 5 mm on a
  // printed piece, whose first line may be short, and by up to a quarter on a solid one.
  function trim(p, r) {
    var c = Math.cos(r.t), s = Math.sin(r.t), W = Math.ceil(r.u1 - r.u0) + 1, H = Math.ceil(r.v1 - r.v0) + 1;
    var rows = new Uint32Array(H), cols = new Uint32Array(W);
    for (var i = 0; i < p.length; i += 2) {
      rows[Math.round(-p[i] * s + p[i + 1] * c - r.v0)]++; cols[Math.round(p[i] * c + p[i + 1] * s - r.u0)]++;
    }
    var solid = p.length / 2 > 0.7 * W * H;
    function inset(a, need, back) { var m = solid ? a.length / 4 : 5 * PX, k = 0; while (k < m && k < a.length / 4 && a[back ? a.length - 1 - k : k] < need) k++; return k >= m || k >= a.length / 4 ? 0 : k; }
    return { t: r.t, u0: r.u0 + inset(cols, H / 6), u1: r.u1 - inset(cols, H / 6, 1), v0: r.v0 + inset(rows, W / 6), v1: r.v1 - inset(rows, W / 6, 1) };
  }
  // Rectangle → corners in mm, pixel edges included. The blur in inkMap() widens every piece
  // a little, more on black where the step is steeper: `over` px on each side is taken back.
  function quadOf(r, over) {
    var c = Math.cos(r.t), s = Math.sin(r.t), o = over || 0;
    return [[r.u0 + o, r.v0 + o], [r.u1 + 1 - o, r.v0 + o], [r.u1 + 1 - o, r.v1 + 1 - o], [r.u0 + o, r.v1 + 1 - o]].map(function (k) {
      return [(k[0] * c - k[1] * s) / PX, (k[0] * s + k[1] * c) / PX];
    });
  }

  // ── Two pieces that came out as one ──────────────────────────────────────
  // A cut is a straight line with almost nothing on it. It counts only when the two halves
  // fit their own rectangles clearly better than the whole fits one; otherwise the space
  // between two printed lines would do. Solid pieces have no such spaces, so for them the
  // empty line is enough, which also parts pieces laid neatly in a row.
  function cut(p, r, force) {
    var best = null, whole = (r.u1 - r.u0 + 1) * (r.v1 - r.v0 + 1), n = p.length / 2;
    // Along the rectangle, and along the page: a wrongly joined pair has a rectangle at an odd angle.
    var tries = [-4, -3, -2, -1, 0, 1, 2, 3, 4].map(function (d) { return r.t + d * Math.PI / 180; });
    if (!force && Math.abs(r.t) > 0.12) tries = tries.concat([-4, -2, 0, 2, 4].map(function (d) { return d * Math.PI / 180; }));
    if (force) tries = [r.t];
    for (var side = 0; side < 2; side++) for (var ti = 0; ti < tries.length; ti++) {
      if (force && (side !== (r.u1 - r.u0 > r.v1 - r.v0 ? 0 : 1))) continue;
      var t = tries[ti] + side * Math.PI / 2, c = Math.cos(t), s = Math.sin(t), lo = 1e9, hi = -1e9, i, u;
      for (i = 0; i < n; i++) { u = p[2 * i] * c + p[2 * i + 1] * s; if (u < lo) lo = u; if (u > hi) hi = u; }
      var L = Math.floor(hi - lo) + 1, H = new Uint32Array(L), across = n / L, lowV = new Float32Array(L).fill(1e9), topV = new Float32Array(L).fill(-1e9);
      for (i = 0; i < n; i++) { u = Math.floor(p[2 * i] * c + p[2 * i + 1] * s - lo); H[u]++; var V = p[2 * i + 1] * c - p[2 * i] * s; if (V < lowV[u]) lowV[u] = V; if (V > topV[u]) topV[u] = V; }
      // Upright boxes round what lies on either side of each line: close enough to tell which lines are worth fitting.
      var bef = new Float32Array(L + 1), aft = new Float32Array(L + 1), l0, h0;
      for (l0 = 1e9, h0 = -1e9, i = 0; i < L; i++) { bef[i] = h0 > l0 ? (h0 - l0) * i : 0; if (lowV[i] < l0) l0 = lowV[i]; if (topV[i] > h0) h0 = topV[i]; }
      for (l0 = 1e9, h0 = -1e9, i = L - 1; i >= 0; i--) { if (lowV[i] < l0) l0 = lowV[i]; if (topV[i] > h0) h0 = topV[i]; aft[i] = (h0 - l0) * (L - i); }
      var a = force ? Math.round(L * 0.25) : SCRAP * PX, b = L - a, spots = [];
      for (i = a; i < b; i++) {
        if (force) { spots.push([H[i] + H[i - 1] + H[i + 1] + 0.2 * across * Math.abs(i - L / 2) / L, i]); continue; }
        if (H[i] > (r.solid ? 0.2 : 0.12) * across || H[i] > H[i - 1] || H[i] > H[i + 1]) continue;
        var e = i; while (e < b && H[e + 1] <= H[i]) e++;
        spots.push([H[i], (i + e) >> 1]); i = e;
      }
      if (!force) spots.forEach(function (x) { x.push(bef[x[1]] + aft[x[1]] + (x[0] <= 0.2 * across && r.solid ? 0 : whole)); });
      spots.sort(function (x, y) { return force ? x[0] - y[0] : x[2] - y[2]; });
      spots.slice(0, force ? 1 : 3).forEach(function (sp) {
        var at = lo + sp[1] + 0.5;
        var ra = minRect(p, function (x, y) { return x * c + y * s < at; }), rb = minRect(p, function (x, y) { return x * c + y * s >= at; });
        if (!ra || !rb) return;
        if (!force && Math.min(ra.u1 - ra.u0, ra.v1 - ra.v0, rb.u1 - rb.u0, rb.v1 - rb.v0) < SCRAP * PX) return;
        for (var j = 0, na = 0; j < sp[1] && !force; j++) na += H[j];
        var solid = !force && sp[0] <= 0.2 * across && na > SOLID * ra.area && n - na > SOLID * rb.area;
        var sum = (ra.area + rb.area) * (solid ? 0.5 : 1);   // a sure cut goes before a likely one
        if (!best || sum < best.sum) best = { sum: sum, c: c, s: s, at: at };
      });
    }
    if (!best || !(force || best.sum < 0.955 * whole)) return null;
    best.A = []; best.B = [];
    for (var j = 0; j < n; j++) (p[2 * j] * best.c + p[2 * j + 1] * best.s < best.at ? best.A : best.B).push(p[2 * j], p[2 * j + 1]);
    return best;
  }

  function pieces(p, out, depth) {
    var r = minRect(p); if (!r) return;
    r.solid = p.length / 2 > 0.7 * r.area;
    var c = depth < 8 && (r.fill < 0.97 || r.solid) ? cut(p, r) : null;
    if (c) { pieces(c.A, out, depth + 1); pieces(c.B, out, depth + 1); return; }
    out.push({ p: p, r: r });
  }
  // The other way round: a strip that broke off its piece, because the print on it stands
  // apart. It goes back when the two together fill one rectangle as well as they did apart.
  function rejoin(list, reach) {
    function area(r) { return (r.u1 - r.u0 + 1) * (r.v1 - r.v0 + 1); }
    function thin(r) { return Math.min(r.u1 - r.u0, r.v1 - r.v0) < 25 * PX; }
    for (var again = true; again;) {
      again = false;
      for (var i = 0; i < list.length && !again; i++) for (var j = i + 1; j < list.length && !again; j++) {
        var a = list[i], b = list[j]; if (!thin(a.r) && !thin(b.r)) continue;
        var r = minRect(a.r.H.concat(b.r.H)), sum = area(a.r) + area(b.r);
        var side = Math.min(Math.max(a.r.u1 - a.r.u0, a.r.v1 - a.r.v0), Math.max(b.r.u1 - b.r.u0, b.r.v1 - b.r.v0));
        if (area(r) > 1.03 * sum + reach * side) continue;
        list.splice(j, 1); list[i] = { p: a.p.concat(b.p), r: r }; again = true;
      }
    }
  }

  // Corners from the top left, whichever way the frame was found.
  function upright(q) { while (Math.abs(q[1][1] - q[0][1]) > Math.abs(q[1][0] - q[0][0]) || q[1][0] < q[0][0]) q = [q[1], q[2], q[3], q[0]]; return q; }
  function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
  function size(q) { return [(dist(q[0], q[1]) + dist(q[3], q[2])) / 2, (dist(q[0], q[3]) + dist(q[1], q[2])) / 2]; }
  function centre(q) { return [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4]; }
  function inside(q, x, y) {
    for (var i = 0, pos = 0, neg = 0; i < 4; i++) { var a = q[i], b = q[(i + 1) % 4], z = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]); if (z > 0) pos++; else if (z < 0) neg++; }
    return !(pos && neg);
  }
  // Share of quad a that lies in quad b, by a grid of points.
  function shared(a, b) {
    for (var n = 0, i = 0.5; i < 8; i++) for (var j = 0.5; j < 8; j++) {
      var u = i / 8, v = j / 8, x = (a[0][0] * (1 - u) + a[1][0] * u) * (1 - v) + (a[3][0] * (1 - u) + a[2][0] * u) * v, y = (a[0][1] * (1 - u) + a[1][1] * u) * (1 - v) + (a[3][1] * (1 - u) + a[2][1] * u) * v;
      if (inside(b, x, y)) n++;
    }
    return n / 64;
  }
  function usual(s, off) { return SHEETS.some(function (z) { return Math.abs(Math.max(s[0], s[1]) - z[0]) < off && Math.abs(Math.min(s[0], s[1]) - z[1]) < off; }); }
  function isCard(q) { var s = size(q), a = Math.max(s[0], s[1]), b = Math.min(s[0], s[1]); return Math.abs(a - CARD[0]) < 1.6 && Math.abs(b - CARD[1]) < 1.6; }
  // Left to right along rows, and rows from the top.
  function readingOrder(list) {
    var left = list.slice().sort(function (a, b) { return centre(a)[1] - centre(b)[1]; }), out = [];
    function top(q) { return Math.min(q[0][1], q[1][1]); } function bottom(q) { return Math.max(q[2][1], q[3][1]); }
    while (left.length) {
      var f = left[0], y0 = top(f), y1 = bottom(f);
      var row = left.filter(function (q) { var c = centre(q)[1]; return c >= y0 && c <= y1; });
      left = left.filter(function (q) { return row.indexOf(q) < 0; });
      out = out.concat(row.sort(function (a, b) { return centre(a)[0] - centre(b)[0]; }));
    }
    return out;
  }

  // ── The true edge ────────────────────────────────────────────────────────
  // A mask's edge depends on its threshold and takes in shadow. For a solid piece, look
  // across each side for the outermost clear step in colour, first for the tilt (each half
  // of each side by itself), then for the place.
  function refine(img, r) {
    // 2.6 mm inwards, where shadow may have been taken in, but 0.4 mm out: a neighbour may start there
    var w = img.width, h = img.height, d = img.data, R = Math.round(2.6 * PX), STEP = 0.5, N = (R + Math.round(0.4 * PX)) / STEP + 1;
    function step(q, side, from, to) {               // how far to move this side outwards, in px; null when unclear
      var c = Math.cos(q.t), s = Math.sin(q.t), P = [], n = 0, i, k;
      for (k = 0; k < N; k++) P.push([0, 0, 0]);
      var len = side < 2 ? q.v1 - q.v0 : q.u1 - q.u0, base = side < 2 ? q.v0 : q.u0;
      for (var a = from * len; a <= to * len; a += 2, n++) for (k = 0; k < N; k++) {
        var o = -R + k * STEP, u = side === 0 ? q.u0 - o : side === 1 ? q.u1 + 1 + o : base + a, v = side === 2 ? q.v0 - o : side === 3 ? q.v1 + 1 + o : base + a;
        var x = Math.min(w - 1.01, Math.max(0, u * c - v * s - 0.5)), y = Math.min(h - 1.01, Math.max(0, u * s + v * c - 0.5)), x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, p = (y0 * w + x0) * 4;
        for (i = 0; i < 3; i++) P[k][i] += (d[p + i] * (1 - fx) + d[p + 4 + i] * fx) * (1 - fy) + (d[p + w * 4 + i] * (1 - fx) + d[p + w * 4 + 4 + i] * fx) * fy;
      }
      var g = [], top = 0;
      for (k = 0; k < N; k++) { var A = P[Math.max(0, k - 1)], B = P[Math.min(N - 1, k + 1)]; g.push((Math.abs(A[0] - B[0]) + Math.abs(A[1] - B[1]) + Math.abs(A[2] - B[2])) / n); if (g[k] > top) top = g[k]; }
      if (top < 12) return null;
      for (k = N - 2; k > 0; k--) if (g[k] >= 0.5 * top && g[k] >= g[k - 1] && g[k] >= g[k + 1]) return -R + k * STEP;
      return null;
    }
    var q = { t: r.t, u0: r.u0, u1: r.u1, v0: r.v0, v1: r.v1 }, tilt = [], side, a, b;
    for (side = 0; side < 4; side++) {
      a = step(q, side, 0.1, 0.45); b = step(q, side, 0.55, 0.9); if (a === null || b === null) continue;
      tilt.push(Math.atan2(b - a, 0.45 * (side < 2 ? q.v1 - q.v0 : q.u1 - q.u0)) * (side === 0 || side === 3 ? 1 : -1));
    }
    if (tilt.length > 1) {
      tilt.sort(function (x, y) { return x - y; });
      var m = (tilt[(tilt.length - 1) >> 1] + tilt[tilt.length >> 1]) / 2;
      if (Math.abs(m) < 0.035) {                     // turn about the middle
        var cu = (q.u0 + q.u1 + 1) / 2, cv = (q.v0 + q.v1 + 1) / 2, X = cu * Math.cos(q.t) - cv * Math.sin(q.t), Y = cu * Math.sin(q.t) + cv * Math.cos(q.t), W = q.u1 - q.u0, H = q.v1 - q.v0;
        q.t += m; cu = X * Math.cos(q.t) + Y * Math.sin(q.t); cv = -X * Math.sin(q.t) + Y * Math.cos(q.t);
        q.u0 = cu - (W + 1) / 2; q.u1 = q.u0 + W; q.v0 = cv - (H + 1) / 2; q.v1 = q.v0 + H;
      }
    }
    var mv = [0, 1, 2, 3].map(function (side) { return step(q, side, 0.12, 0.88); });
    if (mv[0] !== null) q.u0 -= mv[0]; if (mv[1] !== null) q.u1 += mv[1]; if (mv[2] !== null) q.v0 -= mv[2]; if (mv[3] !== null) q.v1 += mv[3];
    return q;
  }

  // gap: mm. Print this far apart still belongs to the same piece.
  function find(img, gap) {
    var M = inkMap(img), w = M.w, h = M.h, white = M.kind === 'white', r = Math.max(1, Math.round((gap || (white ? 2 : 1)) * PX / 2)), k = Math.round(1.2 * PX / 2), i;
    function close(m, r) { return spread(spread(m, w, h, r, 1), w, h, r, 0); }
    function gather(areas, B) {                    // connected areas → pieces, fitted to the points in B
      var L = label(areas, w, h, 1), pts = {}, all = {}, list = [];
      for (var i = 0; i < areas.length; i++) {
        var id = L.lab[i]; if (!id || L.sizes[id] < 60 * PX) continue;
        if (B[i]) (pts[id] = pts[id] || []).push(i % w, (i / w) | 0);
        if (M.ink[i]) (all[id] = all[id] || []).push(i % w, (i / w) | 0);
      }
      Object.keys(Object.assign({}, all, pts)).forEach(function (id) {
        var p = pts[id] || [], a = all[id] || [];
        if (p.length < 0.5 * a.length) { var rp = minRect(p), ra = minRect(a); if (ra && (!rp || rp.area < 0.8 * ra.area)) p = a; }   // pale all over: a tinted sheet
        if (p.length > 200) pieces(p, list, 0);
      });
      rejoin(list, 3.5 * PX);
      return list;
    }
    function finish(list, edges) {
      return list.map(function (o) {
        var t = edges ? o.r : trim(o.p, o.r), W = t.u1 - t.u0, H = t.v1 - t.v0;
        if (Math.min(W, H) < MIN_SIDE * PX) return null;
        var solid = o.p.length / 2 > SOLID * W * H, q = solid ? quadOf(refine(img, t)) : quadOf(t, edges ? 2.5 : M.dark ? 2 : 0.5), s = size(q), out = [0, 0, 0, 0], e = solid ? 1.5 : 3;
        q.forEach(function (c) { if (c[0] < e) out[0]++; if (c[1] < e) out[1]++; if (c[0] > w / PX - e) out[2]++; if (c[1] > h / PX - e) out[3]++; });
        if (Math.min(s[0], s[1]) < 16 && Math.max.apply(0, out) > 1) return null;   // light leaking in along the glass
        q.solid = solid; q.sheet = !!edges; return q;
      }).filter(Boolean);
    }
    var solid = fillHoles(close(M.ink, r), w, h);
    solid = spread(spread(solid, w, h, k, 0), w, h, k, 1);       // without specks and seams
    var quads = finish(gather(solid, body(M)));
    if (M.hair) {
      // Then white paper by its edges, among what is left once the larger pieces are taken out.
      // A sheet found this way takes the place of the bits of print found on it.
      var B = body(M, true), taken = quads.filter(function (q) { return Math.min.apply(0, size(q)) > 45; });
      taken.forEach(function (q) {
        var c = centre(q), z = size(q), f = q.map(function (p) { return [c[0] + (p[0] - c[0]) * (1 + 3 / z[0]), c[1] + (p[1] - c[1]) * (1 + 3 / z[1])]; }), xs = f.map(function (p) { return p[0]; }), ys = f.map(function (p) { return p[1]; });
        for (var y = Math.max(0, Math.floor(Math.min.apply(0, ys) * PX)); y < Math.min(h, Math.max.apply(0, ys) * PX); y++)
          for (var x = Math.max(0, Math.floor(Math.min.apply(0, xs) * PX)); x < Math.min(w, Math.max.apply(0, xs) * PX); x++) if (B[y * w + x] && inside(f, x / PX, y / PX)) B[y * w + x] = 0;
      });
      quads = quads.concat(finish(gather(fillHoles(close(B, Math.max(r, PX)), w, h), B), true).filter(function (q) {
        return !taken.some(function (o) { var c = centre(o); return o.solid && inside(q, c[0], c[1]); });   // a seam or a shadow round something solid
      }));
    }
    var guessed = 0, lone = 0, loose = 0;
    // Print left over with no sheet round it: look for one by its faintest edges.
    function outside(list) {                       // what is written off all of these frames
      var m = M.strong.slice(), n = 0, i;
      for (i = 0; i < m.length; i++) if (m[i]) { if (list.some(function (q) { return inside(q, (i % w) / PX, ((i / w) | 0) / PX); })) m[i] = 0; else n++; }
      m.n = n; return m;
    }
    if (white && outside(quads.filter(function (q) { return q.solid || Math.min.apply(0, size(q)) >= 48; }).map(function (q) {
      var c = centre(q); return q.map(function (p) { return [p[0] + (p[0] > c[0] ? 1.5 : -1.5), p[1] + (p[1] > c[1] ? 1.5 : -1.5)]; });
    })).n > 400) {
      // a small dark patch may be ink on the sheet, such as a word gone over or a ringed number
      var firm = quads.filter(function (q) { return q.solid && Math.min.apply(0, size(q)) > 25 || q.sheet && usual(size(q), 2.5); }), F = faint(img);
      sheets(F, M.ink, w, h, function (l) { return !firm.some(function (q) { return inside(q, l.x / PX, l.y / PX); }); }, firm).forEach(function (r) {
        var q = quadOf(settle(img, r));
        if (firm.some(function (o) { return (o.solid || !r.lone) && (shared(o, q) > 0.1 || shared(q, o) > 0.1); })) return;
        quads = quads.filter(function (o) { return shared(o, q) < 0.3; }).concat([q]);
        q.sheet = true; if (r.lone) { lone++; q.lone = true; } else if (r.known && Math.min.apply(0, r.side) < 0.3) guessed++;
      });
    }
    // Still no sheet: a page of writing comes out as one block of it, not as a frame for every word.
    var bits = quads.filter(function (q) { return white && !q.solid && !q.lone && !(q.sheet && usual(size(q), 2.5)) && Math.min.apply(0, size(q)) < 45; });
    var rest = quads.filter(function (q) { return q.solid && Math.min.apply(0, size(q)) > 25 || q.sheet && usual(size(q), 2.5) || q.lone; });
    var left = white ? outside(rest) : null;
    if (left && left.n > 400) {
      var K = label(spread(left, w, h, 6 * PX, 1), w, h, 1), box = {};
      for (i = 0; i < left.length; i++) if (left[i]) { var b = box[K.lab[i]] || (box[K.lab[i]] = [1e9, 1e9, 0, 0, 0]), bx = i % w, by = (i / w) | 0; b[4]++; if (bx < b[0]) b[0] = bx; if (by < b[1]) b[1] = by; if (bx > b[2]) b[2] = bx; if (by > b[3]) b[3] = by; }
      Object.keys(box).forEach(function (id) {
        var n = box[id][4], b = box[id].slice(0, 4).map(function (v, i) { return Math.min(i % 2 ? h : w, Math.max(0, v + (i < 2 ? -3 : 3) * PX)) / PX; }), q = [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]];
        var on = quads.filter(function (o) { return rest.indexOf(o) < 0 && shared(o, q) > 0.5; }), few = bits.filter(function (o) { return on.indexOf(o) >= 0; }).length;
        if (on.length ? few < 3 : n < 400 || b[2] - b[0] < 20 || b[3] - b[1] < 20) return;
        if (rest.some(function (o) { return shared(o, q) > 0.1 || shared(q, o) > 0.1; })) return;
        quads = quads.filter(function (o) { return on.indexOf(o) < 0; }).concat([q]); loose++;
      });
    }
    var lit = 0;
    if (!white) {
      var fl = flood(img), sharp = function (q) {              // more is asked where light leaks in
        var rim = q.filter(function (c) { return c[0] < 3 || c[1] < 3 || c[0] > w / PX - 3 || c[1] > h / PX - 3; }).length;
        q.edge = outline(img, q); if (q.edge > (rim > 1 ? 0.8 : 0.45)) return true; if (rim > 1) lit++; return false;
      };
      var other = finish(gather(spread(spread(fl, w, h, k, 0), w, h, k, 1), fl)).filter(sharp);
      quads = quads.filter(sharp).filter(function (q) {
        var on = other.filter(function (o) { var a = centre(o), b = centre(q); return inside(q, a[0], a[1]) || inside(o, b[0], b[1]); });
        if (!on.length) return true;
        // the boxes of a printed form fill it between them; two pieces run together do not
        var full = on.length > 1 && q.edge > 0.6 && on.reduce(function (n, o) { return n + shared(q, o); }, 0) > 0.88;
        if (full) { other = other.filter(function (o) { return on.indexOf(o) < 0; }); return true; }
        if (on.length > 1 && q.edge < 0.8 || Math.max.apply(0, on.map(function (o) { return o.edge; })) >= q.edge) return false;
        other = other.filter(function (o) { return on.indexOf(o) < 0; }); return true;
      }).concat(other);
    }
    var glare = lit > 0;
    quads = quads.filter(function (q, i) {        // a picture on a box is not a piece of its own
      var c = centre(q), s = size(q);
      return !quads.some(function (o, j) { var z = size(o); return j !== i && z[0] * z[1] > s[0] * s[1] && inside(o, c[0], c[1]); });
    });
    return { dark: M.dark, kind: M.kind, glare: glare, guessed: guessed, lone: lone, loose: loose, quads: readingOrder(quads.map(upright)) };
  }

  // A box drawn by hand: pull it in to what lies inside, unless that is only a small part of it
  // (white paper on a white lid shows its print, not its edges — then the box itself is kept).
  function snap(img, box) {
    var M = inkMap(img), p = [], x0 = Math.max(0, Math.floor(box[0] * PX)), y0 = Math.max(0, Math.floor(box[1] * PX)), x1 = Math.min(M.w, Math.ceil(box[2] * PX)), y1 = Math.min(M.h, Math.ceil(box[3] * PX));
    var m = body(M, true);
    for (var y = y0; y < y1; y++) for (var x = x0; x < x1; x++) if (m[y * M.w + x]) p.push(x, y);
    var plain = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]];
    if (p.length < 200) return plain;
    var r = minRect(p); if (!r || r.area < 0.6 * (x1 - x0) * (y1 - y0)) return plain;
    r = trim(p, r);
    return p.length / 2 > SOLID * (r.u1 - r.u0) * (r.v1 - r.v0) ? quadOf(refine(img, r)) : quadOf(r, M.dark ? 2 : 0.5);
  }

  // Cut one piece in two at the emptiest place near its middle.
  function split(img, q) {
    var M = inkMap(img), B = body(M, true), p = [], xs = q.map(function (c) { return c[0]; }), ys = q.map(function (c) { return c[1]; });
    for (var y = Math.max(0, Math.floor(Math.min.apply(0, ys) * PX)); y < Math.min(M.h, Math.max.apply(0, ys) * PX); y++)
      for (var x = Math.max(0, Math.floor(Math.min.apply(0, xs) * PX)); x < Math.min(M.w, Math.max.apply(0, xs) * PX); x++)
        if (B[y * M.w + x] && inside(q, (x + 0.5) / PX, (y + 0.5) / PX)) p.push(x, y);
    var c = p.length > 400 ? cut(p, minRect(p), true) : null;
    if (c) return [quadOf(minRect(c.A)), quadOf(minRect(c.B))];
    function mid(a, b) { return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }
    var s = size(q);
    if (s[0] > s[1]) return [[q[0], mid(q[0], q[1]), mid(q[3], q[2]), q[3]], [mid(q[0], q[1]), q[1], q[2], mid(q[3], q[2])]];
    return [[q[0], q[1], mid(q[1], q[2]), mid(q[0], q[3])], [mid(q[0], q[3]), mid(q[1], q[2]), q[2], q[3]]];
  }

  // ── Straightening ────────────────────────────────────────────────────────
  function solve(A) {                              // 8 × 9, Gaussian elimination with partial pivoting
    for (var c = 0; c < 8; c++) {
      var p = c, r, k; for (r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      if (Math.abs(A[p][c]) < 1e-12) return null;
      var t = A[c]; A[c] = A[p]; A[p] = t;
      for (r = 0; r < 8; r++) if (r !== c) { var f = A[r][c] / A[c][c]; for (k = c; k < 9; k++) A[r][k] -= f * A[c][k]; }
    }
    return A.map(function (r, i) { return r[8] / r[i]; });
  }
  // quad in pixels of `img`; tone: 'asis' | 'gray' | 'white'
  function warp(img, q, W, H, tone) {
    var A = []; [[0, 0], [W, 0], [W, H], [0, H]].forEach(function (f, i) {
      var x = f[0], y = f[1], u = q[i][0], v = q[i][1];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
    });
    var m = solve(A), out = new Uint8ClampedArray(W * H * 4), s = img.data, sw = img.width, sh = img.height, o = 0;
    if (!m) { out.fill(255); return { width: W, height: H, data: out }; }
    for (var y = 0; y < H; y++) for (var x = 0; x < W; x++, o += 4) {
      var ux = x + 0.5, uy = y + 0.5, d = m[6] * ux + m[7] * uy + 1;
      var fx = (m[0] * ux + m[1] * uy + m[2]) / d - 0.5, fy = (m[3] * ux + m[4] * uy + m[5]) / d - 0.5;
      out[o + 3] = 255;
      if (fx < -1 || fy < -1 || fx > sw || fy > sh) { out[o] = out[o + 1] = out[o + 2] = 255; continue; }
      fx = Math.min(Math.max(fx, 0), sw - 1); fy = Math.min(Math.max(fy, 0), sh - 1);
      var x0 = fx | 0, y0 = fy | 0, x1 = x0 + 1 < sw ? x0 + 1 : x0, y1 = y0 + 1 < sh ? y0 + 1 : y0; fx -= x0; fy -= y0;
      var a = (y0 * sw + x0) * 4, b = (y0 * sw + x1) * 4, e = (y1 * sw + x0) * 4, g = (y1 * sw + x1) * 4;
      var wa = (1 - fx) * (1 - fy), wb = fx * (1 - fy), we = (1 - fx) * fy, wg = fx * fy;
      for (var c = 0; c < 3; c++) out[o + c] = s[a + c] * wa + s[b + c] * wb + s[e + c] * we + s[g + c] * wg;   // the clamped array rounds
    }
    var img2 = { width: W, height: H, data: out };
    if (tone && tone !== 'asis') retone(img2, tone);
    return img2;
  }
  // 'white' lifts the paper to white: each channel is scaled so that its paper tone (the
  // 80th percentile) becomes 255. Dark pieces, where that would guess, are left alone.
  function retone(img, tone) {
    var d = img.data, n = d.length, i, c;
    if (tone === 'gray') { for (i = 0; i < n; i += 4) d[i] = d[i + 1] = d[i + 2] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; return; }
    var top = [0, 1, 2].map(function (c) { var H = new Uint32Array(256), k = 255, a = 0; for (i = c; i < n; i += 4) H[d[i]]++; while (k > 0 && (a += H[k]) < n / 4 * 0.2) k--; return k; });
    if (Math.min.apply(0, top) < 150) return;
    for (c = 0; c < 3; c++) for (i = c; i < n; i += 4) d[i] = d[i] * 255 / (top[c] - 3);
  }

  root.ScanEngine = { PX: PX, DPI: DPI, CARD: CARD, find: find, snap: snap, split: split, warp: warp, retone: retone, size: size, centre: centre, inside: inside, isCard: isCard };
  if (typeof module !== 'undefined') module.exports = root.ScanEngine;
})(typeof self !== 'undefined' ? self : globalThis);
