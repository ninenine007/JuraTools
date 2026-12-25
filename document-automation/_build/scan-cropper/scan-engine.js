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
  // Lid closed: the background is white. Lid open: it is black, with faint reflections.
  function inkMap(img) {
    var w = img.width, h = img.height, d = img.data, n = w * h, i, c;
    var hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)], dark = 0;
    for (i = 0; i < n; i++) {
      for (c = 0; c < 3; c++) hist[c][d[i * 4 + c]]++;
      if (Math.max(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]) < 40) dark++;
    }
    var rim = 0, rimDark = 0, k = 2 * PX;       // the outer 2 mm says which way the lid was
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
      if (x >= k && y >= k && x < w - k && y < h - k) { x = w - k - 1; continue; }
      rim++; i = (y * w + x) * 4; if (Math.max(d[i], d[i + 1], d[i + 2]) < 60) rimDark++;
    }
    var isDark = rimDark > rim * 0.6 && dark > n * 0.05, v = new Float32Array(n), lim;
    if (isDark) {
      for (i = 0; i < n; i++) v[i] = Math.max(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
      var lows = new Uint32Array(256), acc = 0, med = 0;
      for (i = 0; i < n; i++) if (v[i] < 40) lows[v[i]]++;
      for (; med < 40 && acc < dark / 2; med++) acc += lows[med];
      lim = med + 23; v = boxBlur(v, w, h, 2);
    } else {
      var bg = hist.map(function (H) { var b = 200; for (var j = 200; j < 256; j++) if (H[j] >= H[b]) b = j; return b; });
      for (i = 0; i < n; i++) v[i] = Math.max(bg[0] - d[i * 4], bg[1] - d[i * 4 + 1], bg[2] - d[i * 4 + 2], 0);
      lim = 12; v = boxBlur(v, w, h, 1);
    }
    var ink = new Uint8Array(n);
    for (i = 0; i < n; i++) if (v[i] > lim) ink[i] = 1;
    return { ink: ink, w: w, h: h, dark: isDark };
  }

  // ── Fitting a rectangle ──────────────────────────────────────────────────
  // Only the first and last pixel of each row can be on the hull. `on(j)` picks points.
  function ends(p, on) {
    var at = {}, q = [];
    for (var j = 0; j < p.length; j += 2) {
      if (on && !on(p[j], p[j + 1])) continue;
      var e = at[p[j + 1]]; if (!e) at[p[j + 1]] = [p[j], p[j]]; else { if (p[j] < e[0]) e[0] = p[j]; if (p[j] > e[1]) e[1] = p[j]; }
    }
    Object.keys(at).forEach(function (y) { q.push([at[y][0], +y]); if (at[y][1] > at[y][0]) q.push([at[y][1], +y]); });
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
    return best;
  }
  function extent(H, t) {
    var c = Math.cos(t), s = Math.sin(t), r = { t: t, u0: 1e9, u1: -1e9, v0: 1e9, v1: -1e9 };
    H.forEach(function (q) {
      var u = q[0] * c + q[1] * s, v = -q[0] * s + q[1] * c;
      if (u < r.u0) r.u0 = u; if (u > r.u1) r.u1 = u; if (v < r.v0) r.v0 = v; if (v > r.v1) r.v1 = v;
    });
    return r;
  }
  // A torn corner or an open flap pushes one side of the rectangle out. Bring each side in to
  // where at least a sixth of its length has something on it, by no more than 5 mm.
  function trim(p, r) {
    var c = Math.cos(r.t), s = Math.sin(r.t), W = Math.ceil(r.u1 - r.u0) + 1, H = Math.ceil(r.v1 - r.v0) + 1;
    var rows = new Uint32Array(H), cols = new Uint32Array(W);
    for (var i = 0; i < p.length; i += 2) {
      rows[Math.round(-p[i] * s + p[i + 1] * c - r.v0)]++; cols[Math.round(p[i] * c + p[i + 1] * s - r.u0)]++;
    }
    function inset(a, need, back) { var m = 5 * PX, k = 0; while (k < m && k < a.length / 4 && a[back ? a.length - 1 - k : k] < need) k++; return k >= m ? 0 : k; }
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
  // between two printed lines would do.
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
      var L = Math.floor(hi - lo) + 1, H = new Uint32Array(L), across = n / L;
      for (i = 0; i < n; i++) H[Math.floor(p[2 * i] * c + p[2 * i + 1] * s - lo)]++;
      var a = force ? Math.round(L * 0.25) : SCRAP * PX, b = L - a, spots = [];
      for (i = a; i < b; i++) {
        if (force) { spots.push([H[i] + H[i - 1] + H[i + 1] + 0.2 * across * Math.abs(i - L / 2) / L, i]); continue; }
        if (H[i] > 0.12 * across || H[i] > H[i - 1] || H[i] > H[i + 1]) continue;
        var e = i; while (e < b && H[e + 1] <= H[i]) e++;
        spots.push([H[i], (i + e) >> 1]); i = e;
      }
      spots.sort(function (x, y) { return x[0] - y[0]; });
      spots.slice(0, force ? 1 : 14).forEach(function (sp) {
        var at = lo + sp[1] + 0.5;
        var ra = minRect(p, function (x, y) { return x * c + y * s < at; }), rb = minRect(p, function (x, y) { return x * c + y * s >= at; });
        if (!ra || !rb) return;
        if (!force && Math.min(ra.u1 - ra.u0, ra.v1 - ra.v0, rb.u1 - rb.u0, rb.v1 - rb.v0) < SCRAP * PX) return;
        var sum = ra.area + rb.area;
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
    var c = depth < 6 && r.fill < 0.97 ? cut(p, r) : null;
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
        var p = a.p.concat(b.p), r = minRect(p), sum = area(a.r) + area(b.r);
        var side = Math.min(Math.max(a.r.u1 - a.r.u0, a.r.v1 - a.r.v0), Math.max(b.r.u1 - b.r.u0, b.r.v1 - b.r.v0));
        if (area(r) > 1.03 * sum + reach * side) continue;
        list.splice(j, 1); list[i] = { p: p, r: r }; again = true;
      }
    }
  }

  function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
  function size(q) { return [(dist(q[0], q[1]) + dist(q[3], q[2])) / 2, (dist(q[0], q[3]) + dist(q[1], q[2])) / 2]; }
  function centre(q) { return [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4]; }
  function inside(q, x, y) {
    for (var i = 0, pos = 0, neg = 0; i < 4; i++) { var a = q[i], b = q[(i + 1) % 4], z = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]); if (z > 0) pos++; else if (z < 0) neg++; }
    return !(pos && neg);
  }
  function isCard(q) { var s = size(q), a = Math.max(s[0], s[1]), b = Math.min(s[0], s[1]); return Math.abs(a - CARD[0]) < 3 && Math.abs(b - CARD[1]) < 3; }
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

  // gap: mm. Print this far apart still belongs to the same piece.
  function find(img, gap) {
    var M = inkMap(img), w = M.w, h = M.h, ink = M.ink;
    var r = Math.max(1, Math.round((gap || (M.dark ? 1 : 2)) * PX / 2));
    var solid = fillHoles(spread(spread(ink, w, h, r, 1), w, h, r, 0), w, h), k = Math.round(1.2 * PX / 2);
    solid = spread(spread(solid, w, h, k, 0), w, h, k, 1);
    var L = label(solid, w, h, 1), pts = {}, i, raw = M.dark ? solid : ink;
    for (i = 0; i < solid.length; i++) {
      var id = L.lab[i]; if (!id || L.sizes[id] < MIN_SIDE * MIN_SIDE * PX * PX) continue;
      if (raw[i]) (pts[id] = pts[id] || []).push(i % w, (i / w) | 0);
    }
    var list = [];
    Object.keys(pts).forEach(function (id) { if (pts[id].length > 200) pieces(pts[id], list, 0); });
    rejoin(list, 3.5 * PX);
    var quads = list.map(function (o) { return trim(o.p, o.r); }).filter(function (r) { return Math.min(r.u1 - r.u0, r.v1 - r.v0) >= MIN_SIDE * PX; }).map(function (r) { return quadOf(r, M.dark ? 2 : 0.5); });
    quads = quads.filter(function (q, i) {        // a picture on a box is not a piece of its own
      var c = centre(q), s = size(q);
      return !quads.some(function (o, j) { var z = size(o); return j !== i && z[0] * z[1] > s[0] * s[1] && inside(o, c[0], c[1]); });
    });
    return { dark: M.dark, quads: readingOrder(quads) };
  }

  // A box drawn by hand: pull it in to what lies inside, unless that is only a small part of it
  // (white paper on a white lid shows its print, not its edges — then the box itself is kept).
  function snap(img, box) {
    var M = inkMap(img), p = [], x0 = Math.max(0, Math.floor(box[0] * PX)), y0 = Math.max(0, Math.floor(box[1] * PX)), x1 = Math.min(M.w, Math.ceil(box[2] * PX)), y1 = Math.min(M.h, Math.ceil(box[3] * PX));
    var m = spread(spread(M.ink, M.w, M.h, 1, 0), M.w, M.h, 1, 1);     // without specks
    for (var y = y0; y < y1; y++) for (var x = x0; x < x1; x++) if (m[y * M.w + x]) p.push(x, y);
    var plain = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]];
    if (p.length < 200) return plain;
    var r = minRect(p); if (!r || r.area < 0.6 * (x1 - x0) * (y1 - y0)) return plain;
    return quadOf(r, M.dark ? 2 : 0.5);
  }

  // Cut one piece in two at the emptiest place near its middle.
  function split(img, q) {
    var M = inkMap(img), p = [], xs = q.map(function (c) { return c[0]; }), ys = q.map(function (c) { return c[1]; });
    for (var y = Math.max(0, Math.floor(Math.min.apply(0, ys) * PX)); y < Math.min(M.h, Math.max.apply(0, ys) * PX); y++)
      for (var x = Math.max(0, Math.floor(Math.min.apply(0, xs) * PX)); x < Math.min(M.w, Math.max.apply(0, xs) * PX); x++)
        if (M.ink[y * M.w + x] && inside(q, (x + 0.5) / PX, (y + 0.5) / PX)) p.push(x, y);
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
