(function () {
  'use strict';

  var KEY = 'scanCropper_v1', PXMM = 5, CARD = ScanEngine.CARD, CARD_R = 3.18;
  var MAX_PX = 1.2e8;                              // largest picture drawn in one go
  var $ = function (id) { return document.getElementById(id); };

  /* pages: { id, name, base, no, w, h (mm), dpi, known, view (url, 127 dpi), dark, gap, src }
       src: { open() → drawable, raw (JPEG bytes as scanned) } or { pdf: page }
     items: { id, page, quad (mm), on, card, name, url, pw, ph }
     An item is never changed in place, so a copy of the list is all that undo needs. */
  var S = { pages: [], items: [], cur: null, sel: null };
  var DEF = { fmt: 'jpg', dpi: '300', tone: 'asis', pad: 0, per: 2, scale: 100, round: true, what: 'card' };
  var O = Object.assign({}, DEF), seq = 0, busy = false, mode = null, free = false, past = [];

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function toast(t) { var e = $('toast'); e.textContent = t; e.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(function () { e.classList.remove('show'); }, 3600); }
  function two(n) { return ('0' + n).slice(-2); }
  function each(list, f) { return list.reduce(function (p, x, i) { return p.then(function () { return f(x, i); }); }, Promise.resolve()); }

  // Only the export settings are remembered. No picture, file name or label is ever stored.
  function save() { try { localStorage.setItem(KEY, JSON.stringify(O)); } catch (e) {} }
  try {
    var st = JSON.parse(localStorage.getItem(KEY) || 'null') || {};
    Object.keys(DEF).forEach(function (k) { var el = $('o_' + k); if (typeof st[k] === typeof DEF[k] && (el.type === 'checkbox' || [].some.call(el.options, function (o) { return o.value === String(st[k]); }))) O[k] = st[k]; });
  } catch (e) {}

  // ── Worker ───────────────────────────────────────────────────────────────
  function blobUrl(id, tail) { return URL.createObjectURL(new Blob([$(id).textContent, tail || ''], { type: 'text/javascript' })); }
  var tail = ';(' + function () {
    var E = self.ScanEngine, work = null;
    self.onmessage = function (ev) {
      var m = ev.data, out = {}, move = [];
      try {
        if (m.cmd === 'work') work = { width: m.w, height: m.h, data: new Uint8ClampedArray(m.px) };
        if (m.cmd === 'find') out = E.find(work, m.gap);
        if (m.cmd === 'snap') out = E.snap(work, m.box);
        if (m.cmd === 'split') out = E.split(work, m.quad);
        if (m.cmd === 'warp') {
          var src = m.px ? { width: m.w, height: m.h, data: new Uint8ClampedArray(m.px) } : work;
          out = E.warp(src, m.quad, m.W, m.H, m.tone).data.buffer; move.push(out);
        }
        self.postMessage({ id: m.id, out: out }, move);
      } catch (e) { self.postMessage({ id: m.id, err: String(e && e.message || e) }); }
    };
  } + ')();';
  var worker = new Worker(blobUrl('engineSrc', tail)), waiting = {}, workId = null;
  worker.onmessage = function (ev) { var w = waiting[ev.data.id]; delete waiting[ev.data.id]; if (ev.data.err) w[1](new Error(ev.data.err)); else w[0](ev.data.out); };
  worker.onerror = function (e) { Object.keys(waiting).forEach(function (k) { waiting[k][1](new Error(e.message || 'worker')); delete waiting[k]; }); };
  function ask(m, transfer) { return new Promise(function (ok, no) { m.id = ++seq; waiting[m.id] = [ok, no]; worker.postMessage(m, transfer || []); }); }

  // ── Reading files ────────────────────────────────────────────────────────
  var pdfjs = window.pdfjsLib;
  pdfjs.GlobalWorkerOptions.workerSrc = blobUrl('pdfWorkerSrc');
  function canvas(w, h) {
    var c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
    var x = c.getContext('2d', { willReadFrequently: true }); if (!x) throw new Error('หน่วยความจำไม่พอ');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.imageSmoothingQuality = 'high'; return c;
  }
  function free_(c) { c.width = c.height = 0; }

  /* Most scanners write a page as one JPEG. When this file does, that JPEG is taken as it
     is: it can be handed back without compressing again. Anything less plain than one
     full-page JPEG gives null, and pdf.js draws the page instead. */
  function rawJpeg(u8, text, page) {
    try {
      var v = page.view, W = v[2] - v[0], H = v[3] - v[1];
      if (page.rotate || v[0] || v[1]) return null;
      var obj = function (ref) {
        var m = /^(\d+) (\d+) R$/.exec(ref), re = new RegExp('(?:^|[\\r\\n])' + m[1] + ' ' + m[2] + ' obj\\b', 'g'), a = re.exec(text);
        if (!a || re.exec(text)) return null;        // rewritten later in the file: not plain
        return a.index + a[0].length;
      };
      var stream = function (at) {
        var s = text.indexOf('stream', at), d = text.slice(at, s); if (s < 0 || s - at > 4000) return null;
        var len = /\/Length (\d+)(?! \d+ R)/.exec(d); if (!len) return null;
        s += 6; if (text[s] === '\r') s++; if (text[s] === '\n') s++;
        return { dict: d, at: s, end: s + +len[1] };
      };
      var p = obj(page.ref.num + ' ' + page.ref.gen + ' R'); if (p === null) return null;
      var dict = text.slice(p, text.indexOf('endobj', p)), xo = /\/XObject\s*<<\s*\/(\S+)\s+(\d+ \d+ R)\s*>>/.exec(dict), ct = /\/Contents\s+(\d+ \d+ R)/.exec(dict);
      if (!xo || !ct || /\/(Annots|UserUnit)\b/.test(dict)) return null;
      var c = stream(obj(ct[1])), im = stream(obj(xo[2])); if (!c || !im || /\/Filter/.test(c.dict)) return null;
      var n = '(-?[\\d.]+)', dr = new RegExp('^\\s*q\\s+' + n + '\\s+0(?:\\.0*)?\\s+0(?:\\.0*)?\\s+' + n + '\\s+' + n + '\\s+' + n + '\\s+cm\\s+/(\\S+)\\s+Do\\s+Q\\s*$').exec(text.slice(c.at, c.end));
      if (!dr || dr[5] !== xo[1] || Math.abs(dr[1] - W) > 3 || Math.abs(dr[2] - H) > 3 || Math.abs(dr[3]) > 3 || Math.abs(dr[4]) > 3) return null;
      if (!/\/Filter\s*(\[\s*)?\/DCTDecode\s*\]?/.test(im.dict) || /FlateDecode|\/(Decode|SMask|Mask|ImageMask)\b/.test(im.dict) || !/\/ColorSpace\s*\/Device(RGB|Gray)\b/.test(im.dict)) return null;
      var px = /\/Width (\d+)/.exec(im.dict), py = /\/Height (\d+)/.exec(im.dict), j = u8.slice(im.at, im.end);
      if (!px || !py || j[0] !== 0xFF || j[1] !== 0xD8) return null;
      return { jpg: j, w: +px[1], h: +py[1], dpi: +px[1] / (+dr[1] / 72) };
    } catch (e) { return null; }
  }
  function pdfPages(file) {
    var u8, text;
    return file.arrayBuffer().then(function (b) {
      u8 = new Uint8Array(b); text = new TextDecoder('latin1').decode(u8);
      return pdfjs.getDocument({ data: u8.slice(), isEvalSupported: false }).promise;
    }).then(function (doc) {
      var out = [], nos = []; for (var i = 1; i <= doc.numPages; i++) nos.push(i);
      return each(nos, function (n) {
        return doc.getPage(n).then(function (p) {
          var raw = rawJpeg(u8, text, p), vp = p.getViewport({ scale: 1 }), pg = { no: n, many: doc.numPages > 1, known: true };
          if (raw) {
            pg.dpi = raw.dpi; pg.w = raw.w / raw.dpi * 25.4; pg.h = raw.h / raw.dpi * 25.4;
            var blob = new Blob([raw.jpg], { type: 'image/jpeg' });
            pg.src = { raw: raw.jpg, open: function () { return createImageBitmap(blob, { imageOrientation: 'none' }); } };
          } else { pg.dpi = 300; pg.w = vp.width / 72 * 25.4; pg.h = vp.height / 72 * 25.4; pg.src = { pdf: p }; }
          out.push(pg);
        });
      }).then(function () { return out; });
    });
  }
  // Pixels per inch as written in the file; 72 and 96 are what cameras and screens write when they do not know.
  function density(u) {
    var d = 0, v = new DataView(u.buffer, u.byteOffset, u.byteLength), i;
    if (u[0] === 0xFF && u[1] === 0xD8) {
      if (u[2] === 0xFF && u[3] === 0xE0 && u[6] === 0x4A) d = v.getUint16(14) * (u[13] === 1 ? 1 : u[13] === 2 ? 2.54 : 0);
    } else if (u[0] === 0x89) for (i = 8; i + 21 < u.length;) {
      var n = v.getUint32(i), t = v.getUint32(i + 4); if (t === 0x70485973) { d = u[i + 16] === 1 ? v.getUint32(i + 8) * 0.0254 : 0; break; } if (t === 0x49444154) break; i += n + 12;
    }
    return d >= 100 && d <= 2400 ? d : 0;
  }
  function imagePages(file) {
    return file.arrayBuffer().then(function (b) {
      var u = new Uint8Array(b), d = density(u);
      return createImageBitmap(file).then(function (im) {
        var dpi = d || 300, w = im.width, h = im.height; im.close();
        return [{ no: 1, many: false, known: !!d, dpi: dpi, w: w / dpi * 25.4, h: h / dpi * 25.4,
          src: { raw: u[0] === 0xFF ? u : null, open: function () { return createImageBitmap(file); } } }];
      });
    });
  }

  // The decoded page at full size is large (an A3 at 600 dpi is 277 MB), so one is kept at a time.
  var held = { id: null, im: null };
  function letGo() { if (held.im && held.im.close) held.im.close(); held = { id: null, im: null }; }
  function region(pg, x0, y0, w, h, dpi) {         // mm → canvas
    var k = dpi / 25.4; if (w * h * k * k > MAX_PX) return Promise.reject(new Error('ภาพใหญ่เกินไป ลองลดความละเอียด'));
    var cv = canvas(w * k, h * k);
    if (pg.src.pdf) {
      var s = dpi / 72, vp = pg.src.pdf.getViewport({ scale: s, offsetX: -x0 * k, offsetY: -y0 * k });
      return pg.src.pdf.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise.then(function () { return cv; });
    }
    return (held.id === pg.id ? Promise.resolve(held.im) : (letGo(), pg.src.open().then(function (im) { held = { id: pg.id, im: im }; return im; }))).then(function (im) {
      var f = pg.dpi / dpi; k = pg.dpi / 25.4;
      cv.getContext('2d').drawImage(im, x0 * k, y0 * k, cv.width * f, cv.height * f, 0, 0, cv.width, cv.height);
      return cv;
    });
  }
  function toWork(pg, cv) { var d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height); workId = pg.id; return ask({ cmd: 'work', w: cv.width, h: cv.height, px: d.data.buffer }, [d.data.buffer]); }
  function needWork(pg) {
    if (workId === pg.id) return Promise.resolve();
    var im = new Image(); im.src = pg.view;
    return im.decode().then(function () { var cv = canvas(im.naturalWidth, im.naturalHeight); cv.getContext('2d').drawImage(im, 0, 0); return toWork(pg, cv).then(function () { free_(cv); }); });
  }

  // ── Pieces ───────────────────────────────────────────────────────────────
  function pageOf(it) { return S.pages.filter(function (p) { return p.id === it.page; })[0]; }
  function cur() { return S.pages.filter(function (p) { return p.id === S.cur; })[0]; }
  function item(id) { return S.items.filter(function (i) { return i.id === +id; })[0]; }
  function sizeOf(it) { return it.card ? CARD : ScanEngine.size(edged(it)); }
  function turn(q) { return [q[3], q[0], q[1], q[2]]; }        // 90° clockwise
  function edged(it) {                             // with the margin asked for; a card keeps its own edge
    var q = it.quad, m = it.card ? 0 : +O.pad; if (!m) return q;
    var u = unit(q[0], q[1]), v = unit(q[0], q[3]);
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(function (s, i) { return [q[i][0] + (s[0] * u[0] + s[1] * v[0]) * m, q[i][1] + (s[0] * u[1] + s[1] * v[1]) * m]; });
  }
  function unit(a, b) { var d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / d, (b[1] - a[1]) / d]; }
  function make(pg, quad) {
    var card = pg.known && ScanEngine.isCard(quad), s = ScanEngine.size(quad);
    if (card && s[1] > s[0]) quad = turn(quad);
    return { id: ++seq, page: pg.id, quad: quad, on: true, card: card, name: '', url: null };
  }
  function preview(it) {                           // a fresh copy of the item with its picture
    var pg = pageOf(it);
    return needWork(pg).then(function () {
      var s = sizeOf(it), k = Math.min(1, 900 / (Math.max(s[0], s[1]) * PXMM)), W = Math.max(1, Math.round(s[0] * PXMM * k)), H = Math.max(1, Math.round(s[1] * PXMM * k));
      return ask({ cmd: 'warp', quad: edged(it).map(function (c) { return [c[0] * PXMM, c[1] * PXMM]; }), W: W, H: H, tone: O.tone }).then(function (px) {
        return blobOf(px, W, H, 'image/jpeg', .85);
      }).then(function (b) { return Object.assign({}, it, { url: URL.createObjectURL(b), pw: W, ph: H }); });
    });
  }
  function blobOf(px, w, h, type, q) {
    var cv = canvas(w, h); cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px), w, h), 0, 0);
    return new Promise(function (ok, no) { cv.toBlob(function (b) { free_(cv); if (b) ok(b); else no(new Error('สร้างภาพไม่ได้')); }, type, q); });
  }
  function remember() { past.push({ items: S.items, sel: S.sel }); if (past.length > 60) past.shift(); }
  function put(old, fresh) {                       // replace one item by none, one or several, in place
    var i = S.items.indexOf(old); S.items = S.items.slice(0, i).concat(fresh, S.items.slice(i + 1));
  }
  function change(it, patch) {
    return run(function () { return preview(Object.assign({}, it, patch)).then(function (n) { remember(); put(it, n); S.sel = n.id; }); });
  }
  function previews(list) { var out = []; return each(list, function (i) { return preview(i).then(function (n) { out.push(n); }); }).then(function () { return out; }); }
  function ofPage(id) { return S.items.filter(function (i) { return i.page === id; }); }
  function setPage(pg, list) {                     // the page's items, kept in page order
    var out = []; S.pages.forEach(function (p) { out = out.concat(p === pg ? list : ofPage(p.id)); }); S.items = out;
  }
  function detect(pg) {
    return needWork(pg).then(function () { return ask({ cmd: 'find', gap: pg.gap }); }).then(function (r) {
      pg.kind = r.kind; pg.glare = r.glare; pg.guessed = r.guessed; pg.lone = r.lone; pg.loose = r.loose; return previews(r.quads.map(function (q) { return make(pg, q); }));
    }).then(function (l) { setPage(pg, l); });
  }

  // ── Jobs ─────────────────────────────────────────────────────────────────
  function progress(text, share) { $('progress').hidden = text == null; if (text != null) { $('progText').textContent = text; $('progBar').style.width = Math.round((share || 0) * 100) + '%'; } }
  function run(job) {
    if (busy) { toast('กำลังทำงานอยู่ รอสักครู่'); return Promise.resolve(); }
    busy = true; document.body.classList.add('busy'); paintExport();
    return Promise.resolve().then(job).catch(function (e) { toast('ทำไม่สำเร็จ: ' + (e && e.message || e)); }).then(function () { busy = false; document.body.classList.remove('busy'); progress(null); paint(); });
  }
  function addFiles(files) {
    files = [].slice.call(files); if (!files.length) return;
    run(function () {
      var bad = [], pages = [];
      progress('กำลังเปิดไฟล์…', 0);
      return each(files, function (f) {
        var pdf = /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name), img = /^image\/(jpeg|png)$/.test(f.type);
        if (!pdf && !img) { bad.push(f.name + ': รองรับเฉพาะ PDF, JPG และ PNG'); return; }
        return (pdf ? pdfPages(f) : imagePages(f)).then(function (l) {
          l.forEach(function (p) { p.base = f.name.replace(/\.[^.]+$/, ''); p.name = f.name + (p.many ? ' หน้า ' + p.no : ''); }); pages = pages.concat(l);
        }, function (e) { bad.push(f.name + ': ' + (e && e.name === 'PasswordException' ? 'ไฟล์ตั้งรหัสผ่านไว้' : 'เปิดไฟล์ไม่ได้')); });
      }).then(function () {
        return each(pages, function (pg, i) {
          progress('กำลังหาชิ้นงานในหน้า ' + (i + 1) + ' จาก ' + pages.length + '…', i / pages.length);
          pg.id = ++seq; pg.gap = 0; S.pages.push(pg);
          return region(pg, 0, 0, pg.w, pg.h, ScanEngine.DPI).then(function (cv) {
            return new Promise(function (ok) { cv.toBlob(ok, 'image/jpeg', .92); }).then(function (b) { pg.view = URL.createObjectURL(b); return toWork(pg, cv); }).then(function () { free_(cv); });
          }).then(function () { return detect(pg); }).then(function () { if (!cur()) S.cur = pg.id; busy = true; paint(); }, function (e) { S.pages.splice(S.pages.indexOf(pg), 1); bad.push(pg.name + ': ' + (e && e.message || e)); });
        });
      }).then(function () { past = []; $('fileWarn').innerHTML = bad.map(esc).join('<br>'); });
    });
  }

  // ── Painting ─────────────────────────────────────────────────────────────
  function poly(q) { return q.map(function (c) { return c[0].toFixed(2) + ',' + c[1].toFixed(2); }).join(' '); }
  function mm(s) { return s[0].toFixed(s[0] % 1 ? 1 : 0) + ' × ' + s[1].toFixed(s[1] % 1 ? 1 : 0) + ' มม.'; }
  function mid(a, b) { return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }
  function knob(q, r) { var m = mid(q[0], q[1]), v = unit(q[3], q[0]); return [m[0] + v[0] * r * 4, m[1] + v[1] * r * 4]; }
  function overlay(pg, live) {
    var r = pg.w / 95, h = '', n = 0;
    ofPage(pg.id).forEach(function (it) {
      var q = live && live.id === it.id ? live.quad : it.quad, c = ScanEngine.centre(q), sel = it.id === S.sel; n++;
      h += '<g class="pc' + (sel ? ' sel' : '') + (it.on ? '' : ' off') + '" data-id="' + it.id + '"><polygon points="' + poly(q) + '"/>' +
        '<line class="top" x1="' + q[0][0] + '" y1="' + q[0][1] + '" x2="' + q[1][0] + '" y2="' + q[1][1] + '"/>' +
        '<circle class="tag" cx="' + c[0] + '" cy="' + c[1] + '" r="' + r * 1.5 + '"/><text x="' + c[0] + '" y="' + c[1] + '" font-size="' + r * 1.7 + '">' + n + '</text></g>';
      if (!sel) return;
      var k = knob(q, r), t = mid(q[0], q[1]);
      h += '<g class="hd" data-id="' + it.id + '"><line x1="' + t[0] + '" y1="' + t[1] + '" x2="' + k[0] + '" y2="' + k[1] + '"/><circle data-h="r" cx="' + k[0] + '" cy="' + k[1] + '" r="' + r * .8 + '"/>' +
        q.map(function (c, i) { var m = mid(c, q[(i + 1) % 4]); return '<circle data-h="s' + i + '" class="side" cx="' + m[0] + '" cy="' + m[1] + '" r="' + r * .65 + '"/><circle data-h="c' + i + '" cx="' + c[0] + '" cy="' + c[1] + '" r="' + r * .85 + '"/>'; }).join('') + '</g>';
    });
    $('ov').innerHTML = h;
  }
  // The page as large as the glass allows, with rulers in the page's own millimetres.
  function fit() {
    var pg = cur(); if (!pg) return;
    var cs = getComputedStyle($('bed')), room = $('bed').clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 26;
    var w = Math.max(200, Math.min(room, Math.max(360, innerHeight * .76) * pg.w / pg.h)), k = w / pg.w, h = pg.h * k;
    $('view').style.width = $('rx').style.width = w + 'px'; $('ry').style.height = h + 'px'; $('bed').style.setProperty('--mm', k + 'px');
    function marks(len, side) { for (var i = 0, o = '', step = k < 1 ? 100 : 50; i < len - 12; i += step) o += '<i style="' + side + ':' + i * k + 'px">' + i + '</i>'; return o; }
    $('rx').innerHTML = marks(pg.w, 'left'); $('ry').innerHTML = marks(pg.h, 'top');
  }
  window.addEventListener('resize', fit);
  function icon(n) { return '<svg class="ic"><use href="#i-' + n + '"/></svg>'; }

  function paintPage() {
    var pg = cur(); document.body.classList.toggle('has-files', !!pg); $('pageCard').hidden = !pg; $('dropTitle').textContent = pg ? 'ลากไฟล์มาวางเพิ่มได้' : 'วางไฟล์สแกนลงบนกระจก'; if (!pg) return;
    $('tabs').innerHTML = S.pages.map(function (p, i) {
      return '<button data-page="' + p.id + '" class="' + (p === pg ? 'on' : '') + '" aria-pressed="' + (p === pg) + '" title="' + esc(p.name) + '"><img src="' + p.view + '" alt="">หน้า ' + (i + 1) + ' <small>' + ofPage(p.id).length + ' ชิ้น</small></button>';
    }).join('');
    $('pgName').textContent = pg.name;
    $('pgSize').textContent = (pg.known ? '' : 'ประมาณ ') + mm([Math.round(pg.w), Math.round(pg.h)]) + (pg.src.pdf ? '' : ' · ' + Math.round(pg.dpi) + ' dpi');
    if ($('pgImg').src !== pg.view) $('pgImg').src = pg.view;
    fit();
    $('ov').setAttribute('viewBox', '0 0 ' + pg.w + ' ' + pg.h);
    overlay(pg);
    $('view').classList.toggle('drawing', mode === 'draw');
    $('btnDraw').classList.toggle('on', mode === 'draw'); $('btnDraw').setAttribute('aria-pressed', mode === 'draw');
    $('btnFree').classList.toggle('on', free); $('btnFree').setAttribute('aria-pressed', free);
    $('btnUndo').disabled = !past.length;
    $('gap').value = String(pg.gap);
    var it = item(S.sel), here = it && it.page === pg.id;
    ['btnSplit', 'btnTurn', 'btnDel'].forEach(function (b) { $(b).disabled = !here; });
    var tips = [];
    if (mode === 'draw') tips.push('ลากกรอบคลุมชิ้นงานหนึ่งชิ้น กรอบเดิมที่อยู่ข้างในจะถูกแทนที่');
    if (!ofPage(pg.id).length) tips.push('ไม่พบชิ้นงานในหน้านี้ ใช้ “วาดกรอบเอง”');
    if (!pg.known) tips.push('ไฟล์ภาพนี้ไม่ได้บอก dpi ขนาดเป็นมิลลิเมตรจึงเป็นค่าประมาณที่ 300 dpi ถ้าเป็นบัตร ให้ติ๊ก “บัตร” เพื่อใช้ขนาดจริง');
    if (pg.kind === 'white') tips.push('พื้นหลังสีขาว: กระดาษขาวหาจากเงาบาง ๆ ที่ขอบ ถ้ากรอบชิดข้อความแทนขอบกระดาษ ให้วาดกรอบเอง หรือสแกนใหม่แบบเปิดฝา');
    if (pg.kind === 'dark') tips.push('พื้นหลังสีดำ: ของสีดำอาจกลืนกับพื้น และแสงรั่วที่ขอบกระจกอาจทำให้ชิ้นใกล้ขอบติดกัน ตรวจกรอบให้ครบ');
    if (pg.guessed) tips.push('มี ' + pg.guessed + ' ชิ้นที่เห็นขอบไม่ครบทุกด้าน จึงใช้ขนาดกระดาษมาตรฐานช่วยวางกรอบ ตรวจก่อนส่งออก');
    if (pg.lone) tips.push('มี ' + pg.lone + ' แผ่นที่ขาวเท่าฝาเครื่องจนเห็นขอบแค่ด้านเดียว ด้านตรงข้ามจึงวางตามข้อความ ถ้าต้องการเต็มแผ่น ให้ลากขอบเพิ่ม หรือสแกนแบบเปิดฝา');
    if (pg.loose) tips.push('มีข้อความที่ไม่เห็นขอบกระดาษเลย จึงใส่กรอบรอบข้อความทั้งก้อนแทน');
    if (pg.glare) tips.push('มีแสงรั่วที่ขอบกระจก และไม่ได้ใส่กรอบให้บริเวณนั้น ถ้ามีชิ้นงานอยู่ตรงนั้น ให้วาดกรอบเอง');
    if (pg.kind === 'colour') tips.push('พื้นหลังสี: ใช้กระดาษรองสีเดียวให้เต็มกระจกจะแม่นที่สุด');
    $('pgTip').innerHTML = tips.map(esc).join('<br>');
  }
  function paintList() {
    $('listCard').hidden = !S.items.length;
    var f = document.activeElement, keep = f && f.dataset && f.dataset.f === 'name' ? [f.dataset.id, f.selectionStart] : null, n = {}, names = fileNames(S.items);
    $('list').innerHTML = S.items.map(function (it, i) {
      var p = pageOf(it), d = ' data-id="' + it.id + '"', no = n[p.id] = (n[p.id] || 0) + 1;
      return '<article class="it' + (it.on ? '' : ' off') + (it.id === S.sel ? ' sel' : '') + '"' + d + '>' +
        '<button class="it-img" data-act="zoom"' + d + ' aria-label="ขยายภาพชิ้นที่ ' + no + '"><img src="' + it.url + '" alt=""></button>' +
        '<div class="it-bd"><div class="it-hd"><label class="chk"><input type="checkbox" data-f="on"' + d + (it.on ? ' checked' : '') + '> <b>หน้า ' + (S.pages.indexOf(p) + 1) + ' ชิ้นที่ ' + no + '</b></label><span>' + (p.known || it.card ? '' : '≈ ') + mm(sizeOf(it)) + '</span></div>' +
        '<input type="text" data-f="name"' + d + ' value="' + esc(it.name) + '" placeholder="' + esc(names[i]) + '" aria-label="ชื่อไฟล์" autocomplete="off">' +
        '<div class="btn-row"><button class="btn btn-ghost btn-sm" data-act="turn"' + d + ' title="หมุน 90°" aria-label="หมุน 90 องศา">' + icon('turn') + '90°</button>' +
        '<button class="btn btn-ghost btn-sm" data-act="edit"' + d + '>แก้กรอบ</button>' +
        '<button class="btn btn-ghost btn-sm" data-act="up"' + d + ' title="เลื่อนลำดับขึ้น" aria-label="เลื่อนลำดับขึ้น"' + (i && S.items[i - 1].page === it.page ? '' : ' disabled') + '>' + icon('up') + '</button>' +
        '<label class="chk" title="ใช้ขนาดบัตรจริง 85.6 × 54 มม."><input type="checkbox" data-f="card"' + d + (it.card ? ' checked' : '') + '> บัตร</label></div></div></article>';
    }).join('');
    if (keep) { var e = $('list').querySelector('[data-f="name"][data-id="' + keep[0] + '"]'); if (e) { e.focus(); e.setSelectionRange(keep[1], keep[1]); } }
  }
  function chosen() { return S.items.filter(function (i) { return i.on; }); }
  function forWord() { return chosen().filter(function (i) { return O.what === 'all' || i.card; }); }

  // One A4 page: `per` pieces stacked, centred both ways, at real size × scale.
  function layout() {
    var l = forWord(), out = [], per = +O.per, GAP = 10;
    for (var i = 0; i < l.length; i += per) {
      var g = l.slice(i, i + per), k = O.scale / 100, z = g.map(sizeOf), w = Math.max.apply(0, z.map(function (s) { return s[0]; })), h = z.reduce(function (a, s) { return a + s[1]; }, 0), room = 277 - GAP * (g.length - 1);
      var fit = Math.min(1, 190 / (w * k), room / (h * k)); k *= fit;
      var y = (297 - h * k - GAP * (g.length - 1)) / 2;
      out.push({ shrunk: fit < 0.999, k: k, boxes: g.map(function (it, j) { var b = { it: it, w: z[j][0] * k, h: z[j][1] * k, x: (210 - z[j][0] * k) / 2, y: y }; y += b.h + GAP; return b; }) });
    }
    return out;
  }
  function paintExport() {
    var n = chosen().length, w = forWord(), cards = w.filter(function (i) { return i.card; }), L = layout();
    $('nOut').textContent = n; $('nPages').textContent = S.pages.length;
    $('btnPages').disabled = busy || !S.pages.length;
    $('btnZip').disabled = $('btnPdf').disabled = busy || !n;
    $('btnZip').textContent = n === 1 ? 'ดาวน์โหลดภาพ' : 'ดาวน์โหลดภาพแยกชิ้น (ZIP)';
    $('btnPages').textContent = S.pages.length === 1 ? 'ดาวน์โหลดทั้งหน้าเป็นภาพ' : 'ดาวน์โหลดทุกหน้าเป็นภาพ (ZIP)';
    $('btnDocx').disabled = busy || !w.length;
    var allCards = chosen().filter(function (i) { return i.card; });
    $('btnCopy').disabled = busy || !allCards.length || allCards.length > 2;
    $('btnReset').disabled = busy || !S.pages.length;
    $('a4').innerHTML = L.map(function (p, i) {
      return '<div class="sheet" aria-label="หน้า Word ที่ ' + (i + 1) + '">' + p.boxes.map(function (b) {
        return '<img src="' + b.it.url + '" alt="" style="left:' + b.x / 2.1 + '%;top:' + b.y / 2.97 + '%;width:' + b.w / 2.1 + '%;height:' + b.h / 2.97 + '%;' + (b.it.card && O.round ? 'border-radius:' + CARD_R / CARD[0] * 100 + '%/' + CARD_R / CARD[1] * 100 + '%' : '') + '">';
      }).join('') + '</div>';
    }).join('');
    var t = '';
    if (n && !w.length) t = 'ยังไม่มีชิ้นไหนเป็นบัตร ติ๊ก “บัตร” ที่ชิ้นงาน หรือเลือก “ทุกชิ้นที่เลือก”';
    else if (L.some(function (p) { return p.shrunk; })) t = 'มีหน้าที่ใหญ่เกิน A4 จึงย่อลงให้พอดี ไม่ใช่ขนาดจริง';
    else if (allCards.length > 2) t = 'ทำสำเนารับรองได้ครั้งละ 2 ด้าน เลือกบัตรไว้เกินอยู่ ' + (allCards.length - 2) + ' ชิ้น';
    $('wordTip').textContent = t;
  }
  function paint() { paintPage(); paintList(); paintExport(); }

  // ── Export ───────────────────────────────────────────────────────────────
  function dpiFor(pg) { return O.dpi === 'src' ? pg.dpi : Math.min(+O.dpi, pg.src.pdf ? 600 : pg.dpi); }   // never enlarged
  function render(it, tone, least) {                      // → { px, w, h, dpi }
    var pg = pageOf(it), dpi = Math.max(dpiFor(pg), Math.min(least || 0, pg.dpi)), k = dpi / 25.4, q = edged(it), s = sizeOf(it);
    var x0 = Math.max(0, Math.min.apply(0, q.map(function (c) { return c[0]; })) - 1), y0 = Math.max(0, Math.min.apply(0, q.map(function (c) { return c[1]; })) - 1);
    var x1 = Math.min(pg.w, Math.max.apply(0, q.map(function (c) { return c[0]; })) + 1), y1 = Math.min(pg.h, Math.max.apply(0, q.map(function (c) { return c[1]; })) + 1);
    if (!(x1 > x0 && y1 > y0)) return Promise.reject(new Error('กรอบอยู่นอกหน้า'));
    return region(pg, x0, y0, x1 - x0, y1 - y0, dpi).then(function (cv) {
      var d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height), W = Math.max(1, Math.round(s[0] * k)), H = Math.max(1, Math.round(s[1] * k)); free_(cv);
      return ask({ cmd: 'warp', px: d.data.buffer, w: d.width, h: d.height, quad: q.map(function (c) { return [(c[0] - x0) * k, (c[1] - y0) * k]; }), W: W, H: H, tone: tone || O.tone }, [d.data.buffer])
        .then(function (px) { return { px: px, w: W, h: H, dpi: dpi }; });
    });
  }
  function encode(r, fmt) {                        // bytes with the resolution written in
    return blobOf(r.px, r.w, r.h, fmt === 'png' ? 'image/png' : 'image/jpeg', .93).then(function (b) { return b.arrayBuffer(); }).then(function (a) {
      var u = new Uint8Array(a), d = Math.round(r.dpi);
      if (fmt !== 'png') { if (u[2] === 0xFF && u[3] === 0xE0 && u[6] === 0x4A) { u[13] = 1; u[14] = u[16] = d >> 8; u[15] = u[17] = d & 255; } return u; }
      var pm = Math.round(r.dpi / 0.0254), body = new Uint8Array([112, 72, 89, 115].concat([].slice.call(be(pm)), [].slice.call(be(pm)), [1]));
      return join([u.subarray(0, 33), new Uint8Array([0, 0, 0, 9]), body, be(crc(body)), u.subarray(33)]); // pHYs, right after IHDR
    });
  }
  function be(n) { return new Uint8Array([n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255]); }
  function join(l) { var n = l.reduce(function (a, x) { return a + x.length; }, 0), o = new Uint8Array(n), p = 0; l.forEach(function (x) { o.set(x, p); p += x.length; }); return o; }
  function bytes(s) { return new TextEncoder().encode(s); }

  var CRC = (function () { for (var t = [], n = 0; n < 256; n++) { for (var c = n, k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc(u) { for (var c = -1, i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
  function rec(f) { return new Uint8Array(f.reduce(function (a, x) { for (var i = 0; i < x[1]; i++) a.push(Math.floor(x[0] / Math.pow(256, i)) & 255); return a; }, [])); }
  function buildZip(files, type) {                 // stored, not deflated: pictures do not compress further
    var out = [], dir = [], pos = 0, d = new Date(), t = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), dt = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    files.forEach(function (f) {
      var name = bytes(f.name), n = f.data.length, common = [[20, 2], [0x0800, 2], [0, 2], [t, 2], [dt, 2], [crc(f.data), 4], [n, 4], [n, 4], [name.length, 2], [0, 2]], h = rec([[0x04034b50, 4]].concat(common));
      dir.push(rec([[0x02014b50, 4], [20, 2]].concat(common, [[0, 2], [0, 2], [0, 2], [0, 4], [pos, 4]])), name);
      out.push(h, name, f.data); pos += h.length + name.length + n;
    });
    var size = dir.reduce(function (s, x) { return s + x.length; }, 0);
    return new Blob(out.concat(dir, [rec([[0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [size, 4], [pos, 4], [0, 2]])]), { type: type || 'application/zip' });
  }
  function buildPdf(list) {                        // one page per piece, at its real size
    var out = [], pos = 0, at = [];
    function put(x) { x = typeof x === 'string' ? Uint8Array.from(x, function (c) { return c.charCodeAt(0); }) : x; out.push(x); pos += x.length; }
    function obj(n, x) { at[n] = pos; put(n + ' 0 obj\n' + x); }
    put('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    obj(1, '<</Type/Catalog/Pages 2 0 R>>\nendobj\n');
    obj(2, '<</Type/Pages/Count ' + list.length + '/Kids[' + list.map(function (_, i) { return (3 + i * 3) + ' 0 R'; }).join(' ') + ']>>\nendobj\n');
    list.forEach(function (r, i) {
      var n = 3 + i * 3, W = (r.w * 72 / r.dpi).toFixed(2), H = (r.h * 72 / r.dpi).toFixed(2), c = 'q ' + W + ' 0 0 ' + H + ' 0 0 cm /I Do Q';
      obj(n, '<</Type/Page/Parent 2 0 R/MediaBox[0 0 ' + W + ' ' + H + ']/Resources<</XObject<</I ' + (n + 1) + ' 0 R>>>>/Contents ' + (n + 2) + ' 0 R>>\nendobj\n');
      obj(n + 1, '<</Type/XObject/Subtype/Image/Width ' + r.w + '/Height ' + r.h + '/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ' + r.jpg.length + '>>\nstream\n');
      put(r.jpg); put('\nendstream\nendobj\n');
      obj(n + 2, '<</Length ' + c.length + '>>\nstream\n' + c + '\nendstream\nendobj\n');
    });
    var x = pos, n = 3 + list.length * 3;
    put('xref\n0 ' + n + '\n0000000000 65535 f \n');
    for (var i = 1; i < n; i++) put(('0000000000' + at[i]).slice(-10) + ' 00000 n \n');
    put('trailer\n<</Size ' + n + '/Root 1 0 R>>\nstartxref\n' + x + '\n%%EOF\n');
    return new Blob(out, { type: 'application/pdf' });
  }

  function clean(s) { return s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^[. ]+|[. ]+$/g, '').slice(0, 120); }
  function unique(l) { var used = {}; return l.map(function (b) { var n = b, k = 2; while (used[n.toLowerCase()]) n = b + '_' + k++; used[n.toLowerCase()] = 1; return n; }); }
  function pageStem(p) { return clean(p.base) + (p.many ? '_p' + p.no : ''); }
  function fileNames(list) {
    var n = {}, no = {}; S.items.forEach(function (i) { no[i.id] = n[i.page] = (n[i.page] || 0) + 1; });
    return unique(list.map(function (i) { return clean(i.name.trim()) || pageStem(pageOf(i)) + '_' + two(no[i.id]); }));
  }
  function stem() { var b = S.pages.map(function (p) { return p.base; }).filter(function (x, i, a) { return a.indexOf(x) === i; }); return clean(b[0]) + (b.length > 1 ? '_and' + (b.length - 1) + 'more' : ''); }
  function download(blob, name) { var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000); }
  function give(files, name) { if (files.length === 1) download(new Blob([files[0].data], { type: /png$/.test(files[0].name) ? 'image/png' : 'image/jpeg' }), files[0].name); else download(buildZip(files), name + '.zip'); }

  function savePages() {
    run(function () {
      var out = [], names = unique(S.pages.map(pageStem));
      return each(S.pages, function (pg, i) {
        progress('กำลังแปลงหน้า ' + (i + 1) + ' จาก ' + S.pages.length + '…', i / S.pages.length);
        var name = names[i] + '.' + O.fmt;
        if (pg.src.raw && O.fmt === 'jpg' && O.tone === 'asis' && dpiFor(pg) >= pg.dpi - 1) { out.push({ name: name, data: pg.src.raw }); return; }
        var dpi = dpiFor(pg);
        return region(pg, 0, 0, pg.w, pg.h, dpi).then(function (cv) {
          var d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height), r = { px: d.data.buffer, w: cv.width, h: cv.height, dpi: dpi }; free_(cv);
          if (O.tone === 'asis') return r;
          return ask({ cmd: 'warp', px: r.px, w: r.w, h: r.h, quad: [[0, 0], [r.w, 0], [r.w, r.h], [0, r.h]], W: r.w, H: r.h, tone: O.tone }, [r.px]).then(function (px) { r.px = px; return r; });
        }).then(function (r) { return encode(r, O.fmt); }).then(function (u) { out.push({ name: name, data: u }); });
      }).then(function () { letGo(); give(out, stem() + '_pages'); });
    });
  }
  function renderAll(list, f, tone, least) {                    // page by page, so each scan is decoded once
    var out = [], left = list.slice().sort(function (a, b) { return a.page - b.page; });
    return each(left, function (it, i) {
      progress('กำลังตัดชิ้นที่ ' + (i + 1) + ' จาก ' + list.length + '…', i / list.length);
      return render(it, tone, least).then(function (r) { return f(it, r); }).then(function (x) { out[list.indexOf(it)] = x; });
    }).then(function () { letGo(); return out; });
  }
  function saveItems() {
    run(function () { var l = chosen(), names = fileNames(l); return renderAll(l, function (it, r) { return encode(r, O.fmt); }).then(function (u) { give(u.map(function (d, i) { return { name: names[i] + '.' + O.fmt, data: d }; }), stem()); }); });
  }
  function savePdf() {
    run(function () { return renderAll(chosen(), function (it, r) { return encode(r, 'jpg').then(function (j) { return { jpg: j, w: r.w, h: r.h, dpi: r.dpi }; }); }).then(function (l) { download(buildPdf(l), stem() + '_cropped.pdf'); }); });
  }

  // ── Word ─────────────────────────────────────────────────────────────────
  function rounded(r) {                            // the card's own corners, on a transparent ground
    var k = r.w / CARD[0], cv = canvas(r.w, r.h), x = cv.getContext('2d'), t = canvas(r.w, r.h), a = CARD_R * k;
    t.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(r.px), r.w, r.h), 0, 0);
    x.clearRect(0, 0, r.w, r.h); x.beginPath(); x.moveTo(a, 0); x.arcTo(r.w, 0, r.w, r.h, a); x.arcTo(r.w, r.h, 0, r.h, a); x.arcTo(0, r.h, 0, 0, a); x.arcTo(0, 0, r.w, 0, a); x.closePath(); x.clip(); x.drawImage(t, 0, 0);
    var px = x.getImageData(0, 0, r.w, r.h).data.buffer; free_(cv); free_(t);
    var c2 = document.createElement('canvas'); c2.width = r.w; c2.height = r.h; c2.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px), r.w, r.h), 0, 0);
    return new Promise(function (ok) { c2.toBlob(ok, 'image/png'); }).then(function (b) { return b.arrayBuffer(); }).then(function (b) { return new Uint8Array(b); });
  }
  function emu(v) { return Math.round(v * 36000); }
  function buildDocx(L, pics) {
    var X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', P = 'http://schemas.openxmlformats.org/package/2006/', files = [], rels = '', n = 0;
    var body = L.map(function (p, i) {
      return '<w:p><w:pPr>' + (i ? '<w:pageBreakBefore/>' : '') + '<w:spacing w:before="0" w:after="0"/></w:pPr>' + p.boxes.map(function (b) {
        var pic = pics[n++], file = 'image' + n + '.' + pic.ext, cx = emu(b.w), cy = emu(b.h);
        files.push({ name: 'word/media/' + file, data: pic.data });
        rels += '<Relationship Id="rId' + (n + 1) + '" Type="' + R + '/image" Target="media/' + file + '"/>';
        // Placed from the edge of the page, not in a line of text, so the position is exact and can still be dragged.
        return '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="' + n + '" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>' +
          '<wp:positionH relativeFrom="page"><wp:posOffset>' + emu(b.x) + '</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>' + emu(b.y) + '</wp:posOffset></wp:positionV>' +
          '<wp:extent cx="' + cx + '" cy="' + cy + '"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="' + n + '" name="Picture ' + n + '"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
          '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="' + n + '" name="' + file + '"/><pic:cNvPicPr><a:picLocks noChangeAspect="1"/></pic:cNvPicPr></pic:nvPicPr>' +
          '<pic:blipFill><a:blip r:embed="rId' + (n + 1) + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>';
      }).join('') + '</w:p>';
    }).join('');
    function add(name, s) { files.unshift({ name: name, data: bytes(X + s) }); }
    add('word/_rels/document.xml.rels', '<Relationships xmlns="' + P + 'relationships"><Relationship Id="rId1" Type="' + R + '/styles" Target="styles.xml"/>' + rels + '</Relationships>');
    add('word/styles.xml', '<w:styles xmlns:w="' + W + '"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="TH SarabunPSK" w:hAnsi="TH SarabunPSK" w:cs="TH SarabunPSK"/><w:sz w:val="32"/><w:szCs w:val="32"/><w:lang w:val="en-US" w:bidi="th-TH"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>');
    add('word/document.xml', '<w:document xmlns:w="' + W + '" xmlns:r="' + R + '" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>' + body +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>');
    add('_rels/.rels', '<Relationships xmlns="' + P + 'relationships"><Relationship Id="rId1" Type="' + R + '/officeDocument" Target="word/document.xml"/></Relationships>');
    add('[Content_Types].xml', '<Types xmlns="' + P + 'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
    return buildZip(files, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  }
  function saveDocx() {
    run(function () {
      var L = layout();
      return renderAll(forWord(), function (it, r) { return it.card && O.round ? rounded(r).then(function (u) { return { data: u, ext: 'png' }; }) : encode(r, 'jpg').then(function (u) { return { data: u, ext: 'jpg' }; }); })
        .then(function (pics) { download(buildDocx(L, pics), stem() + '.docx'); toast('บันทึก Word แล้ว ถ้าพิมพ์ให้เลือกขนาด 100%'); });
    });
  }

  // ── To and from Certified ID Copy, window to window: nothing is stored on the way ──
  var LOCAL = location.protocol === 'file:', ORIGIN = LOCAL ? '*' : location.origin, partner = null, parcel = null;
  var fromCopy = /from=id-copy/.test(location.hash) && window.opener;
  function sendCards() {
    var l = chosen().filter(function (i) { return i.card; });
    partner = fromCopy && !window.opener.closed ? window.opener : window.open('certified-id-copy.html#from=scan-cropper', '_blank'); parcel = null; ready = false;
    if (!partner) { toast('เบราว์เซอร์กันหน้าต่างใหม่ไว้ กรุณาอนุญาต pop-up ของหน้านี้'); return; }
    run(function () {
      return renderAll(l, function (it, r) { return encode(r, 'png'); }, 'asis', 300).then(function (u) {
        parcel = { jt: 'id-copy-cards', files: u.map(function (d, i) { return new File([d], 'card-' + (i + 1) + '.png', { type: 'image/png' }); }) };
        if (partner === window.opener) { partner.postMessage(parcel, ORIGIN); toast('ส่งบัตรไปที่ Certified ID Copy แล้ว กลับไปที่แท็บนั้นได้เลย'); } else deliver();
      });
    });
  }
  var ready = false;
  function deliver() { if (ready && parcel && partner) { partner.postMessage(parcel, ORIGIN); parcel = null; } }
  window.addEventListener('message', function (e) {
    if (!LOCAL && e.origin !== location.origin || !e.data) return;
    if (e.data.jt === 'id-copy-ready' && e.source === partner) { ready = true; deliver(); }
    if (e.data.jt === 'scan-cropper-files' && fromCopy && e.source === window.opener) addFiles(e.data.files);
  });

  // ── Events ───────────────────────────────────────────────────────────────
  var drop = $('drop');
  drop.onclick = function () { $('fileInput').click(); };
  drop.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('fileInput').click(); } };
  $('fileInput').onchange = function () { addFiles(this.files); this.value = ''; };
  ['dragenter', 'dragover'].forEach(function (n) { document.addEventListener(n, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (n) { document.addEventListener(n, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
  document.addEventListener('drop', function (e) { if (e.dataTransfer) addFiles(e.dataTransfer.files); });

  $('tabs').onclick = function (e) { var b = e.target.closest('[data-page]'); if (b) { S.cur = +b.dataset.page; mode = null; paint(); } };
  $('btnDraw').onclick = function () { mode = mode === 'draw' ? null : 'draw'; paintPage(); };
  $('btnFree').onclick = function () { free = !free; paintPage(); };
  $('btnUndo').onclick = undo;
  $('btnTurn').onclick = function () { var it = item(S.sel); if (it) change(it, { quad: turn(it.quad) }); };
  $('btnDel').onclick = remove;
  $('btnSplit').onclick = function () {
    var it = item(S.sel), pg = it && pageOf(it); if (!it) return;
    run(function () { return needWork(pg).then(function () { return ask({ cmd: 'split', quad: it.quad }); }).then(function (q) { return previews(q.map(function (x) { return make(pg, x); })); }).then(function (l) { remember(); put(it, l); S.sel = l[0].id; }); });
  };
  $('gap').onchange = function () { var pg = cur(), v = +this.value; run(function () { remember(); pg.gap = v; S.sel = null; return detect(pg); }); };
  function undo() { if (busy || !past.length) return; var p = past.pop(); S.items = p.items; S.sel = p.sel; paint(); }
  function remove() { var it = item(S.sel); if (!it || busy) return; remember(); put(it, []); S.sel = null; paint(); toast('ลบกรอบแล้ว กด “เลิกทำ” เพื่อเอากลับมา'); }
  function select(id) { S.sel = id; var it = item(id); if (it) S.cur = it.page; paintPage(); [].forEach.call($('list').children, function (a) { a.classList.toggle('sel', +a.dataset.id === id); }); }

  // dragging on the page
  var drag = null;
  function at(e) { var b = $('ov').getBoundingClientRect(), p = cur(); return [Math.max(0, Math.min(p.w, (e.clientX - b.left) / b.width * p.w)), Math.max(0, Math.min(p.h, (e.clientY - b.top) / b.height * p.h))]; }
  $('ov').addEventListener('pointerdown', function (e) {
    if (busy || e.button) return;
    var p = at(e);
    if (mode === 'draw') { drag = { h: 'box', a: p, b: p }; }
    else {
      var h = e.target.closest('[data-h]'), g = e.target.closest('[data-id]');
      if (!g) { select(null); return; }
      var it = item(g.dataset.id); if (it.id !== S.sel) select(it.id);
      drag = { h: h ? h.dataset.h : 'm', a: p, it: it, q: it.quad };
    }
    $('ov').setPointerCapture(e.pointerId); $('ov').focus({ preventScroll: true }); e.preventDefault();
  });
  function spin(q, a) { var c = ScanEngine.centre(q), x = Math.cos(a), y = Math.sin(a); return q.map(function (p) { var u = p[0] - c[0], v = p[1] - c[1]; return [c[0] + u * x - v * y, c[1] + u * y + v * x]; }); }
  function moved(d, p) {                           // the quad while a handle is being dragged
    var q = d.q, i = +d.h[1], dx = p[0] - d.a[0], dy = p[1] - d.a[1];
    function along(u) { return dx * u[0] + dy * u[1]; }
    if (d.h === 'm') return q.map(function (c) { return [c[0] + dx, c[1] + dy]; });
    if (d.h === 'r') { var c = ScanEngine.centre(q); return spin(q, Math.atan2(p[1] - c[1], p[0] - c[0]) - Math.atan2(d.a[1] - c[1], d.a[0] - c[0])); }
    if (d.h[0] === 's') {                          // one side, straight out or in
      var j = (i + 1) % 4, o = unit(mid(q[(i + 2) % 4], q[(i + 3) % 4]), mid(q[i], q[j])), s = ScanEngine.size(q)[i % 2 ? 0 : 1], k = Math.max(along(o), 3 - s);
      return q.map(function (c, n) { return n === i || n === j ? [c[0] + o[0] * k, c[1] + o[1] * k] : c; });
    }
    if (free) return q.map(function (c, n) { return n === i ? [c[0] + dx, c[1] + dy] : c; });
    var O2 = q[(i + 2) % 4], u = unit(q[0], q[1]), v = unit(q[0], q[3]), P = [q[i][0] + dx - O2[0], q[i][1] + dy - O2[1]];   // corner: stays a rectangle
    var su = i === 1 || i === 2 ? 1 : -1, sv = i > 1 ? 1 : -1, du = su * Math.max(3, su * (P[0] * u[0] + P[1] * u[1])), dv = sv * Math.max(3, sv * (P[0] * v[0] + P[1] * v[1]));
    var U = [O2[0] + du * u[0], O2[1] + du * u[1]], V = [O2[0] + dv * v[0], O2[1] + dv * v[1]], r = q.slice();
    r[i] = [U[0] + dv * v[0], U[1] + dv * v[1]]; r[i ^ 1] = V; r[3 - i] = U; return r;
  }
  $('ov').addEventListener('pointermove', function (e) {
    if (!drag) return; var p = at(e); drag.b = p;
    if (drag.h === 'box') { overlay(cur()); $('ov').insertAdjacentHTML('beforeend', '<rect class="band" x="' + Math.min(drag.a[0], p[0]) + '" y="' + Math.min(drag.a[1], p[1]) + '" width="' + Math.abs(p[0] - drag.a[0]) + '" height="' + Math.abs(p[1] - drag.a[1]) + '"/>'); return; }
    if (Math.hypot(p[0] - drag.a[0], p[1] - drag.a[1]) > .3) { drag.now = moved(drag, p); overlay(cur(), { id: drag.it.id, quad: drag.now }); }
  });
  function drop_() {
    var d = drag, pg = cur(); drag = null; if (!d) return;
    if (d.h !== 'box') { if (d.now) change(d.it, { quad: d.now }); return; }
    var b = [Math.min(d.a[0], d.b[0]), Math.min(d.a[1], d.b[1]), Math.max(d.a[0], d.b[0]), Math.max(d.a[1], d.b[1])];
    if (b[2] - b[0] < 5 || b[3] - b[1] < 5) { paintPage(); toast('ลากกรอบให้คลุมทั้งชิ้น'); return; }
    mode = null;
    run(function () {
      return needWork(pg).then(function () { return ask({ cmd: 'snap', box: b }); }).then(function (q) { return preview(make(pg, q)); }).then(function (n) {
        remember();
        var keep = ofPage(pg.id).filter(function (i) { var c = ScanEngine.centre(i.quad); return !(c[0] > b[0] && c[0] < b[2] && c[1] > b[1] && c[1] < b[3]); });
        setPage(pg, keep.concat(n)); S.sel = n.id;
      });
    });
  }
  $('ov').addEventListener('pointerup', drop_);
  $('ov').addEventListener('pointercancel', function () { drag = null; paintPage(); });
  $('ov').addEventListener('keydown', function (e) {
    var it = item(S.sel), k = e.shiftKey ? 5 : .5, v = { ArrowUp: [0, -k], ArrowDown: [0, k], ArrowLeft: [-k, 0], ArrowRight: [k, 0] }[e.key];
    if (e.key === 'Escape') { mode = null; drag = null; S.sel = null; paintPage(); return; }
    if (!it || busy) return;
    if (v) { e.preventDefault(); change(it, { quad: it.quad.map(function (c) { return [c[0] + v[0], c[1] + v[1]]; }) }); }
    if (e.key === '[' || e.key === ']') change(it, { quad: spin(it.quad, (e.key === '[' ? -.25 : .25) * Math.PI / 180) });
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(); }
  });
  document.addEventListener('keydown', function (e) { if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !/^(INPUT|SELECT)$/.test(e.target.tagName)) { e.preventDefault(); undo(); } });

  $('list').addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]'), it = b && item(b.dataset.id); if (!it) return;
    var act = b.dataset.act;
    if (act === 'turn') change(it, { quad: turn(it.quad) });
    if (act === 'edit') { select(it.id); $('pageCard').scrollIntoView({ block: 'start' }); $('ov').focus({ preventScroll: true }); }
    if (act === 'up' && !busy) { remember(); var i = S.items.indexOf(it), l = S.items.slice(); l[i] = l[i - 1]; l[i - 1] = it; S.items = l; paint(); }
    if (act === 'zoom') run(function () { return render(it).then(function (r) { return encode(r, 'jpg'); }).then(function (u) { if (zoomUrl) URL.revokeObjectURL(zoomUrl); $('zoomImg').src = zoomUrl = URL.createObjectURL(new Blob([u], { type: 'image/jpeg' })); $('zoom').showModal(); }); });
  });
  var zoomUrl = null;
  $('list').addEventListener('input', function (e) { if (e.target.dataset.f !== 'name') return; var it = item(e.target.dataset.id); put(it, Object.assign({}, it, { name: e.target.value })); });
  $('list').addEventListener('change', function (e) {
    var f = e.target.dataset.f, it = item(e.target.dataset.id); if (!it) return;
    if (f === 'on') { remember(); put(it, Object.assign({}, it, { on: e.target.checked })); paint(); }
    if (f === 'card') {
      var c = e.target.checked, s = ScanEngine.size(it.quad), a = Math.max(s[0], s[1]) / Math.min(s[0], s[1]);
      if (c && Math.abs(a / (CARD[0] / CARD[1]) - 1) > .12) toast('สัดส่วนของชิ้นนี้ไม่ตรงกับบัตร ภาพอาจยืดหรือหด ตรวจกรอบก่อนใช้');
      change(it, { card: c, quad: c && s[1] > s[0] ? turn(it.quad) : it.quad });
    }
    if (f === 'name') setTimeout(function () { if (!busy) paintList(); }, 0);
  });
  $('zoomClose').onclick = function () { $('zoom').close(); };
  $('zoom').onclick = function (e) { if (e.target === this) this.close(); };

  Object.keys(DEF).forEach(function (k) {
    var el = $('o_' + k); if (el.type === 'checkbox') el.checked = O[k]; else el.value = String(O[k]);
    el.onchange = function () {
      O[k] = el.type === 'checkbox' ? el.checked : typeof DEF[k] === 'number' ? +el.value : el.value; save();
      if ((k === 'pad' || k === 'tone') && S.items.length) run(function () { return previews(S.items).then(function (l) { S.items = l; past = []; }); }); else paintExport();
    };
  });
  $('btnPages').onclick = savePages; $('btnZip').onclick = saveItems; $('btnPdf').onclick = savePdf; $('btnDocx').onclick = saveDocx; $('btnCopy').onclick = sendCards;
  $('btnReset').onclick = function () {
    if (!confirm('ล้างไฟล์และชิ้นงานทั้งหมดในหน้านี้?')) return;
    S.items.forEach(function (i) { URL.revokeObjectURL(i.url); }); S.pages.forEach(function (p) { URL.revokeObjectURL(p.view); });
    letGo(); workId = null; past = []; mode = null; S = { pages: [], items: [], cur: null, sel: null }; $('fileWarn').textContent = ''; paint();
  };
  window.addEventListener('beforeunload', function (e) { if (S.items.length) e.preventDefault(); });

  window.__scan = { S: S, O: O, addFiles: addFiles, layout: layout, state: function () { return S; }, isBusy: function () { return busy; } };   // for tests
  paint();
  if (fromCopy) { $('fromCopy').hidden = false; window.opener.postMessage({ jt: 'scan-cropper-ready' }, ORIGIN); }
})();
