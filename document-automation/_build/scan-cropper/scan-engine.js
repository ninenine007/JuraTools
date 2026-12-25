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
    var w = img.width, h = img.height, d = img.data, k = Math.round(1.5 * PX), px = [], out = [];
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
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
      v = boxBlur(v, w, h, 1); M.ink = over(v, 12); M.strong = over(v, 30); M.hair = hairlines(img, M.ink);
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
    if (G.some(function (g) { return Math.min.apply(0, g) > 235; })) M.hair = hairlines(img, ink);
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
  function hairlines(img, ink) {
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

  function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
  function size(q) { return [(dist(q[0], q[1]) + dist(q[3], q[2])) / 2, (dist(q[0], q[3]) + dist(q[1], q[2])) / 2]; }
  function centre(q) { return [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4]; }
  function inside(q, x, y) {
    for (var i = 0, pos = 0, neg = 0; i < 4; i++) { var a = q[i], b = q[(i + 1) % 4], z = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]); if (z > 0) pos++; else if (z < 0) neg++; }
    return !(pos && neg);
  }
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
        q.solid = solid; return q;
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
    quads = quads.filter(function (q, i) {        // a picture on a box is not a piece of its own
      var c = centre(q), s = size(q);
      return !quads.some(function (o, j) { var z = size(o); return j !== i && z[0] * z[1] > s[0] * s[1] && inside(o, c[0], c[1]); });
    });
    return { dark: M.dark, kind: M.kind, quads: readingOrder(quads) };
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
