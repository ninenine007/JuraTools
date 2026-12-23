(function () {
  'use strict';

  var GLYPHS = '__GLYPHS__';
  var KEY = 'stampReceipts_v1';
  var DPI = 300, MM = DPI / 25.4;
  var $ = function (id) { return document.getElementById(id); };

  /* pages:    { id, name, src, w, h, thumb, skipped }   src() renders the page again at 300 dpi
     receipts: { id, page, geo, jpg, url, strip, w, h, doc, rec, docSure, recSure, on }
     `on` is null while automatic (duplicates off, the rest on), true/false once chosen. */
  var S = { pages: [], receipts: [], fmt: 'both', from: '', to: '' }, seq = 0, busy = false, drawing = null;

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function toast(t) { var e = $('toast'); e.textContent = t; e.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(function () { e.classList.remove('show'); }, 2600); }
  function pad6(n) { return ('000000' + n).slice(-6); }

  // Only how files are named is remembered. Nothing read from a receipt is ever stored.
  function save() { try { localStorage.setItem(KEY, JSON.stringify({ fmt: S.fmt })); } catch (e) {} }
  try { var st = JSON.parse(localStorage.getItem(KEY) || 'null'); if (st && /^(both|run|full)$/.test(st.fmt)) S.fmt = st.fmt; } catch (e) {}

  // ── Worker — the engine runs off the main thread ─────────────────────────
  function blobUrl(id, tail) { return URL.createObjectURL(new Blob([$(id).textContent, tail || ''], { type: 'text/javascript' })); }
  var workerTail = ';(' + function () {
    var E = self.ReceiptEngine, g = null, img = null;
    function pack(r) {
      var c = E.crop(img, r, 0), o = { geo: r, w: c.width, h: c.height, px: c.data.buffer };
      if (r.docAt) {            // the printed number, to check the reading against
        var a = r.deg * Math.PI / 180, W = 552, H = 60, dx = r.docAt.x + 261 - r.w / 2, dy = r.docAt.y + 20 - r.h / 2;
        o.strip = E.crop(img, { cx: r.cx + dx * Math.cos(a) + dy * Math.sin(a), cy: r.cy - dx * Math.sin(a) + dy * Math.cos(a), deg: r.deg, w: W, h: H }, 0).data.buffer;
        o.sw = W; o.sh = H;
      }
      return o;
    }
    self.onmessage = function (ev) {
      var m = ev.data, out;
      try {
        if (m.cmd === 'init') { g = E.unpack(m.glyphs); return; }
        if (m.cmd === 'load') { img = { width: m.w, height: m.h, data: new Uint8ClampedArray(m.px) }; out = {}; }
        if (m.cmd === 'find') { var f = E.find(img, g); out = { skipped: f.skipped, list: f.receipts.map(pack) }; }
        if (m.cmd === 'box') out = { list: [pack(E.readBlock(img, m.blk, g))] };
        if (m.cmd === 'crop') out = { list: [pack(m.geo)] };
        if (m.cmd === 'drop') { img = null; out = {}; }
        self.postMessage({ id: m.id, out: out }, (out.list || []).reduce(function (t, o) { t.push(o.px); if (o.strip) t.push(o.strip); return t; }, []));
      } catch (e) { self.postMessage({ id: m.id, err: String(e && e.message || e) }); }
    };
  } + ')();';
  var worker = new Worker(blobUrl('engineSrc', workerTail)), waiting = {}, loaded = null;
  worker.postMessage({ cmd: 'init', glyphs: GLYPHS });
  worker.onmessage = function (ev) { var w = waiting[ev.data.id]; delete waiting[ev.data.id]; if (ev.data.err) w[1](new Error(ev.data.err)); else w[0](ev.data.out); };
  worker.onerror = function (e) { Object.keys(waiting).forEach(function (k) { waiting[k][1](new Error(e.message || 'worker')); delete waiting[k]; }); };
  function ask(m, transfer) { return new Promise(function (ok, no) { m.id = ++seq; waiting[m.id] = [ok, no]; worker.postMessage(m, transfer || []); }); }
  function loadPage(id, cv) {
    var d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height);
    loaded = id;
    return ask({ cmd: 'load', w: cv.width, h: cv.height, px: d.data.buffer }, [d.data.buffer]);
  }
  function needPage(pg) { return loaded === pg.id ? Promise.resolve() : pg.src().then(function (cv) { return loadPage(pg.id, cv).then(function () { cv.width = cv.height = 0; }); }); }

  // ── Reading files ────────────────────────────────────────────────────────
  var pdfjs = window.pdfjsLib;
  pdfjs.GlobalWorkerOptions.workerSrc = blobUrl('pdfWorkerSrc');
  function canvas(w, h) { var c = document.createElement('canvas'); c.width = Math.round(w); c.height = Math.round(h); var x = c.getContext('2d', { willReadFrequently: true }); if (!x) throw new Error('หน่วยความจำไม่พอ'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); return c; }

  function pdfPages(file) {
    return file.arrayBuffer().then(function (b) {
      return pdfjs.getDocument({ data: new Uint8Array(b), isEvalSupported: false }).promise;
    }).then(function (doc) {
      var out = [];
      for (var i = 1; i <= doc.numPages; i++) (function (n) {
        out.push({ name: file.name + ' หน้า ' + n, tries: [1], src: function () {
          return doc.getPage(n).then(function (p) {
            var vp = p.getViewport({ scale: DPI / 72 });
            if (vp.width * vp.height > 6e7) throw new Error('หน้ากระดาษใหญ่เกิน A2');
            var cv = canvas(vp.width, vp.height);
            return p.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise.then(function () { p.cleanup(); return cv; });
          });
        } });
      })(i);
      return out;
    });
  }
  // A picture does not always say its resolution, so the likely ones are tried until a receipt can be read.
  function imagePages(file) {
    var url = URL.createObjectURL(file), im = new Image();
    im.src = url;
    return im.decode().then(function () {
      var tries = [600, 300, 200, 400].map(function (d) { return DPI / d; }).filter(function (k) { return im.width * im.height * k * k < 6e7 && im.width * k > 800; });
      return [{ name: file.name, tries: tries.length ? tries : [1], src: function (k) {
        k = k || this.k; var cv = canvas(im.width * k, im.height * k), c = cv.getContext('2d');
        c.imageSmoothingQuality = 'high'; c.drawImage(im, 0, 0, cv.width, cv.height); return Promise.resolve(cv);
      } }];
    });
  }

  function toJpeg(px, w, h, q) {
    var cv = canvas(w, h); cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px), w, h), 0, 0);
    return new Promise(function (ok) { cv.toBlob(ok, 'image/jpeg', q); }).then(function (b) { return b.arrayBuffer(); }).then(function (a) {
      var u = new Uint8Array(a);                 // stamp 300 dpi into the JFIF header
      if (u[2] === 0xFF && u[3] === 0xE0 && u[6] === 0x4A) { u[13] = 1; u[14] = u[16] = DPI >> 8; u[15] = u[17] = DPI & 255; }
      return u;
    });
  }
  function url(u8) { return URL.createObjectURL(new Blob([u8], { type: 'image/jpeg' })); }

  function finish(o, r) {                          // worker output → receipt
    return Promise.all([toJpeg(o.px, o.w, o.h, .95), o.strip ? toJpeg(o.strip, o.sw, o.sh, .9) : null]).then(function (j) {
      if (r.url) URL.revokeObjectURL(r.url);
      r.geo = o.geo; r.jpg = j[0]; r.url = url(j[0]); r.w = o.w; r.h = o.h;
      if (j[1]) { if (r.strip) URL.revokeObjectURL(r.strip); r.strip = url(j[1]); }
      return r;
    });
  }
  function add(pg, o) {
    var g = o.geo;
    return finish(o, { id: ++seq, page: pg.id, doc: g.doc, rec: g.receipt, docSure: !!g.docSure, recSure: !!g.receiptSure, on: null }).then(function (r) { S.receipts.push(r); return r; });
  }

  function scan(pg) {
    var i = 0;
    function attempt() {
      pg.k = pg.tries[i];
      return pg.src().then(function (cv) {
        pg.w = cv.width; pg.h = cv.height;
        var t = canvas(1200, 1200 * cv.height / cv.width), c = t.getContext('2d'); c.imageSmoothingQuality = 'high'; c.drawImage(cv, 0, 0, t.width, t.height);
        pg.thumb = t.toDataURL('image/jpeg', .8);
        return loadPage(pg.id, cv).then(function () { cv.width = cv.height = 0; return ask({ cmd: 'find' }); });
      }).then(function (f) {
        if (!f.list.some(function (o) { return o.geo.read; }) && ++i < pg.tries.length) return attempt();
        pg.skipped = f.skipped;
        return f.list.reduce(function (p, o) { return p.then(function () { return add(pg, o); }); }, Promise.resolve());
      });
    }
    return attempt();
  }

  function progress(text, share) { $('progress').hidden = text == null; if (text != null) { $('progText').textContent = text; $('progBar').style.width = Math.round(share * 100) + '%'; } }
  function run(job) { if (busy) { toast('กำลังทำงานอยู่ รอสักครู่'); return Promise.resolve(); } busy = true; paintExport(); return job().catch(function (e) { toast('ทำไม่สำเร็จ: ' + e.message); }).then(function () { busy = false; paint(); }); }

  function addFiles(files) {
    files = [].slice.call(files); if (!files.length) return;
    run(function () {
      var bad = [], pages = [];
      progress('กำลังเปิดไฟล์…', 0);
      return files.reduce(function (p, f) {
        return p.then(function () {
          var pdf = /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name), img = /^image\/(jpeg|png)$/.test(f.type);
          if (!pdf && !img) { bad.push(f.name + ': รองรับเฉพาะ PDF, JPG และ PNG'); return; }
          return (pdf ? pdfPages(f) : imagePages(f)).then(function (l) { pages = pages.concat(l); }, function (e) {
            bad.push(f.name + ': ' + (e && e.name === 'PasswordException' ? 'ไฟล์ตั้งรหัสผ่านไว้' : 'เปิดไฟล์ไม่ได้'));
          });
        });
      }, Promise.resolve()).then(function () {
        return pages.reduce(function (p, pg, i) {
          return p.then(function () {
            progress('กำลังอ่านหน้า ' + (i + 1) + ' จาก ' + pages.length + '…', i / pages.length);
            pg.id = ++seq; S.pages.push(pg);
            return scan(pg).then(function () { paint(); }, function (e) { S.pages.splice(S.pages.indexOf(pg), 1); bad.push(pg.name + ': ' + e.message); });
          });
        }, Promise.resolve());
      }).then(function () {
        progress(null);
        $('fileWarn').innerHTML = bad.map(esc).join('<br>');
      });
    });
  }

  // ── What the set looks like: order, duplicates, gaps ─────────────────────
  function parts(r) { var p = ReceiptEngine.checkDoc(r.doc); return p && { head: r.doc.slice(0, -7), run: +p.run }; }
  function analyse() {
    var list = S.receipts.slice().sort(function (a, b) {
      var x = parts(a), y = parts(b);
      if (!x !== !y) return x ? -1 : 1;          // unreadable numbers last, in the order found
      return a.doc < b.doc ? -1 : a.doc > b.doc ? 1 : a.id - b.id;
    });
    var first = {}, info = {}, groups = {}, out = [];
    list.forEach(function (r) {
      var p = parts(r), dup = p ? first[r.doc] : null;
      if (p && !dup) first[r.doc] = r;
      var on = r.on === null ? !dup : r.on;
      info[r.id] = { ok: !!p, dup: dup || null, on: on, check: !p || !r.docSure || !r.recSure || !/^\d{6}$/.test(r.rec) };
      if (on) out.push(r);
      if (on && p) (groups[p.head] = groups[p.head] || {})[p.run] = 1;
    });
    var heads = Object.keys(groups), gaps = [], from = parseInt(S.from, 10), to = parseInt(S.to, 10);
    heads.forEach(function (h) {
      var n = Object.keys(groups[h]).map(Number), a = Math.min.apply(null, n), b = Math.max.apply(null, n);
      if (heads.length === 1) { if (from >= 0) a = from; if (to >= 0) b = to; }
      if (b - a > 2000) { gaps.push({ head: h, wide: true }); return; }
      for (var i = a, s = null; i <= b + 1; i++) {
        var miss = i <= b && !groups[h][i];
        if (miss && s === null) s = i;
        if (!miss && s !== null) { gaps.push({ head: h, a: s, b: i - 1 }); s = null; }
      }
    });
    return { list: list, info: info, out: out, gaps: gaps, heads: heads };
  }

  // ── Painting ─────────────────────────────────────────────────────────────
  function corners(g) {
    var a = g.deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(function (k) { var x = k[0] * g.w / 2, y = k[1] * g.h / 2; return Math.round(g.cx + x * c + y * s) + ',' + Math.round(g.cy - x * s + y * c); }).join(' ');
  }
  function paintPages(A) {
    $('pagesCard').hidden = !S.pages.length;
    $('pages').innerHTML = S.pages.map(function (p) {
      var rs = S.receipts.filter(function (r) { return r.page === p.id; });
      return '<div><div class="pg-hd"><b title="' + esc(p.name) + '">' + esc(p.name) + '</b><span style="white-space:nowrap">' + rs.length + ' ใบ</span>' +
        '<button class="btn btn-ghost btn-sm' + (drawing === p.id ? ' on' : '') + '" data-act="draw" data-page="' + p.id + '" aria-pressed="' + (drawing === p.id) + '">+ ใบที่ตกหล่น</button></div>' +
        '<div class="pg-view' + (drawing === p.id ? ' drawing' : '') + '" data-page="' + p.id + '"><img src="' + p.thumb + '" alt="หน้าสแกน">' +
        '<svg viewBox="0 0 ' + p.w + ' ' + p.h + '">' + rs.map(function (r) {
          var i = A.info[r.id], t = i.ok ? r.doc.slice(-6) : '?', g = r.geo;
          return '<g class="' + (!i.on ? 'off' : i.check ? 'check' : '') + '"><polygon points="' + corners(g) + '"/><rect class="tagbg" x="' + (g.cx - 250) + '" y="' + (g.cy - 85) + '" width="500" height="170" rx="40"/><text x="' + g.cx + '" y="' + g.cy + '">' + esc(t) + '</text></g>';
        }).join('') + '</svg></div>' +
        (drawing === p.id ? '<div class="note">ลากกรอบคลุมใบเสร็จที่ตกหล่นหนึ่งใบ</div>' : '') +
        (p.skipped ? '<div class="callout callout-amber">มีข้อความอีก ' + p.skipped + ' จุดในหน้านี้ที่ไม่ใช่รูปแบบใบเสร็จ ภ.ส.1ง ถ้าเป็นใบเสร็จที่วางชิดหรือซ้อนกัน ให้กด “+ ใบที่ตกหล่น”</div>' : '') +
        (!rs.length ? '<div class="callout callout-amber">ไม่พบใบเสร็จ ภ.ส.1ง ในหน้านี้</div>' : '') + '</div>';
    }).join('');
  }
  function message(r, i) {
    var m = [];
    if (!i.ok) m.push(r.doc ? 'เลขระบุเอกสารไม่ถูกรูปแบบ (สำนักงาน 8 หลัก-วันที่ พ.ศ. 8 หลัก-1-01-เลขท้าย 6 หลัก)' : 'อ่านเลขระบุเอกสารไม่ได้ กรุณากรอก');
    else if (!r.docSure) m.push('ไม่มั่นใจเลขระบุเอกสาร กรุณาเทียบกับภาพ');
    if (!/^\d{6}$/.test(r.rec)) m.push('เลขที่ใบเสร็จต้องมี 6 หลัก'); else if (!r.recSure) m.push('ไม่มั่นใจเลขที่ใบเสร็จ กรุณาเทียบกับภาพ');
    if (!r.geo.edgeSure) m.push('ไม่เห็นลายสีเหลืองพอ ขอบกระดาษจึงเป็นค่าประมาณ ใช้ปุ่มลูกศรเลื่อนกรอบได้');
    if (i.dup) m.push('เลขซ้ำกับใบจาก ' + pageOf(i.dup).name + (i.on ? '' : ' จึงไม่ส่งออก'));
    return m;
  }
  function pageOf(r) { return S.pages.filter(function (p) { return p.id === r.page; })[0]; }
  function paintList(A) {
    $('listCard').hidden = !S.receipts.length;
    var f = document.activeElement, keep = f && f.dataset && f.dataset.f ? { id: f.dataset.id, f: f.dataset.f, a: f.selectionStart } : null;
    $('list').innerHTML = A.list.map(function (r) {
      var i = A.info[r.id], m = message(r, i), d = ' data-id="' + r.id + '"';
      return '<article class="rc' + (!i.on ? ' off' : i.check ? ' check' : '') + '">' +
        '<button class="rc-img" data-act="zoom"' + d + ' aria-label="ขยายภาพ"><img src="' + r.url + '" alt=""></button>' +
        '<div class="rc-mid">' + (r.strip ? '<img class="rc-strip" src="' + r.strip + '" alt="เลขระบุเอกสารบนใบเสร็จ">' : '') +
        '<div class="rc-fields"><div><label for="d' + r.id + '">เลขระบุเอกสาร</label><input type="text" id="d' + r.id + '" data-f="doc"' + d + ' value="' + esc(r.doc) + '" class="' + (r.docSure && i.ok ? '' : 'unsure') + '" autocomplete="off" spellcheck="false"></div>' +
        '<div><label for="n' + r.id + '">เลขที่ใบเสร็จ</label><input type="text" id="n' + r.id + '" data-f="rec"' + d + ' value="' + esc(r.rec) + '" class="' + (r.recSure ? '' : 'unsure') + '" inputmode="numeric" autocomplete="off"></div></div>' +
        (m.length ? '<div class="rc-msg' + (i.dup && !i.check ? ' dim' : '') + '">' + m.map(esc).join('<br>') + '</div>' : '') + '</div>' +
        '<div class="rc-side"><button class="btn btn-ghost btn-sm" data-act="toggle"' + d + '>' + (i.on ? 'ไม่ส่งออกใบนี้' : 'ส่งออกใบนี้ด้วย') + '</button>' +
        '<div class="btn-row"><button class="btn btn-ghost btn-sm" data-act="up"' + d + ' title="เลื่อนกรอบขึ้น 1 มม." aria-label="เลื่อนกรอบขึ้น 1 มิลลิเมตร">↑</button><button class="btn btn-ghost btn-sm" data-act="down"' + d + ' title="เลื่อนกรอบลง 1 มม." aria-label="เลื่อนกรอบลง 1 มิลลิเมตร">↓</button>' +
        '<button class="btn btn-ghost btn-sm" data-act="left"' + d + ' title="เลื่อนกรอบไปซ้าย 1 มม." aria-label="เลื่อนกรอบไปซ้าย 1 มิลลิเมตร">←</button><button class="btn btn-ghost btn-sm" data-act="right"' + d + ' title="เลื่อนกรอบไปขวา 1 มม." aria-label="เลื่อนกรอบไปขวา 1 มิลลิเมตร">→</button>' +
        '<button class="btn btn-ghost btn-sm" data-act="turn"' + d + ' title="หมุน 90°" aria-label="หมุน 90 องศา">⟳</button></div></div></article>';
    }).join('');
    if (keep) { var e = $('list').querySelector('[data-f="' + keep.f + '"][data-id="' + keep.id + '"]'); if (e) { e.focus(); e.setSelectionRange(keep.a, keep.a); } }
  }
  function runs(g) { return g.wide ? 'ช่วงเลขกว้างเกิน 2,000 กรุณาตรวจเลข' : g.a === g.b ? pad6(g.a) : pad6(g.a) + '–' + pad6(g.b); }
  function paintExport(A) {
    A = A || analyse();
    $('nOut').textContent = A.out.length;
    var dup = A.list.filter(function (r) { return A.info[r.id].dup && !A.info[r.id].on; }).length, chk = A.out.filter(function (r) { return A.info[r.id].check; }).length, h = '';
    if (A.list.length) {
      if (chk) h += '<div class="callout callout-amber"><b>' + chk + ' ใบต้องตรวจเลข</b> ดูกรอบสีเหลืองในข้อ 3</div>';
      if (A.gaps.length) h += '<div class="callout callout-amber"><b>เลขท้ายที่ขาด</b> ' + A.gaps.map(function (g) { return (A.heads.length > 1 ? esc(g.head) + ': ' : '') + runs(g); }).join(', ') + '</div>';
      if (dup) h += '<div class="callout callout-amber">ไม่รวมใบซ้ำ ' + dup + ' ใบ เลือกกลับเข้ามาได้ในข้อ 3</div>';
      if (!chk && !A.gaps.length && A.out.length) h += '<div class="callout callout-green">เลขเรียงต่อเนื่อง ไม่มีเลขขาด</div>';
    }
    $('summary').innerHTML = h;
    $('btnPdf').disabled = $('btnZip').disabled = busy || !A.out.length;
    $('btnReset').disabled = busy || !S.pages.length;
  }
  function paint() { var A = analyse(); paintPages(A); paintList(A); paintExport(A); }

  // ── Export ───────────────────────────────────────────────────────────────
  function bytes(s) { var u = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; }
  function buildPdf(list) {                      // one page per receipt, at its real size
    var out = [], pos = 0, at = [];
    function put(x) { x = typeof x === 'string' ? bytes(x) : x; out.push(x); pos += x.length; }
    function obj(n, x) { at[n] = pos; put(n + ' 0 obj\n' + x); }
    put('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    obj(1, '<</Type/Catalog/Pages 2 0 R>>\nendobj\n');
    obj(2, '<</Type/Pages/Count ' + list.length + '/Kids[' + list.map(function (_, i) { return (3 + i * 3) + ' 0 R'; }).join(' ') + ']>>\nendobj\n');
    list.forEach(function (r, i) {
      var n = 3 + i * 3, W = (r.w * 72 / DPI).toFixed(2), H = (r.h * 72 / DPI).toFixed(2), c = 'q ' + W + ' 0 0 ' + H + ' 0 0 cm /I Do Q';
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

  var CRC = (function () { for (var t = [], n = 0; n < 256; n++) { for (var c = n, k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc(u) { for (var c = -1, i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
  function buildZip(files) {                     // JPEGs do not compress further: stored as they are
    var out = [], dir = [], pos = 0, d = new Date(), t = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), dt = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    function rec(f) { return new Uint8Array(f.reduce(function (a, x) { for (var i = 0; i < x[1]; i++) a.push(Math.floor(x[0] / Math.pow(256, i)) & 255); return a; }, [])); }
    files.forEach(function (f) {
      var name = new TextEncoder().encode(f.name), c = crc(f.data), n = f.data.length;
      var common = [[20, 2], [0x0800, 2], [0, 2], [t, 2], [dt, 2], [c, 4], [n, 4], [n, 4], [name.length, 2], [0, 2]];
      var h = rec([[0x04034b50, 4]].concat(common));
      dir.push(rec([[0x02014b50, 4], [20, 2]].concat(common, [[0, 2], [0, 2], [0, 2], [0, 4], [pos, 4]])), name);
      out.push(h, name, f.data); pos += h.length + name.length + n;
    });
    var size = dir.reduce(function (s, x) { return s + x.length; }, 0);
    return new Blob(out.concat(dir, [rec([[0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [size, 4], [pos, 4], [0, 2]])]), { type: 'application/zip' });
  }
  // Names stay unique: running numbers restart each day, so a set that spans days gets the full number.
  function names(A) {
    var used = {}, fmt = A.heads.length > 1 ? 'full' : S.fmt;
    return A.out.map(function (r, i) {
      var ok = A.info[r.id].ok, run = r.doc.slice(-6), rec = r.rec.replace(/\D/g, '');
      var b = !ok ? 'check_' + (i + 1) : fmt === 'full' ? r.doc : fmt === 'run' || !rec ? run : run + '_receipt_' + rec, n = b, k = 2;
      while (used[n]) n = b + '_' + k++;
      used[n] = 1; return n + '.jpg';
    });
  }
  function baseName(A) {
    var r = A.out.filter(function (x) { return A.info[x.id].ok; });
    if (!r.length) return 'receipts';
    if (A.heads.length > 1) return 'receipts_' + r.length;
    var a = r[0].doc.slice(-6), b = r[r.length - 1].doc.slice(-6);
    return 'receipts_' + (a === b ? a : a + '-' + b);
  }
  function download(blob, name) { var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000); }

  // ── Events ───────────────────────────────────────────────────────────────
  var drop = $('drop');
  drop.onclick = function () { $('fileInput').click(); };
  drop.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('fileInput').click(); } };
  $('fileInput').onchange = function () { addFiles(this.files); this.value = ''; };
  ['dragenter', 'dragover'].forEach(function (n) { document.addEventListener(n, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (n) { document.addEventListener(n, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
  document.addEventListener('drop', function (e) { if (e.dataTransfer) addFiles(e.dataTransfer.files); });

  function byId(id) { return S.receipts.filter(function (r) { return r.id === +id; })[0]; }
  function recrop(r, g) {
    run(function () { return needPage(pageOf(r)).then(function () { return ask({ cmd: 'crop', geo: g }); }).then(function (o) { return finish({ geo: g, px: o.list[0].px, w: o.list[0].w, h: o.list[0].h }, r); }); });
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]'); if (!b) return;
    var act = b.dataset.act, r = byId(b.dataset.id);
    if (act === 'draw') { drawing = drawing === +b.dataset.page ? null : +b.dataset.page; paint(); return; }
    if (act === 'zoom') { $('zoomImg').src = r.url; $('zoom').showModal(); return; }
    if (act === 'toggle') { r.on = !analyse().info[r.id].on; paint(); return; }
    var g = Object.assign({}, r.geo), a = g.deg * Math.PI / 180, v = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[act];
    if (v) { g.cx += (v[0] * Math.cos(a) + v[1] * Math.sin(a)) * MM; g.cy += (-v[0] * Math.sin(a) + v[1] * Math.cos(a)) * MM; }
    if (act === 'turn') { g.deg = (g.deg + 270) % 360; var w = g.w; g.w = g.h; g.h = w; }
    g.docAt = null; recrop(r, g);
  });
  $('list').addEventListener('input', function (e) {
    var r = byId(e.target.dataset.id), f = e.target.dataset.f; if (!r) return;
    if (f === 'doc') { r.doc = e.target.value.trim(); r.docSure = true; } else { r.rec = e.target.value.trim(); r.recSure = true; }
    paintExport();                               // the list re-sorts only once the field is left
  });
  $('list').addEventListener('change', function () { setTimeout(paint, 0); });

  // drawing a box round a receipt that was missed
  var band = null;
  function pt(view, e) { var b = view.getBoundingClientRect(), p = S.pages.filter(function (x) { return x.id === +view.dataset.page; })[0]; return { x: (e.clientX - b.left) / b.width * p.w, y: (e.clientY - b.top) / b.height * p.h, p: p }; }
  $('pages').addEventListener('pointerdown', function (e) {
    var v = e.target.closest('.pg-view.drawing'); if (!v) return;
    e.preventDefault(); band = { v: v, a: pt(v, e), el: document.createElementNS('http://www.w3.org/2000/svg', 'rect') };
    band.el.setAttribute('class', 'band'); v.querySelector('svg').appendChild(band.el);
  });
  document.addEventListener('pointermove', function (e) {
    if (!band) return; var q = pt(band.v, e), a = band.a; band.b = q;
    [['x', Math.min(a.x, q.x)], ['y', Math.min(a.y, q.y)], ['width', Math.abs(a.x - q.x)], ['height', Math.abs(a.y - q.y)]].forEach(function (k) { band.el.setAttribute(k[0], k[1]); });
  });
  document.addEventListener('pointerup', function () {
    if (!band) return; var a = band.a, b = band.b; band.el.remove(); band = null;
    if (!b || Math.abs(a.x - b.x) < 30 * MM || Math.abs(a.y - b.y) < 30 * MM) { toast('ลากกรอบให้คลุมทั้งใบ'); return; }
    var blk = { cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, w: Math.abs(a.x - b.x) / MM, h: Math.abs(a.y - b.y) / MM };
    run(function () { return needPage(a.p).then(function () { return ask({ cmd: 'box', blk: blk }); }).then(function (o) { drawing = null; return add(a.p, o.list[0]); }); });
  });

  $('zoomClose').onclick = function () { $('zoom').close(); };
  $('zoom').onclick = function (e) { if (e.target === this) this.close(); };
  $('nameFmt').value = S.fmt;
  $('nameFmt').onchange = function () { S.fmt = this.value; save(); };
  ['rFrom', 'rTo'].forEach(function (id) { $(id).oninput = function () { this.value = this.value.replace(/\D/g, ''); S[id === 'rFrom' ? 'from' : 'to'] = this.value; paintExport(); }; });
  $('btnPdf').onclick = function () { var A = analyse(); download(buildPdf(A.out), baseName(A) + '.pdf'); };
  $('btnZip').onclick = function () { var A = analyse(), n = names(A); download(buildZip(A.out.map(function (r, i) { return { name: n[i], data: r.jpg }; })), baseName(A) + '.zip'); };
  $('btnReset').onclick = function () {
    if (!confirm('ล้างไฟล์และใบเสร็จทั้งหมดในหน้านี้?')) return;
    S.receipts.forEach(function (r) { URL.revokeObjectURL(r.url); if (r.strip) URL.revokeObjectURL(r.strip); });
    S.pages = []; S.receipts = []; S.from = S.to = ''; $('rFrom').value = $('rTo').value = ''; $('fileWarn').textContent = ''; drawing = null; loaded = null; ask({ cmd: 'drop' }); paint();
  };
  window.addEventListener('beforeunload', function (e) { if (S.receipts.length) e.preventDefault(); });
  paint();
})();
