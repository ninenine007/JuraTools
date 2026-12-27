(function () {
  'use strict';
  var E = window.PdfCompressor, $ = function (id) { return document.getElementById(id); };
  var KEY = 'pdfCompressor_v1', DEFAULTS = { bw: 400, tone: 0, keep: 'all' }, PHOTO = 300;
  var MODES = [['auto', 'อัตโนมัติ'], ['bw', 'ขาวดำ'], ['photo', 'สีหรือเทา'], ['keep', 'คงเดิม']];
  var WHY = {
    text: 'ตัวหนังสือ', colour: 'พบสี', tone: 'พบรูปหรือพื้นเทา', faint: 'พบรอยจาง เช่น ดินสอ',
    mono: 'เป็นขาวดำอยู่แล้ว', layered: 'มีภาพซ้อนกัน', format: 'ชนิดภาพที่ยังไม่รองรับ', notscan: 'ไม่ใช่หน้าสแกน', unread: 'อ่านหน้านี้ไม่ได้', failed: 'แปลงหน้านี้ไม่สำเร็จ'
  };
  var KEEP = { all: 1, pictures: 1, none: 1 }, GROUPS = [['text', 'ตัวหนังสือ'], ['colour', 'พบสี'], ['faint', 'พบรอยจาง'], ['tone', 'พบรูป'], ['changed', 'แก้เองแล้ว']];
  var S = Object.assign({}, DEFAULTS), files = [], serial = 0;

  try { var old = JSON.parse(localStorage.getItem(KEY) || 'null'); if (old && [300, 400, 600].indexOf(old.bw) >= 0) S.bw = old.bw; if (old && Math.abs(old.tone) <= 3) S.tone = Math.round(old.tone); if (old && KEEP[old.keep]) S.keep = old.keep; } catch (e) {}
  function remember() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} }

  function el(tag, props, kids) { var n = Object.assign(document.createElement(tag), props || {}); (kids || []).forEach(function (k) { n.append(k); }); return n; }
  function size(n) { return n < 1e6 ? Math.max(1, Math.round(n / 1e3)) + ' KB' : (n / 1e6).toFixed(n < 1e7 ? 2 : 1) + ' MB'; }
  function say(text) { $('notice').textContent = text; $('notice').hidden = !text; }

  // ── Workers: a few pages at a time ──────────────────────
  var pool = [], queue = [];
  function startPool() {
    if (pool.length) return;
    if (typeof OffscreenCanvas === 'undefined' || typeof Worker === 'undefined') throw new Error('old');
    var url = URL.createObjectURL(new Blob([$('engine').textContent, '\n', $('workerSrc').textContent], { type: 'text/javascript' }));
    for (var i = Math.min(3, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)); i > 0; i--) (function () {
      var w = { port: new Worker(url), job: null };
      function end(r) { var j = w.job; w.job = null; if (j) finish(j, r); next(); }
      w.port.onmessage = function (e) { end(e.data); };
      w.port.onerror = function (e) { e.preventDefault(); end({ type: 'keep', kind: 'failed' }); };
      pool.push(w);
    })();
  }
  function next() {
    pool.forEach(function (w) {
      while (!w.job && queue.length) {
        var j = queue.shift(), p = j.page;
        if (j.file.gone || p.want !== j.key) continue;
        var src; try { src = j.file.pdf.pixels(p.ref); } catch (e) { src = { why: 'failed' }; }
        if (src.why) { p.fixed = src.why; p.mode = 'auto'; sel.delete(p); paintBar(); finish(j, { type: 'keep', kind: src.why }); continue; }
        if (src.jpeg) src.jpeg = new Blob(src.jpeg, { type: 'image/jpeg' });
        w.job = j;
        w.port.postMessage({ id: 0, src: src, dpi: p.dpi, size: p.size, mode: p.mode, opt: { bw: S.bw, keep: S.keep, photo: PHOTO, dark: 150 + S.tone * 15 } });
      }
    });
  }
  function finish(j, r) {
    var p = j.page; if (j.file.gone || p.want !== j.key) return;
    if (p.thumb) URL.revokeObjectURL(p.thumb);
    p.thumb = r.thumb ? URL.createObjectURL(r.thumb) : ''; p.got = r; p.have = j.key; if (r.kind && WHY[r.kind] && r.kind !== 'failed') p.kind = r.kind;
    paintPage(j.file, p); settle(j.file);
  }

  // ── A file, from opening to its finished copy ───────────
  function keyOf(p) { return p.mode === 'keep' ? 'keep' : p.mode === 'photo' ? 'photo' : p.mode === 'bw' ? ['bw', S.bw, S.tone].join() : ['auto', S.bw, S.tone, S.keep].join(); }
  function ask(f) {
    if (!f.pdf) return;
    f.pages.forEach(function (p) {
      if (p.same || p.fixed) return;
      p.want = keyOf(p);
      if (p.want !== p.have) queue.push({ file: f, page: p, key: p.want });
    });
    settle(f); next();
  }
  function ready(f) { return f.pages.every(function (p) { return p.same || p.fixed || p.have === p.want; }); }
  async function settle(f) {
    var turn = ++f.turn; f.out = null; paintFile(f); paintSave();
    if (!f.pdf || !ready(f)) return;
    while (f.writing) await f.writing;
    if (turn !== f.turn || f.gone) return;
    var swaps = f.pages.filter(function (p) { return !p.same && !p.fixed && p.got.bytes; }).map(function (p) { return Object.assign({ ref: p.ref }, p.got); });
    var bytes = null, failed = '';
    if (swaps.length) {
      f.writing = f.pdf.write(swaps).then(function (b) { bytes = b; }, function (e) { failed = String(e && e.message || e); });
      await f.writing; f.writing = null;
    }
    if (turn !== f.turn || f.gone) return;
    if (failed) f.error = 'สร้างไฟล์ใหม่ไม่สำเร็จ (' + failed + ')';
    else f.out = bytes && bytes.length < f.size ? { bytes: bytes, size: bytes.length } : { same: true, size: f.size, none: !swaps.length };
    paintFile(f); paintSave();
  }
  async function open(f) {
    try {
      f.bytes = new Uint8Array(await f.source.arrayBuffer());
      var doc = await PDFLib.PDFDocument.load(f.bytes, { updateMetadata: false });
      var pdf = E.openPdf(PDFLib, doc), first = {};
      f.signed = isSigned(doc); f.pages = [];
      for (var i = 0; i < pdf.pages; i++) {
        var s = pdf.survey(i), p = Object.assign({ no: i + 1, mode: 'auto' }, s), id = s.ref && s.ref.toString();
        if (s.why) p.fixed = s.why; else if (first[id]) p.same = first[id]; else first[id] = i + 1;
        f.pages.push(p);
        if (i % 25 === 24) { f.note = 'กำลังอ่านหน้า ' + (i + 1) + ' จาก ' + pdf.pages; paintFile(f); await new Promise(function (r) { setTimeout(r); }); if (f.gone) return; }
      }
      f.note = ''; f.pdf = pdf;
    } catch (e) {
      f.error = /encrypt/i.test(String(e && e.message)) ? 'ไฟล์นี้ล็อกหรือตั้งรหัสผ่านไว้ ปลดล็อกแล้วเปิดใหม่' : 'เปิดไฟล์นี้ไม่ได้ ไฟล์อาจเสียหรือไม่ใช่ PDF';
    }
    if (f.gone) return;
    buildPages(f); paintFile(f); ask(f);
  }
  function isSigned(doc) {
    try { var a = doc.catalog.lookup(PDFLib.PDFName.of('AcroForm')), n = a && a.lookup(PDFLib.PDFName.of('SigFlags')); return !!n && (n.asNumber() & 1) === 1; } catch (e) { return false; }
  }
  async function addFiles(list) {
    say('');
    var pdfs = Array.from(list).filter(function (x) { return /\.pdf$/i.test(x.name) || x.type === 'application/pdf'; });
    if (pdfs.length < list.length) say('ข้าม ' + (list.length - pdfs.length) + ' ไฟล์ที่ไม่ใช่ PDF');
    if (!pdfs.length) return;
    try { startPool(); } catch (e) { say('เบราว์เซอร์นี้เก่าเกินไป ใช้ Safari 16.4, Chrome หรือ Edge รุ่นปัจจุบัน แล้วเปิดหน้านี้ใหม่'); return; }
    var added = pdfs.map(function (x) {
      var f = { id: ++serial, source: x, name: x.name, size: x.size, pages: [], turn: 0, note: 'กำลังเปิดไฟล์' };
      files.push(f); buildFile(f); return f;
    });
    document.body.classList.add('busy'); paintSave();
    for (var i = 0; i < added.length; i++) if (!added[i].gone) await open(added[i]);
  }
  function drop(f) {
    f.gone = true; f.pages.forEach(function (p) { sel.delete(p); if (p.thumb) URL.revokeObjectURL(p.thumb); });
    f.node.remove(); files = files.filter(function (x) { return x !== f; });
    document.body.classList.toggle('busy', files.length > 0); undo = null; paintSave(); paintBar();
  }

  // ── Showing it ──────────────────────────────────────────
  function buildFile(f) {
    var u = f.ui = {
      size: el('p', { className: 'sizes' }), before: el('i', { className: 'stack' }), after: el('i', { className: 'stack new' }),
      sum: el('p', { className: 'note' }), warn: el('p', { className: 'warn', hidden: true }), save: el('button', { className: 'btn', type: 'button', textContent: 'บันทึก', disabled: true }),
      grid: el('ol', { className: 'pages' }), groups: el('div', { className: 'chips' }), range: el('input', { type: 'text', placeholder: 'เช่น 1-20, 35', ariaLabel: 'เลขหน้าที่จะเลือกใน ' + f.name, autocomplete: 'off' }), rangeBad: el('p', { className: 'note bad', hidden: true }), more: el('details', { hidden: true })
    };
    var out = el('button', { className: 'icon', type: 'button', textContent: '×', ariaLabel: 'เอา ' + f.name + ' ออก', title: 'เอาออก' });
    out.onclick = function () { drop(f); }; u.save.onclick = function () { save(f); };
    var form = el('form', { className: 'range' }, [el('label', {}, ['เลขหน้า ', u.range]), el('button', { className: 'chip', type: 'submit', textContent: 'เลือก' })]);
    form.onsubmit = function (e) { e.preventDefault(); pickRange(f); };
    u.more.append(el('summary', { textContent: 'ดูและแก้การจัดหน้า' }), el('div', { className: 'picker' }, [u.groups, form]), u.rangeBad, u.grid);
    u.more.ontoggle = function () { if (!u.more.open) { f.pages.forEach(function (p) { sel.delete(p); }); paintBar(); } };
    f.node = el('li', { className: 'file' }, [
      el('div', { className: 'fhead' }, [el('h2', { textContent: f.name }), u.save, out]), u.size,
      el('div', { className: 'stacks', ariaHidden: 'true' }, [u.before, u.after]), u.sum, u.warn, u.more]);
    $('files').append(f.node); paintFile(f);
  }
  function buildPages(f) {
    f.ui.grid.textContent = ''; f.ui.more.hidden = !f.pages.some(function (p) { return !p.why; });
    f.pages.forEach(function (p) {
      var can = !p.same && !p.fixed, u = p.ui = { pic: can ? el('button', { className: 'pic', type: 'button', ariaLabel: 'เลือกหน้า ' + p.no, ariaPressed: 'false' }) : el('div', { className: 'pic' }), why: el('small'), pick: null, back: null };
      var kids = [u.pic, el('b', { textContent: p.no }), u.why];
      if (can) {
        u.pic.onclick = function (e) { click(p, e.shiftKey); };
        u.pick = el('select', { ariaLabel: 'วิธีย่อหน้า ' + p.no }, MODES.map(function (m) { return el('option', { value: m[0], textContent: m[1] }); }));
        u.back = el('button', { className: 'back', type: 'button', textContent: '↻', ariaLabel: 'กลับเป็นอัตโนมัติ หน้า ' + p.no, title: 'กลับเป็นอัตโนมัติ' });
        u.pick.onchange = function () { undo = null; paintBar(); p.mode = u.pick.value; paintPage(f, p); ask(f); };
        u.back.onclick = function () { if (p.mode === 'auto') return; undo = null; paintBar(); p.mode = 'auto'; paintPage(f, p); ask(f); u.pick.focus(); };
        kids.push(el('div', { className: 'pick' }, [u.pick, u.back]));
      }
      u.node = el('li', {}, kids); f.ui.grid.append(u.node); paintPage(f, p);
    });
  }
  function result(p) { return p.fixed ? 'keep' : p.got ? p.got.type : ''; }
  function paintPage(f, p) {
    var u = p.ui; if (!u) return;
    var waiting = !p.same && !p.fixed && p.have !== keyOf(p), r = result(p);
    u.node.classList.toggle('changed', p.mode !== 'auto'); u.node.classList.toggle('wait', waiting);
    if (u.back) { u.pick.value = p.mode; u.pick.parentNode.hidden = !!p.fixed; u.pic.disabled = !!p.fixed; }
    u.why.textContent = p.same ? 'ภาพเดียวกับหน้า ' + p.same : p.fixed ? 'คงเดิม: ' + WHY[p.fixed] : waiting ? 'กำลังย่อ' :
      (r === 'g4' ? 'ขาวดำ' : r === 'jpeg' ? 'สีหรือเทา' : 'คงเดิม') + (p.got.small ? ': เดิมเล็กอยู่แล้ว' : p.got.kind ? ': ' + WHY[p.got.kind] : '');
    if (p.thumb && u.shown !== p.thumb) {
      u.shown = p.thumb; u.pic.textContent = '';
      u.pic.append(el('img', { src: p.thumb, alt: '', style: 'rotate:' + p.turn + 'deg' })); u.pic.classList.toggle('side', p.turn % 180 !== 0);
    }
  }
  function paintFile(f) {
    var u = f.ui, n = f.pages.length, mine = f.pages.filter(function (p) { return !p.same && !p.fixed; }), done = mine.filter(function (p) { return p.have === p.want && p.have; }).length;
    var saved = f.out && !f.out.same, big = Math.max.apply(0, files.map(function (x) { return x.size; }).concat(f.size));
    u.size.textContent = '';
    u.size.append(el('span', { textContent: size(f.size) }));
    if (saved) u.size.append(el('span', { className: 'to', textContent: ' เหลือ ' }), el('strong', { textContent: size(f.out.size) }), el('span', { className: 'cut', textContent: 'เล็กลง ' + Math.round((1 - f.out.size / f.size) * 100) + '%' }));
    u.before.style.width = Math.max(1, f.size / big * 100) + '%';
    u.after.style.width = saved ? Math.max(.6, f.out.size / big * 100) + '%' : 0;
    f.node.classList.toggle('working', !f.error && !f.out);
    u.save.disabled = !saved;

    var c = { g4: 0, jpeg: 0, keep: 0 }, ocr = f.pages.filter(function (p) { return p.text; }).length;
    f.pages.forEach(function (p) { var r = result(p.same ? f.pages[p.same - 1] : p); if (r) c[r]++; });
    var bits = [c.g4 && 'ขาวดำ ' + c.g4 + ' หน้า', c.jpeg && 'สีหรือเทา ' + c.jpeg + ' หน้า', c.keep && 'คงเดิม ' + c.keep + ' หน้า'].filter(Boolean).join(' · ');
    u.sum.textContent = f.error ? '' : f.note || (!f.out ? 'ย่อแล้ว ' + done + ' จาก ' + mine.length + ' หน้า' :
      f.out.none ? 'ไม่มีหน้าที่ต้องย่อ ไฟล์จึงคงเดิม' : f.out.same ? 'ย่อแล้วไม่เล็กกว่าเดิม จึงใช้ไฟล์เดิม' :
      bits + (ocr ? ' · ข้อความ OCR อยู่ครบ' + (ocr < n ? ' (มีใน ' + ocr + ' จาก ' + n + ' หน้า)' : '') : ' · ไฟล์นี้ไม่มีข้อความ OCR'));
    if (f.out && !f.opened && mine.some(function (p) { return p.got && (p.got.kind !== 'text'); })) { f.opened = true; u.more.open = true; }

    paintGroups(f);
    var bad = f.pages.filter(function (p) { return p.got && p.got.kind === 'failed'; }).map(function (p) { return p.no; });
    var w = f.error || [f.signed && 'ไฟล์นี้มีลายมือชื่อดิจิทัล ซึ่งจะใช้ตรวจสอบไม่ได้ในไฟล์ที่ย่อแล้ว ให้เก็บต้นฉบับไว้', bad.length && 'แปลงไม่สำเร็จ จึงคงภาพเดิมไว้ในหน้า ' + bad.join(', ')].filter(Boolean).join('\n');
    u.warn.textContent = w; u.warn.hidden = !w;
  }
  // ── Many pages at once, across files ────────────────────
  var sel = new Set(), anchor = null, undo = null;
  function open_() { return files.filter(function (f) { return f.ui.more.open; }).reduce(function (l, f) { return l.concat(able(f)); }, []); }
  function able(f) { return f.pages.filter(function (p) { return p.ui && !p.same && !p.fixed; }); }
  function click(p, range) {
    var l = open_(), a = l.indexOf(anchor), b = l.indexOf(p);
    if (range && a >= 0) l.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(function (x) { sel.add(x); });
    else { if (sel.has(p)) sel.delete(p); else sel.add(p); anchor = p; }
    undo = null; paintBar();
  }
  function inGroup(f, id) { return able(f).filter(function (p) { return id === 'all' || (id === 'changed' ? p.mode !== 'auto' : p.kind === id); }); }
  function toggleGroup(f, id) {
    var l = inGroup(f, id), on = l.every(function (p) { return sel.has(p); });
    l.forEach(function (p) { if (on) sel.delete(p); else sel.add(p); });
    undo = null; anchor = null; paintBar();
  }
  function pickRange(f) {
    var u = f.ui, r = E.parsePages(u.range.value, f.pages.length), no = [];
    if (!u.range.value.trim()) return;
    r.pages.forEach(function (n) { var p = f.pages[n - 1]; if (!p.same && !p.fixed) sel.add(p); else no.push(n); });
    var say = [r.bad.length && 'ไม่มีหน้า ' + r.bad.join(', ') + ' (ไฟล์นี้มี ' + f.pages.length + ' หน้า)', no.length && 'หน้า ' + no.join(', ') + ' เปลี่ยนไม่ได้ จึงไม่ได้เลือก'].filter(Boolean).join('\n');
    u.rangeBad.textContent = say; u.rangeBad.hidden = !say; if (!r.bad.length) u.range.value = '';
    undo = null; anchor = null; paintBar();
  }
  function setMany(changes) {                                       // [[page, mode], …]
    var seen = files.filter(function (f) { return f.pages.some(function (p) { return changes.some(function (c) { return c[0] === p; }); }); });
    changes.forEach(function (c) { c[0].mode = c[1]; });
    seen.forEach(function (f) { f.pages.forEach(function (p) { paintPage(f, p); }); ask(f); });
  }
  function apply(mode) {
    var l = Array.from(sel).filter(function (p) { return p.mode !== mode; });
    undo = { back: l.map(function (p) { return [p, p.mode]; }), text: l.length ? 'เปลี่ยน ' + l.length + ' หน้าเป็น' + MODES.find(function (m) { return m[0] === mode; })[1] + 'แล้ว' : 'หน้าที่เลือกเป็นแบบนี้อยู่แล้ว' };
    sel.clear(); anchor = null; setMany(l.map(function (p) { return [p, mode]; })); paintBar();
    (l.length ? $('undo') : $('barClose')).focus({ preventScroll: true });
  }
  function paintGroups(f) {
    var u = f.ui, l = able(f), list = [['all', 'ทุกหน้า']].concat(GROUPS).map(function (g) { var m = inGroup(f, g[0]); return { id: g[0], text: g[1], n: m.length, on: m.length > 0 && m.every(function (p) { return sel.has(p); }) }; }).filter(function (g) { return g.n; });
    var held = document.activeElement && u.groups.contains(document.activeElement) && document.activeElement.dataset.id;
    u.groups.textContent = '';
    if (l.length) list.forEach(function (g) {
      var b = el('button', { className: 'chip', type: 'button', ariaPressed: String(g.on) }, [g.text + ' ', el('b', { textContent: g.n })]);
      b.dataset.id = g.id; b.onclick = function () { toggleGroup(f, g.id); }; u.groups.append(b); if (held === g.id) b.focus();
    });
    u.more.querySelector('.picker').hidden = !l.length;
  }
  function paintBar() {
    var of = files.filter(function (f) { return f.pages.some(function (p) { return sel.has(p); }); });
    files.forEach(function (f) {
      f.pages.forEach(function (p) { if (p.ui && p.ui.pic.tagName === 'BUTTON') { var on = sel.has(p); p.ui.node.classList.toggle('sel', on); p.ui.pic.ariaPressed = String(on); } });
      paintGroups(f);
    });
    $('bar').hidden = !sel.size && !undo; $('barPick').hidden = !sel.size; $('undo').hidden = !!sel.size || !undo || !undo.back.length;
    $('barText').textContent = sel.size ? 'เลือก ' + sel.size + ' หน้า' + (of.length > 1 ? ' จาก ' + of.length + ' ไฟล์' : '') : undo ? undo.text : '';
    document.body.classList.toggle('picking', !$('bar').hidden);
  }
  $('barPick').onclick = function (e) { var b = e.target.closest('[data-mode]'); if (b) apply(b.dataset.mode); };
  $('undo').onclick = function () { var u = undo; undo = null; setMany(u.back); paintBar(); };
  function closeBar() { sel.clear(); undo = null; anchor = null; paintBar(); }
  $('barClose').onclick = closeBar;
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('bar').hidden) closeBar(); });

  function paintSave() {
    var good = files.filter(function (f) { return !f.error; }), done = good.filter(function (f) { return f.out; }), smaller = done.filter(function (f) { return !f.out.same; });
    var a = good.reduce(function (s, f) { return s + f.size; }, 0), b = done.reduce(function (s, f) { return s + f.out.size; }, 0), all = good.length && done.length === good.length;
    $('save').disabled = !all || !smaller.length;
    $('save').textContent = good.length > 1 ? 'บันทึกทั้งหมดเป็น ZIP' : 'บันทึก PDF';
    $('total').textContent = !good.length ? '' : !all ? 'กำลังย่อ เสร็จแล้ว ' + done.length + ' จาก ' + good.length + ' ไฟล์' : smaller.length ? 'รวม ' + size(a) + ' เหลือ ' + size(b) : 'ไม่มีไฟล์ที่เล็กลง';
    $('zipNote').hidden = !(all && good.length > 1 && smaller.length && smaller.length < done.length);
  }

  // ── Saving ──────────────────────────────────────────────
  function download(blob, name) {
    var url = URL.createObjectURL(blob), a = el('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }
  function named(f) { return f.out.same ? f.name : f.name.replace(/\.pdf$/i, '') + '-compressed.pdf'; }
  function save(f) { download(new Blob([f.out.bytes], { type: 'application/pdf' }), named(f)); f.saved = f.turn; }
  function saveAll() {
    var good = files.filter(function (f) { return !f.error; }), used = {};
    if (good.length === 1) return save(good[0]);
    var list = good.map(function (f) {
      var n = named(f), base = n.replace(/\.pdf$/i, ''), k = 2;
      while (used[n.toLowerCase()]) n = base + ' (' + k++ + ').pdf';
      used[n.toLowerCase()] = 1; f.saved = f.turn;
      return { name: n, data: f.out.same ? f.bytes : f.out.bytes };
    });
    download(new Blob(E.zip(list), { type: 'application/zip' }), 'compressed-pdfs.zip');
  }

  // ── Settings ────────────────────────────────────────────
  var DPI = { 300: 'เล็กที่สุด ขอบตัวอักษรเริ่มหยักเมื่อซูม', 400: 'อ่านและซูมได้คม เปิดเร็ว', 600: 'คมที่สุด แต่ไฟล์ใหญ่ขึ้นและเปิดช้ากว่า' };
  function paintSettings() {
    document.querySelectorAll('[name=dpi]').forEach(function (r) { r.checked = +r.value === S.bw; });
    document.querySelectorAll('[name=keep]').forEach(function (r) { r.checked = r.value === S.keep; });
    $('dpiNote').textContent = DPI[S.bw]; $('tone').value = S.tone;
    $('toneNow').textContent = S.tone ? (S.tone > 0 ? 'เข้มขึ้น ' : 'อ่อนลง ') + Math.abs(S.tone) : 'ปกติ';
    $('defaults').disabled = S.bw === DEFAULTS.bw && S.tone === DEFAULTS.tone && S.keep === DEFAULTS.keep;
  }
  var timer;
  function changed() {
    paintSettings(); remember(); clearTimeout(timer);
    // The old results go at once, so a file made with the old settings cannot be saved by mistake.
    files.forEach(function (f) { f.turn++; if (f.pdf && !f.error) f.out = null; paintFile(f); }); paintSave();
    timer = setTimeout(function () { queue = []; files.forEach(function (f) { ask(f); f.pages.forEach(function (p) { paintPage(f, p); }); }); }, 250);
  }
  $('dpis').onchange = function (e) { S.bw = +e.target.value; changed(); };
  $('keeps').onchange = function (e) { S.keep = e.target.value; changed(); };
  $('tone').oninput = function () { S.tone = +$('tone').value; changed(); };
  $('defaults').onclick = function () { Object.assign(S, DEFAULTS); changed(); };

  document.querySelectorAll('[data-act=pick]').forEach(function (b) { b.onclick = function () { $('file').click(); }; });
  $('file').onchange = function () { var l = Array.from($('file').files); $('file').value = ''; addFiles(l); };
  $('save').onclick = saveAll;
  $('clear').onclick = function () { files.slice().forEach(drop); say(''); };
  function hasFiles(e) { return e.dataTransfer && Array.from(e.dataTransfer.types).indexOf('Files') >= 0; }
  document.addEventListener('dragover', function (e) { if (hasFiles(e)) { e.preventDefault(); document.body.classList.add('over'); } });
  document.addEventListener('dragleave', function (e) { if (!e.relatedTarget) document.body.classList.remove('over'); });
  document.addEventListener('drop', function (e) { if (hasFiles(e)) { e.preventDefault(); document.body.classList.remove('over'); addFiles(e.dataTransfer.files); } });
  window.addEventListener('beforeunload', function (e) { if (files.some(function (f) { return !f.error && !(f.out && f.out.same) && f.saved !== f.turn; })) e.preventDefault(); });
  paintSettings(); paintSave();
})();
