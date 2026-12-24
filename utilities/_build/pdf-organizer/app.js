(function () {
  'use strict';
  var E = PdfOrganizer;
  var $ = function (id) { return document.getElementById(id); };
  var COLORS = [['สีเหลือง', [1, 0.88, 0.4]], ['สีเขียว', [0.65, 0.93, 0.6]], ['สีฟ้า', [0.62, 0.85, 1]], ['สีชมพู', [1, 0.7, 0.82]]];

  // S is replaced, never mutated, so undo is a stack of old S values.
  //   sets: [{id, name, pages: [{id, file, idx, rot} | {id, file: null, w, h, rot}]}]
  var S = { files: [], sets: [], hl: [] };
  var FILES = {};               // id → {name, file, pdf, numPages, locked, warn, text: [], ink: []}
  var undo = [], redo = [], sel = new Set(), anchor = null, clip = null, shut = new Set();
  var thumbs = {}, nextId = 1, dirty = false, busy = false, worker;
  var hits = [], unchecked = new Set(), shown = 100;
  function newId() { return 'x' + nextId++; }
  function P() { return S.flat || (S.flat = E.flat(S.sets)); }
  function chosen() { return P().filter(function (p) { return sel.has(p.id); }); }

  function el(tag, props, kids) {
    var n = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === 'class') n.className = props[k];
      else if (k.indexOf('-') > 0 || k === 'role') n.setAttribute(k, props[k]);
      else n[k] = props[k];
    });
    [].concat(kids || []).forEach(function (c) { n.append(c); });
    return n;
  }
  function icon(name, cls) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    s.setAttribute('class', 'i ' + (cls || '')); u.setAttribute('href', '#i-' + name); s.append(u);
    return s;
  }
  function num(n) { return n.toLocaleString('en'); }
  function css(c) { return 'rgb(' + c.map(function (v) { return Math.round(v * 255); }).join(',') + ')'; }
  function box(id, text) { $(id).hidden = !text; $(id).textContent = text || ''; }

  // One notice at a time. Good news fades; problems stay until closed.
  var toastTimer;
  function say(text, opts) {
    opts = opts || {};
    clearTimeout(toastTimer);
    var t = $('toast');
    t.hidden = !text; t.className = opts.bad ? 'bad' : '';
    t.firstElementChild.textContent = text || '';
    t.querySelector('[data-act=toastDo]').hidden = !opts.undo;
    if (text && !opts.bad && !opts.stay) toastTimer = setTimeout(function () { t.hidden = true; }, 9000);
  }

  function commit(next) {
    undo.push(S); redo = [];
    if (!busy) say('');
    S = { files: next.files || S.files, sets: next.sets || S.sets, hl: next.hl || S.hl };
    dirty = true; paint();
  }
  function step(from, to) {
    if (!from.length) return;
    if (!busy) say('');
    to.push(S); S = from.pop(); dirty = true; paint();
  }

  // ── Opening files ───────────────────────────────────────
  function ask(text, value, type) {
    return new Promise(function (resolve) {
      var d = $('ask'), i = $('askInput');
      $('askText').textContent = text; i.type = type || 'text'; i.value = value || '';
      d.returnValue = '';
      $('askNo').onclick = function () { d.close(''); };
      d.addEventListener('close', function () { resolve(d.returnValue === 'ok' ? i.value : null); }, { once: true });
      d.showModal(); i.select();
    });
  }

  async function openPdf(file) {
    var data = new Uint8Array(await file.arrayBuffer()), skipped = false;
    var task = pdfjsLib.getDocument({ data: data, worker: worker, isEvalSupported: false });
    task.onPassword = async function (retry, reason) {
      var again = reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD;
      var pw = await ask((again ? 'รหัสผ่านไม่ถูกต้อง ' : '') + '“' + file.name + '” ต้องใช้รหัสผ่าน', '', 'password');
      if (pw === null) { skipped = true; task.destroy(); } else retry(pw);
    };
    var pdf;
    try { pdf = await task.promise; }
    catch (e) { throw new Error(skipped ? 'ข้ามไป เพราะไม่ได้ใส่รหัสผ่าน' : 'ไฟล์เสียหรือไม่ใช่ PDF (' + e.message + ')'); }
    var meta = await pdf.getMetadata().catch(function () { return { info: {} }; });
    var f = { name: file.name, file: file, pdf: pdf, numPages: pdf.numPages, text: [], ink: [], warn: [], locked: !!meta.info.EncryptFilterName };
    if (f.locked) f.warn.push('เข้ารหัสไว้: ค้นหาได้ แต่จัดหน้า ไฮไลต์ หรือบันทึกไม่ได้');
    if (meta.info.IsSignaturesPresent) f.warn.push('มีลายมือชื่อดิจิทัล: ไฟล์ที่บันทึกใหม่จะไม่มีลายมือชื่อที่ใช้ได้');
    if (await pdf.getOutline().catch(function () { return null; })) f.warn.push('มีบุ๊กมาร์กเดิม: อยู่ครบเมื่อบันทึกทั้งไฟล์ตามลำดับเดิมเป็นชุดเดียวเท่านั้น');
    if (meta.info.IsAcroFormPresent) f.warn.push('มีช่องกรอกฟอร์ม: เมื่อรวมหรือแยกแล้วอาจกรอกต่อไม่ได้ ตรวจค่าที่กรอกไว้ในไฟล์ใหม่ด้วย');
    var layers = await pdf.getOptionalContentConfig().catch(function () { return null; });
    if (layers && Object.values(layers.getGroups() || {}).some(function (g) { return !g.visible; })) {
      f.warn.push('มีเลเยอร์ที่ซ่อนอยู่: อาจปรากฏขึ้นเมื่อรวมหรือแยก ตรวจไฟล์ใหม่ด้วย');
    }
    return f;
  }

  async function addFiles(list) {
    if (busy || !list.length) return;
    busy = true;
    list.sort(function (a, b) { return E.compareNames(a.name, b.name); });
    var problems = [], files = [], sets = [], used = new Set(S.sets.map(function (s) { return s.name; }));
    for (var k = 0; k < list.length; k++) {
      var file = list[k];
      say('กำลังเปิด ' + (k + 1) + '/' + list.length + ': ' + file.name, { stay: true });
      try {
        var f = await openPdf(file), id = newId(), pages = [];
        FILES[id] = f; files.push(id);
        if (f.locked) continue;
        for (var i = 0; i < f.numPages; i++) pages.push({ id: newId(), file: id, idx: i, rot: 0 });
        var name = E.uniqueName(E.safeName(f.name), used);
        used.add(name); sets.push({ id: newId(), name: name, pages: pages });
      } catch (e) { problems.push('เปิด “' + file.name + '” ไม่ได้: ' + e.message); }
    }
    busy = false;
    if (files.length) {
      if (!$('outName').value) $('outName').value = E.safeName(FILES[files[0]].name) + ' (จัดหน้าแล้ว)';
      commit({ files: S.files.concat(files), sets: S.sets.concat(sets) });
      readText();
    }
    say(problems.join('\n'), { bad: true });
  }

  // ── Reading text (search) and paper size ────────────────
  var reading = false;
  async function readText() {
    if (reading) return;
    reading = true;
    for (var id of Object.keys(FILES)) {
      var f = FILES[id];
      for (var i = f ? f.text.length : 0; f && i < f.numPages; i++) {
        var entry = { text: '', starts: [], quality: 'error', w: 595, h: 842 };
        try {
          var page = await f.pdf.getPage(i + 1), v = page.getViewport({ scale: 1 });
          entry.w = v.width; entry.h = v.height;
          (await page.getTextContent()).items.forEach(function (it) { entry.starts.push(entry.text.length); entry.text += it.str + (it.hasEOL ? '\n' : ''); });
          entry.quality = E.textQuality(entry.text);
        } catch (e) { entry.text = ''; entry.starts = []; }
        if (FILES[id] !== f) break;
        f.text.push(entry);
        if (i % 10 === 0) indexStatus();
      }
    }
    reading = false;
    if (Object.keys(FILES).some(function (k) { return FILES[k].text.length < FILES[k].numPages; })) return readText();
    search();
  }
  function allRead() { return S.files.every(function (id) { return FILES[id].text.length === FILES[id].numPages; }); }

  function indexStatus() {
    var done = 0, total = 0, lines = [];
    var words = { none: 'ไม่มีหรือแทบไม่มีข้อความ (อาจเป็นภาพสแกน)', garbled: 'ข้อความเพี้ยนเพราะฟอนต์', error: 'อ่านข้อความไม่ได้', partial: 'สระหรือวรรณยุกต์บางตัวอ่านไม่ได้ อาจพบคำใกล้เคียงปนมา' };
    S.files.forEach(function (id) {
      var f = FILES[id], by = { none: [], garbled: [], error: [], partial: [] };
      done += f.text.length; total += f.numPages;
      f.text.forEach(function (t, i) { if (by[t.quality]) by[t.quality].push(i + 1); });
      Object.keys(by).forEach(function (k) { if (by[k].length) lines.push(f.name + ' หน้า ' + E.formatRanges(by[k]) + ': ' + words[k]); });
    });
    $('indexInfo').textContent = done < total ? 'กำลังอ่านข้อความ ' + num(done) + '/' + num(total) + ' หน้า ผลค้นหายังไม่ครบ' : 'อ่านข้อความครบ ' + num(total) + ' หน้า';
    box('textWarn', lines.length ? 'ข้อควรระวังเรื่องผลค้นหา\n' + lines.join('\n') : '');
    return done === total;
  }

  // ── Search ──────────────────────────────────────────────
  function search() {
    var q = $('q').value;
    hits = [];
    if (q.trim()) S.files.forEach(function (id) {
      FILES[id].text.forEach(function (t, i) {
        var m = E.findAll(t.text, q, $('tones').checked);
        if (m.length) hits.push({ key: id + ':' + i, file: id, idx: i, m: m });
      });
    });
    paintHits();
  }
  function paintHits() {
    var complete = indexStatus(), host = $('results'), live = hits.filter(function (h) { return S.files.includes(h.file); });
    host.textContent = '';
    if (!$('q').value.trim()) return;
    var total = live.reduce(function (a, h) { return a + h.m.length; }, 0);
    if (!total) return host.append(el('p', { class: 'note' }, complete ? 'ไม่พบในข้อความที่อ่านได้' : 'ยังไม่พบ'));
    var save = el('button', { class: 'btn go', type: 'button', id: 'saveHits' }), pick = el('button', { class: 'btn', type: 'button', id: 'pickHits' }, 'เลือกบนโต๊ะ');
    save.onclick = saveHits; pick.onclick = AUTO.match;
    host.append(el('strong', {}, 'พบ ' + num(total) + ' แห่ง ใน ' + num(live.length) + ' หน้า'), el('div', { class: 'row' }, [save, pick]));
    var place = {};
    P().forEach(function (p, i) { if (p.file) place[p.file + ':' + p.idx] = place[p.file + ':' + p.idx] || i + 1; });
    live.slice(0, shown).forEach(function (h) {
      var f = FILES[h.file], text = f.text[h.idx].text, body = el('div', { class: 'body' });
      var where = f.locked ? 'ค้นหาได้อย่างเดียว' : place[h.key] ? 'อยู่ลำดับที่ ' + place[h.key] : 'ลบออกจากโต๊ะแล้ว';
      var tick = el('input', { type: 'checkbox', checked: !unchecked.has(h.key) && !f.locked, disabled: f.locked, 'aria-label': 'รวม ' + f.name + ' หน้า ' + (h.idx + 1) });
      tick.onchange = function () { tick.checked ? unchecked.delete(h.key) : unchecked.add(h.key); saveLabel(); };
      body.append(el('strong', {}, f.name + ' หน้า ' + (h.idx + 1)), el('div', { class: 'note' }, num(h.m.length) + ' แห่ง, ' + where));
      function addSnips(from, to) {
        h.m.slice(from, to).forEach(function (m) {
          var one = function (s) { return E.readable(s).replace(/\s+/g, ' '); };
          var b = el('button', { class: 'snip', type: 'button' }, ['…' + one(text.slice(Math.max(0, m[0] - 40), m[0])), el('mark', {}, one(text.slice(m[0], m[1]))), one(text.slice(m[1], m[1] + 50)) + '…']);
          b.onclick = function () { openViewer('hits', hits.indexOf(h), m); };
          body.append(b);
        });
      }
      addSnips(0, 3);
      if (h.m.length > 3) {
        var more = el('button', { class: 'btn', type: 'button' }, 'อีก ' + (h.m.length - 3) + ' แห่งในหน้านี้');
        more.onclick = function () { more.remove(); addSnips(3); };
        body.append(more);
      }
      host.append(el('div', { class: 'hit' }, [tick, body]));
    });
    if (live.length > shown) {
      var next = el('button', { class: 'btn wide', type: 'button' }, 'แสดงเพิ่ม (เหลืออีก ' + num(live.length - shown) + ' หน้า)');
      next.onclick = function () { shown += 200; paintHits(); };
      host.append(next);
    }
    saveLabel();
  }
  function checkedHits() { return hits.filter(function (h) { return S.files.includes(h.file) && !unchecked.has(h.key) && !FILES[h.file].locked; }); }
  function saveLabel() {
    var n = checkedHits().length, b = $('saveHits');
    if (b) { b.textContent = 'บันทึก ' + num(n) + ' หน้าที่พบ'; b.disabled = !n; }
  }
  function saveHits() {
    var pages = checkedHits().map(function (h) {
      return P().find(function (p) { return p.file === h.file && p.idx === h.idx; }) || { file: h.file, idx: h.idx, rot: 0 };
    });
    savePdf(pages, E.safeName($('q').value) + ' - หน้าที่พบ');
  }

  // ── Thumbnails ──────────────────────────────────────────
  var queue = [], drawing = 0, big = 320;
  var watcher = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) { if (e.isIntersecting) { watcher.unobserve(e.target); queue.push(e.target); } });
    drain();
  }, { root: $('mat'), rootMargin: '500px' });

  function thumbKey(p) { return p.file + ':' + p.idx + ':' + p.rot + ':' + big; }
  function drain() {
    while (drawing < 3 && queue.length) {
      var card = queue.shift();
      if (!card.isConnected) continue;
      drawing++;
      drawThumb(card).catch(function () { card.querySelector('.thumb').replaceChildren(el('div', { class: 'ph' }, 'แสดงภาพไม่ได้')); })
        .finally(function () { drawing--; drain(); });
    }
  }
  async function drawPageAt(p, longest) {
    var page = await FILES[p.file].pdf.getPage(p.idx + 1);
    var v = page.getViewport({ scale: 1, rotation: (page.rotate + p.rot) % 360 });
    v = page.getViewport({ scale: longest / Math.max(v.width, v.height), rotation: v.rotation });
    var c = el('canvas', { width: Math.ceil(v.width), height: Math.ceil(v.height) });
    await page.render({ canvasContext: c.getContext('2d', { willReadFrequently: longest === 400 }), viewport: v }).promise;
    return c;
  }
  async function drawThumb(card) {
    var p = card.page, key = thumbKey(p);
    if (!thumbs[key]) {
      var c = await drawPageAt(p, big);
      var blob = await new Promise(function (r) { c.toBlob(r, 'image/jpeg', 0.86); });
      thumbs[key] = URL.createObjectURL(blob);
    }
    card.querySelector('.thumb').replaceChildren(el('img', { src: thumbs[key], alt: '' }));
  }

  // ── Painting the desk ───────────────────────────────────
  function paint() {
    var all = P(), ids = new Set(all.map(function (p) { return p.id; }));
    sel = new Set([...sel].filter(function (id) { return ids.has(id); }));
    document.body.classList.toggle('empty', !S.files.length);
    $('start').hidden = S.files.length > 0;
    if (!S.files.length) document.body.classList.remove('show-left', 'show-right');

    var marks = {};
    S.hl.forEach(function (h) { var k = h.file + ':' + h.idx; marks[k] = (marks[k] || 0) + 1; });
    var mat = $('mat'), top = mat.scrollTop, act = document.activeElement, card = act && act.closest && act.closest('.pg'), focusId = card && card.dataset.id;
    queue = []; watcher.disconnect();
    var n = 0;
    $('grid').replaceChildren(...S.sets.map(function (s, si) {
      var closed = shut.has(s.id);
      var name = el('input', { type: 'text', class: 'sname', value: s.name, size: Math.max(6, Math.min(50, s.name.length)), 'aria-label': 'ชื่อชุดที่ ' + (si + 1) });
      name.onchange = function () { rename(s.id, name.value); };
      name.onkeydown = function (e) { if (e.key === 'Enter') name.blur(); };
      var fold = el('button', { class: 'icon', type: 'button', 'aria-expanded': String(!closed), 'aria-label': closed ? 'ขยายชุด' : 'ย่อชุด' }, icon('chev', 'chev'));
      fold.onclick = function () { closed ? shut.delete(s.id) : shut.add(s.id); paint(); };
      var more = el('button', { class: 'icon', type: 'button', 'aria-haspopup': 'menu', 'aria-label': 'คำสั่งของชุด ' + s.name }, icon('more'));
      more.onclick = function () { var r = more.getBoundingClientRect(); setMenu(s, r.left, r.bottom + 4); };
      var head = el('div', { class: 'shead', draggable: true }, [fold, el('span', { class: 'grip', title: 'ลากเพื่อย้ายทั้งชุด' }, icon('grip')), name, el('small', {}, num(s.pages.length) + ' หน้า')]);
      if (si) {
        var join = el('button', { class: 'icon', type: 'button', title: 'รวมกับชุดก่อนหน้า', 'aria-label': 'รวม ' + s.name + ' กับชุดก่อนหน้า' }, icon('join'));
        join.onclick = function () { commit({ sets: E.joinPrevious(S.sets, s.id) }); };
        head.append(join);
      }
      head.append(more);
      var cards = s.pages.map(function (p, i) {
        n++;
        if (closed) return null;
        var src = p.file ? FILES[p.file].name + ' หน้า ' + (p.idx + 1) : 'หน้าว่าง', key = p.file && thumbKey(p);
        var pic = key && thumbs[key] ? el('img', { src: thumbs[key], alt: '' }) : el('div', { class: 'ph' }, p.file ? '' : 'หน้าว่าง');
        if (!p.file) pic.style.aspectRatio = p.rot % 180 ? p.h + '/' + p.w : p.w + '/' + p.h;
        var c = el('div', { class: 'pg', draggable: true, 'data-id': p.id, title: src }, [
          el('button', { class: 'thumb', type: 'button', 'aria-label': 'หน้า ' + n + ': ' + src }, pic),
          el('button', { class: 'tick', type: 'button', tabIndex: -1, 'aria-label': 'เลือกหน้า ' + n + ' เพิ่ม' }, icon('tick')),
          el('div', { class: 'cap' }, [el('b', {}, String(n)), el('span', {}, p.file && p.idx + 1 !== n ? '(เดิม ' + (p.idx + 1) + ')' : '')])
        ]);
        if (i) c.append(el('button', { class: 'cut', type: 'button', tabIndex: -1, title: 'ตัดตรงนี้', 'aria-label': 'ตัดก่อนหน้า ' + n }, icon('cut')));
        var m = p.file && marks[p.file + ':' + p.idx];
        if (m) c.append(el('div', { class: 'hlcount' }, 'ไฮไลต์ ' + m));
        c.page = p;
        if (key && !thumbs[key]) watcher.observe(c);
        return c;
      });
      var sec = el('section', { class: 'set' + (closed ? ' shut' : ''), 'data-set': s.id, 'aria-label': s.name }, [head]);
      if (!closed) sec.append(el('div', { class: 'pages' }, cards));
      return sec;
    }));
    mat.scrollTop = top;
    if (focusId) { var again = $('grid').querySelector('[data-id="' + focusId + '"] .thumb'); if (again) again.focus({ preventScroll: true }); }

    $('sets').replaceChildren(...S.sets.map(function (s, i) {
      var go = el('button', { type: 'button' }, [el('b', {}, String(i + 1)), el('span', {}, s.name), el('small', {}, num(s.pages.length))]);
      go.onclick = function () { document.body.classList.remove('show-left'); $('grid').children[i].scrollIntoView({ block: 'start' }); };
      var more = el('button', { class: 'icon', type: 'button', 'aria-haspopup': 'menu', 'aria-label': 'คำสั่งของชุด ' + s.name }, icon('more'));
      more.onclick = function () { var r = more.getBoundingClientRect(); setMenu(s, r.left, r.bottom + 4); };
      return el('li', { draggable: true, 'data-set': s.id }, [go, more]);
    }));
    $('openedSum').textContent = 'ไฟล์ที่เปิดอยู่ (' + S.files.length + ')';
    $('files').replaceChildren(...S.files.map(function (id) {
      var f = FILES[id], x = el('button', { class: 'icon', type: 'button', 'aria-label': 'ปิด ' + f.name, title: 'ปิดไฟล์' }, icon('x'));
      x.onclick = function () {
        commit({
          files: S.files.filter(function (k) { return k !== id; }),
          sets: E.mapPages(S.sets, function (l) { return l.filter(function (p) { return p.file !== id; }); }),
          hl: S.hl.filter(function (h) { return h.file !== id; })
        });
      };
      return el('div', { class: 'file' }, [el('div', {}, [f.name, el('div', { class: 'note' }, num(f.numPages) + ' หน้า')].concat(f.warn.map(function (w) { return el('div', { class: 'warn' }, w); }))), x]);
    }));

    function options(list, keep) { return list.map(function (o) { return el('option', { value: o[0], selected: o[0] === keep }, o[1]); }); }
    var names = S.sets.map(function (s, i) { return [s.id, (i + 1) + '. ' + s.name + ' (' + s.pages.length + ')']; });
    $('scope').replaceChildren(...options([['', 'ทุกชุด']].concat(names), $('scope').value));
    var has = function (id) { return names.some(function (o) { return o[0] === id; }); };
    var a = $('front').value, b = $('rear').value;
    if (!has(a)) a = (names[0] || [])[0];
    if (!has(b) || a === b) b = (names.find(function (o) { return o[0] !== a; }) || [])[0];
    $('front').replaceChildren(...options(names, a));
    $('rear').replaceChildren(...options(names, b));
    $('moveTo').replaceChildren(...options([['', 'ย้ายไป…'], ['#first', 'หน้าแรกสุด'], ['#last', 'ท้ายสุด'], ['#at', 'ก่อนหน้าที่ระบุ…'], ['#new', 'ชุดใหม่ท้ายสุด']].concat(names.map(function (o) { return [o[0], 'ท้ายชุด ' + o[1]]; })), ''));
    var used = new Set(all.map(function (p) { return p.file; })), warns = [];
    S.files.forEach(function (id) { if (used.has(id)) FILES[id].warn.forEach(function (w) { warns.push(FILES[id].name + ' ' + w); }); });
    box('saveWarn', warns.join('\n'));
    paintSelection();
    paintHits();
  }

  function paintSelection() {
    var cut = clip && clip.move ? clip.ids : new Set();
    document.querySelectorAll('.pg').forEach(function (c) {
      var on = sel.has(c.dataset.id);
      c.classList.toggle('sel', on); c.classList.toggle('clip', cut.has(c.dataset.id));
      c.firstChild.setAttribute('aria-pressed', on);
    });
    var nums = [], all = P();
    all.forEach(function (p, i) { if (sel.has(p.id)) nums.push(i + 1); });
    $('bar').hidden = !nums.length;
    $('selInfo').textContent = nums.length === 1 ? 'หน้า ' + nums[0] : 'เลือก ' + num(nums.length) + ' หน้า';
    $('selInfo').title = 'หน้า ' + E.formatRanges(nums);
    document.querySelector('[data-act=undo]').disabled = !undo.length;
    document.querySelector('[data-act=redo]').disabled = !redo.length;
    var many = document.querySelector('[name=out]:checked').value === 'many';
    $('saveAll').textContent = many ? 'บันทึก ' + num(S.sets.length) + ' ไฟล์' : 'บันทึก ' + num(all.length) + ' หน้า';
    $('saveAll').disabled = !all.length;
    $('saveSel').textContent = nums.length ? 'บันทึกเฉพาะ ' + num(nums.length) + ' หน้าที่เลือก' : 'บันทึกเฉพาะหน้าที่เลือก';
    $('saveSel').disabled = !nums.length;
    document.querySelectorAll('.one').forEach(function (x) { x.hidden = many; });
    document.querySelectorAll('.many').forEach(function (x) { x.hidden = !many; });
  }
  function choose(pages, note) {
    sel = new Set(pages.map(function (p) { return p.id; }));
    paintSelection();
    if (note) say(pages.length ? note + ' ' + num(pages.length) + ' หน้า' : 'ไม่พบ' + note.replace(/^เลือก/, ''));
    var first = pages[0] && $('grid').querySelector('[data-id="' + pages[0].id + '"]');
    if (first) first.scrollIntoView({ block: 'nearest' });
  }

  // ── Clicking and dragging ───────────────────────────────
  $('grid').addEventListener('click', function (e) {
    var card = e.target.closest('.pg');
    if (!card) return;
    var id = card.dataset.id, ids = P().map(function (p) { return p.id; });
    if (e.target.closest('.cut')) return commit({ sets: E.cutAt(S.sets, new Map([[id, null]]), newId) });
    if (e.shiftKey && ids.includes(anchor)) {
      var a = ids.indexOf(anchor), b = ids.indexOf(id);
      if (!(e.ctrlKey || e.metaKey)) sel.clear();
      ids.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(function (x) { sel.add(x); });
    } else if (e.ctrlKey || e.metaKey || e.target.closest('.tick')) { sel.has(id) ? sel.delete(id) : sel.add(id); anchor = id; }
    else if (e.target.closest('.thumb')) { sel = new Set([id]); anchor = id; }
    paintSelection();
  });
  $('grid').addEventListener('dblclick', function (e) {
    var card = e.target.closest('.pg');
    if (card && e.target.closest('.thumb') && card.page.file) openViewer('pages', card.page);
  });
  $('mat').addEventListener('click', function (e) { if (sel.size && !e.target.closest('.pg, .shead')) { sel.clear(); paintSelection(); } });

  var drag = null;
  function clearMarks() { document.querySelectorAll('.before, .after, .into').forEach(function (c) { c.classList.remove('before', 'after', 'into'); }); }
  // Where a drop at this point would go; also draws the marker.
  function aim(e) {
    clearMarks();
    var card = e.target.closest('.pg'), host = e.target.closest('[data-set]'), r;
    if (!host) return null;
    if (drag.set) {
      r = host.getBoundingClientRect();
      var late = e.clientY > r.top + r.height / 2;
      host.classList.add(late ? 'after' : 'before');
      return { set: host.dataset.set, after: late };
    }
    if (card) {
      r = card.getBoundingClientRect();
      var after = e.clientX > r.left + r.width / 2, next = card.nextElementSibling;
      card.classList.add(after ? 'after' : 'before');
      return { set: host.dataset.set, before: after ? next && next.dataset.id : card.dataset.id };
    }
    host.classList.add('into');
    return { set: host.dataset.set, before: null };
  }
  document.addEventListener('dragstart', function (e) {
    if (!e.target.closest) return;
    var card = e.target.closest('.pg'), host = e.target.closest('[data-set]');
    if (card) {
      if (!sel.has(card.dataset.id)) { sel = new Set([card.dataset.id]); paintSelection(); }
      drag = { ids: new Set(sel) };
    } else if (host) drag = { set: host.dataset.set };
    else return;
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', '');
  });
  document.addEventListener('dragover', function (e) {
    if (!drag) return;
    var m = $('mat').getBoundingClientRect();
    if (e.clientX > m.left && e.clientX < m.right) {
      if (e.clientY < m.top + 60) $('mat').scrollTop -= 18;
      if (e.clientY > m.bottom - 60) $('mat').scrollTop += 18;
    }
    if (aim(e)) e.preventDefault();
  });
  document.addEventListener('drop', function (e) {
    if (!drag) return;
    e.preventDefault();
    var to = aim(e);
    clearMarks();
    if (to && drag.set) moveSet(drag.set, to.set, to.after);
    else if (to) place(E.movePages(S.sets, drag.ids, to.set, to.before));
    drag = null;
  });
  document.addEventListener('dragend', function () { drag = null; clearMarks(); });

  function place(sets) {
    var was = S.sets.map(function (s) { return s.pages.map(function (p) { return p.id; }).join(); }).join('|');
    if (sets.map(function (s) { return s.pages.map(function (p) { return p.id; }).join(); }).join('|') !== was) commit({ sets: sets });
  }
  function moveSet(id, target, after) {
    if (id === target) return;
    var s = S.sets.find(function (x) { return x.id === id; }), rest = S.sets.filter(function (x) { return x.id !== id; });
    rest.splice(rest.findIndex(function (x) { return x.id === target; }) + (after ? 1 : 0), 0, s);
    if (rest.some(function (x, i) { return x !== S.sets[i]; })) commit({ sets: rest });
  }
  function setOf(pageId) { return S.sets.find(function (s) { return s.pages.some(function (p) { return p.id === pageId; }); }); }
  function rename(id, name) {
    name = name.trim();
    if (!name) return paint();
    commit({ sets: S.sets.map(function (s) { return s.id === id ? Object.assign({}, s, { name: name }) : s; }) });
  }

  // ── Finding pages automatically ─────────────────────────
  /* A page is blank when it has no text and almost no dark pixels inside a 5%
     margin, where scanners leave edge shadows. */
  async function isBlank(p) {
    if (!p.file) return true;
    var f = FILES[p.file], t = f.text[p.idx];
    if (t && t.text.trim()) return false;
    if (f.ink[p.idx] === undefined) {
      var c = await drawPageAt({ file: p.file, idx: p.idx, rot: 0 }, 400);
      var x = Math.round(c.width * 0.05), y = Math.round(c.height * 0.05);
      var d = c.getContext('2d').getImageData(x, y, c.width - 2 * x, c.height - 2 * y).data, dark = 0;
      for (var i = 0; i < d.length; i += 4) if (d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11 < 190) dark++;
      f.ink[p.idx] = dark / (d.length / 4);
    }
    return f.ink[p.idx] < 0.0004;
  }
  async function blanks(pages) {
    var out = [];
    for (var i = 0; i < pages.length; i++) {
      if (i % 10 === 0) say('กำลังตรวจหน้าว่าง ' + num(i) + '/' + num(pages.length), { stay: true });
      if (await isBlank(pages[i])) out.push(pages[i]);
    }
    say('');
    return out;
  }
  function shape(p) {
    var t = p.file ? FILES[p.file].text[p.idx] : p;
    return t ? (p.rot % 180 ? { w: t.h, h: t.w } : { w: t.w, h: t.h }) : { w: 595, h: 842 };
  }
  var AUTO = {
    odd: function () { choose(P().filter(function (p, i) { return i % 2 === 0; }), 'เลือกหน้าคี่'); },
    even: function () { choose(P().filter(function (p, i) { return i % 2; }), 'เลือกหน้าคู่'); },
    invert: function () { choose(P().filter(function (p) { return !sel.has(p.id); })); },
    wide: function () { if (needText()) choose(P().filter(function (p) { var s = shape(p); return s.w > s.h; }), 'เลือกหน้าแนวนอน'); },
    blank: function () { return working(async function () { choose(await blanks(P()), 'เลือกหน้าว่าง'); }); },
    match: function () {
      var keys = new Set(checkedHits().map(function (h) { return h.key; }));
      if (!$('q').value.trim()) return openTab('find');
      choose(P().filter(function (p) { return keys.has(p.file + ':' + p.idx); }), 'เลือกหน้าที่ตรงกับคำค้น');
    },
    range: async function () {
      var v = await ask('เลือกหน้าไหน? เช่น 1-3, 5, 8-', '');
      if (v === null) return;
      try { var set = new Set(E.parseRanges(v, P().length).flat()); choose(P().filter(function (p, i) { return set.has(i + 1); })); }
      catch (e) { say(e.message, { bad: true }); }
    }
  };
  function needText() {
    if (!allRead()) say('ยังอ่านไฟล์ไม่ครบ ลองใหม่อีกครู่หนึ่ง');
    return allRead();
  }
  async function working(fn) {
    if (busy) return;
    busy = true;
    try { await fn(); } catch (e) { say(e.message, { bad: true }); }
    busy = false;
  }

  function autoSplit() {
    var by = document.querySelector('[name=by]:checked').value, scope = $('scope').value, before = S;
    var sets = S.sets.filter(function (s) { return by === 'range' || !scope || s.id === scope; });
    return working(async function () {
      var starts = new Map(), drop = new Set(), note = '';
      if (by === 'n') {
        var n = Math.floor(+$('byN').value);
        if (!(n >= 1)) throw new Error('พิมพ์จำนวนหน้าต่อชุด ตั้งแต่ 1 ขึ้นไป');
        sets.forEach(function (s) { E.everyN(s.pages, n).forEach(function (id) { starts.set(id, null); }); });
      } else if (by === 'range') {
        var all = P();
        E.parseRanges($('byRange').value, all.length).forEach(function (r) {
          [r[0], r[r.length - 1] + 1].forEach(function (k) { if (all[k - 1]) starts.set(all[k - 1].id, null); });
        });
      } else if (by === 'text') {
        if (!$('byText').value.trim()) throw new Error('พิมพ์ข้อความที่ขึ้นต้นแต่ละชุดก่อน');
        if (!needText()) return;
        var blind = 0;
        sets.forEach(function (s) {
          s.pages.forEach(function (p) { var t = p.file && FILES[p.file].text[p.idx]; if (t && (!t.text.trim() || /garbled|error/.test(t.quality))) blind++; });
          E.textStarts(s.pages, function (p) { return p.file ? FILES[p.file].text[p.idx].text : ''; }, $('byText').value, $('tones').checked, $('bySame').checked)
            .forEach(function (name, id) { starts.set(id, name); });
        });
        if (blind) note = '\nมี ' + num(blind) + ' หน้าที่ไม่มีข้อความหรืออ่านไม่ได้ ตรวจจุดตัดด้วย';
        if (!starts.size) throw new Error('ไม่พบข้อความนี้ จึงไม่ได้ตัด' + note);
      } else {
        var found = new Set((await blanks(E.flat(sets))).map(function (p) { return p.id; }));
        if (!found.size) throw new Error('ไม่พบหน้าว่าง จึงไม่ได้ตัด');
        sets.forEach(function (s) { s.pages.forEach(function (p, i) { if (i && found.has(s.pages[i - 1].id) && !found.has(p.id)) starts.set(p.id, null); }); });
        if ($('dropBlank').checked) { drop = found; note = ' และลบหน้าว่าง ' + num(found.size) + ' หน้า'; }
      }
      if (S !== before) throw new Error('หน้าบนโต๊ะเปลี่ยนไประหว่างตรวจ ลองแบ่งอีกครั้ง');
      var next = E.mapPages(E.cutAt(S.sets, starts, newId), function (l) { return l.filter(function (p) { return !drop.has(p.id); }); });
      if (next.length === S.sets.length && !drop.size && next.every(function (s, i) { return s.name === S.sets[i].name; })) return say('ไม่มีจุดที่ต้องตัดเพิ่ม' + note);
      commit({ sets: next });
      say('ตอนนี้มี ' + num(next.length) + ' ชุด' + note, { undo: true });
    });
  }

  function interleave() {
    var a = S.sets.find(function (s) { return s.id === $('front').value; }), b = S.sets.find(function (s) { return s.id === $('rear').value; });
    if (!a || !b || a === b) return say('เลือกชุดด้านหน้าและด้านหลังเป็นคนละชุด', { bad: true });
    var pages = E.interleave(a.pages, b.pages, $('rearFlip').checked), gap = Math.abs(a.pages.length - b.pages.length);
    commit({ sets: S.sets.filter(function (s) { return s !== b; }).map(function (s) { return s === a ? Object.assign({}, a, { pages: pages }) : s; }) });
    say('สลับรวมแล้ว ' + num(pages.length) + ' หน้า' + (gap ? '\nสองชุดมีจำนวนหน้าไม่เท่ากัน ต่างกัน ' + num(gap) + ' หน้า ตรวจลำดับท้ายชุดด้วย' : ''), { undo: true, stay: !!gap });
  }

  // ── Commands ────────────────────────────────────────────
  function rotate(ids, by) {
    commit({ sets: E.mapPages(S.sets, function (l) { return l.map(function (p) { return ids.has(p.id) ? Object.assign({}, p, { rot: (p.rot + by) % 360 }) : p; }); }) });
  }
  function twins(pages) { return pages.map(function (p) { return Object.assign({}, p, { id: newId() }); }); }
  function lastChosen() { var c = chosen(); return c[c.length - 1]; }
  function insertAfterSel(pages) {
    var at = lastChosen() || P()[P().length - 1];
    return at ? E.insertAfter(S.sets, at.id, pages) : S.sets.concat([{ id: newId(), name: 'หน้าใหม่', pages: pages }]);
  }
  function shift(by) {
    var all = P(), i;
    if (!sel.size) return;
    if (by < 0) {
      i = all.findIndex(function (p) { return sel.has(p.id); });
      if (i > 0) place(E.movePages(S.sets, sel, setOf(all[i - 1].id).id, all[i - 1].id));
    } else {
      i = all.length - 1;
      while (!sel.has(all[i].id)) i--;
      if (!all[i + 1]) return;
      var s = setOf(all[i + 1].id), k = s.pages.indexOf(all[i + 1]);
      place(E.movePages(S.sets, sel, s.id, s.pages[k + 1] ? s.pages[k + 1].id : null));
    }
  }
  $('moveTo').onchange = async function () {
    var v = $('moveTo').value, all = P(), end = S.sets[S.sets.length - 1];
    $('moveTo').value = '';
    if (v === '#first') place(E.movePages(S.sets, sel, S.sets[0].id, all[0].id));
    else if (v === '#last') place(E.movePages(S.sets, sel, end.id, null));
    else if (v === '#new') {
      var pages = chosen(), ids = new Set(sel);
      commit({ sets: E.mapPages(S.sets, function (l) { return l.filter(function (p) { return !ids.has(p.id); }); }).concat([{ id: newId(), name: E.uniqueName('ชุดใหม่', new Set(S.sets.map(function (s) { return s.name; }))), pages: pages }]) });
    } else if (v === '#at') {
      var a = await ask('ย้ายไปไว้ก่อนหน้าที่เท่าไร? (1–' + all.length + ')', '');
      if (a === null) return;
      try { var p = all[E.parseRanges(a, all.length)[0][0] - 1]; place(E.movePages(S.sets, sel, setOf(p.id).id, p.id)); }
      catch (e) { say(e.message, { bad: true }); }
    } else if (v) place(E.movePages(S.sets, sel, v, null));
  };
  $('sort').onchange = function () {
    var v = $('sort').value, date = function (s) { var p = s.pages.find(function (p) { return p.file; }); return p ? FILES[p.file].file.lastModified : 0; };
    $('sort').value = '';
    var next = S.sets.slice();
    if (v === 'flip') next.reverse();
    else next.sort(function (a, b) { return (v === 'old' ? date(a) - date(b) : v === 'new' ? date(b) - date(a) : 0) || E.compareNames(a.name, b.name); });
    if (next.some(function (s, i) { return s !== S.sets[i]; })) commit({ sets: next }); else say('เรียงตามนี้อยู่แล้ว');
  };

  var ACT = {
    pick: function () { $('file').click(); },
    help: function () { $('help').showModal(); },
    toggleLeft: function () { document.body.classList.remove('show-right'); document.body.classList.toggle('show-left'); },
    toggleRight: function () { document.body.classList.remove('show-left'); document.body.classList.toggle('show-right'); },
    openSave: function () { openTab('save'); },
    toastDo: function () { say(''); ACT.undo(); },
    toastClose: function () { say(''); },
    undo: function () { step(undo, redo); },
    redo: function () { step(redo, undo); },
    all: function () { sel = new Set(P().map(function (p) { return p.id; })); paintSelection(); },
    none: function () { sel.clear(); clip = null; paintSelection(); },
    cw: function () { if (sel.size) rotate(sel, 90); },
    ccw: function () { if (sel.size) rotate(sel, 270); },
    delete: function () {
      var n = sel.size;
      if (!n) return;
      commit({ sets: E.mapPages(S.sets, function (l) { return l.filter(function (p) { return !sel.has(p.id); }); }) });
      say('ลบ ' + num(n) + ' หน้าแล้ว', { undo: true });
    },
    cutHere: function () { var p = chosen()[0]; if (p) commit({ sets: E.cutAt(S.sets, new Map([[p.id, null]]), newId) }); },
    reverse: function () { if (sel.size > 1) place(E.reversePages(S.sets, sel)); else say('เลือกอย่างน้อย 2 หน้าเพื่อเรียงกลับ'); },
    duplicate: function () { var copy = twins(chosen()); if (copy.length) { commit({ sets: insertAfterSel(copy) }); choose(copy); } },
    blankPage: function () {
      var s = shape(lastChosen() || P()[P().length - 1] || { w: 595.28, h: 841.89, rot: 0 });
      commit({ sets: insertAfterSel([{ id: newId(), file: null, w: s.w, h: s.h, rot: 0 }]) });
    },
    cutPages: function () { if (sel.size) { clip = { move: true, ids: new Set(sel) }; paintSelection(); say('ตัด ' + num(sel.size) + ' หน้าแล้ว เลือกหน้าปลายทาง แล้วกด Ctrl+V'); } },
    copyPages: function () { if (sel.size) { clip = { pages: chosen() }; paintSelection(); say('คัดลอก ' + num(sel.size) + ' หน้าแล้ว เลือกหน้าปลายทาง แล้วกด Ctrl+V'); } },
    paste: function () {
      if (!clip) return;
      if (clip.move) {
        var ids = clip.ids, at = lastChosen(), s = at ? setOf(at.id) : S.sets[S.sets.length - 1], next = at && s.pages[s.pages.indexOf(at) + 1];
        clip = null;
        if (s) place(E.movePages(S.sets, ids, s.id, next ? next.id : null));
        sel = new Set([...ids]); paintSelection();
      } else {
        var copy = twins(clip.pages.filter(function (p) { return !p.file || S.files.includes(p.file); }));
        if (copy.length) { commit({ sets: insertAfterSel(copy) }); choose(copy); }
      }
    },
    open: function () { var p = chosen()[0]; if (p && p.file) openViewer('pages', p); },
    selectMenu: function (b) {
      var r = b.getBoundingClientRect();
      showMenu(r.left, r.bottom + 4, [
        ['ทั้งหมด', ACT.all, '', 'Ctrl+A'], ['ระบุเลขหน้า…', AUTO.range], ['กลับการเลือก', AUTO.invert], null,
        ['หน้าคี่', AUTO.odd], ['หน้าคู่', AUTO.even], ['หน้าว่าง', AUTO.blank], ['หน้าแนวนอน', AUTO.wide], ['หน้าที่ตรงกับคำค้น', AUTO.match], null,
        ['แทรกหน้าว่าง', ACT.blankPage, 'page']
      ]);
    },
    autoSplit: autoSplit, interleave: interleave, saveAll: saveAll,
    saveSel: function () { savePdf(chosen(), $('outName').value + ' - หน้าที่เลือก'); },
    reset: function () {
      if (busy || (S.files.length && !confirm('ปิดทุกไฟล์และทิ้งงานที่ยังไม่บันทึก?'))) return;
      Object.values(FILES).forEach(function (f) { f.pdf.loadingTask.destroy(); });
      Object.values(thumbs).forEach(function (u) { URL.revokeObjectURL(u); });
      FILES = {}; thumbs = {}; undo = []; redo = []; clip = null; sel.clear(); unchecked.clear(); shut.clear(); hits = [];
      S = { files: [], sets: [], hl: [] };
      ['q', 'outName', 'byText', 'byRange'].forEach(function (id) { $(id).value = ''; });
      $('help').close(); say(''); paint(); dirty = false;
    }
  };
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]');
    if (b) ACT[b.dataset.act](b);
  });

  // ── Menus ───────────────────────────────────────────────
  var menuFrom = null;
  function showMenu(x, y, items) {
    var m = $('menu');
    menuFrom = document.activeElement;
    m.replaceChildren(...items.map(function (it) {
      if (!it) return el('hr');
      var b = el('button', { type: 'button', role: 'menuitem', disabled: !!it[4] }, [it[2] ? icon(it[2]) : '', it[0]].concat(it[3] ? el('kbd', {}, it[3]) : []));
      b.onclick = function () { hideMenu(); it[1](); };
      return b;
    }));
    m.hidden = false;
    m.style.left = Math.max(6, Math.min(x, innerWidth - m.offsetWidth - 6)) + 'px';
    m.style.top = Math.max(6, Math.min(y, innerHeight - m.offsetHeight - 6)) + 'px';
    m.querySelector('button:not(:disabled)').focus();
  }
  function hideMenu() {
    if ($('menu').hidden) return;
    $('menu').hidden = true;
    if (menuFrom && menuFrom.isConnected) menuFrom.focus({ preventScroll: true });
  }
  $('menu').addEventListener('keydown', function (e) {
    var list = [...$('menu').querySelectorAll('button:not(:disabled)')], i = list.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length].focus(); }
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); hideMenu(); }
    e.stopPropagation();
  });
  document.addEventListener('pointerdown', function (e) { if (!e.target.closest('#menu')) hideMenu(); });
  window.addEventListener('blur', hideMenu);

  function setMenu(s, x, y) {
    var i = S.sets.indexOf(s), ids = new Set(s.pages.map(function (p) { return p.id; }));
    showMenu(x, y, [
      ['บันทึกเฉพาะชุดนี้', function () { savePdf(s.pages, s.name); }, 'save'],
      ['เปลี่ยนชื่อ…', async function () { var v = await ask('ชื่อชุด', s.name); if (v !== null) rename(s.id, v); }, 'pen'],
      ['เลือกทุกหน้าในชุด', function () { choose(s.pages); }, 'tick'], null,
      ['หมุนทั้งชุดไปทางซ้าย', function () { rotate(ids, 270); }, 'left'],
      ['หมุนทั้งชุดไปทางขวา', function () { rotate(ids, 90); }, 'right'],
      ['เรียงหน้ากลับทั้งชุด', function () { place(E.reversePages(S.sets, ids)); }, 'flip'], null,
      ['เลื่อนชุดขึ้น', function () { moveSet(s.id, S.sets[i - 1].id, false); }, '', '', !i],
      ['เลื่อนชุดลง', function () { moveSet(s.id, S.sets[i + 1].id, true); }, '', '', i === S.sets.length - 1],
      ['รวมกับชุดก่อนหน้า', function () { commit({ sets: E.joinPrevious(S.sets, s.id) }); }, 'join', '', !i],
      [shut.size ? 'ขยายทุกชุด' : 'ย่อทุกชุด', function () { shut = shut.size ? new Set() : new Set(S.sets.map(function (x) { return x.id; })); paint(); }, 'chev'], null,
      ['ลบทั้งชุด', function () { commit({ sets: S.sets.filter(function (x) { return x !== s; }) }); say('ลบชุด “' + s.name + '” แล้ว', { undo: true }); }, 'bin']
    ]);
  }
  document.addEventListener('contextmenu', function (e) {
    var card = e.target.closest('.pg'), host = e.target.closest('[data-set]');
    if (!card && (!host || e.target.closest('input') || (host.matches('.set') && !e.target.closest('.shead')))) return;
    e.preventDefault();
    if (!card) return setMenu(S.sets.find(function (s) { return s.id === host.dataset.set; }), e.clientX, e.clientY);
    if (!sel.has(card.dataset.id)) { sel = new Set([card.dataset.id]); anchor = card.dataset.id; paintSelection(); }
    var x = e.clientX, y = e.clientY;
    if (!x && !y) { var r = card.getBoundingClientRect(); x = r.left + 20; y = r.top + 20; }
    showMenu(x, y, [
      ['เปิดอ่านและไฮไลต์', ACT.open, 'open', 'Enter', !card.page.file], null,
      ['เริ่มชุดใหม่ที่หน้านี้', function () { commit({ sets: E.cutAt(S.sets, new Map([[card.dataset.id, null]]), newId) }); }, 'cut', 'S', S.sets.some(function (s) { return s.pages[0].id === card.dataset.id; })],
      ['หมุนขวา', ACT.cw, 'right', 'R'], ['หมุนซ้าย', ACT.ccw, 'left', 'Shift+R'],
      ['เรียงกลับ', ACT.reverse, 'flip', '', sel.size < 2], null,
      ['ตัด', ACT.cutPages, '', 'Ctrl+X'], ['คัดลอก', ACT.copyPages, '', 'Ctrl+C'], ['วางต่อจากหน้านี้', ACT.paste, '', 'Ctrl+V', !clip],
      ['ทำสำเนา', ACT.duplicate, 'copy', 'Ctrl+D'], ['แทรกหน้าว่างต่อจากนี้', ACT.blankPage, 'page'], null,
      ['บันทึกเฉพาะที่เลือก', ACT.saveSel, 'save'], ['ลบ', ACT.delete, 'bin', 'Delete']
    ]);
  });

  // Physical keys (e.code), so shortcuts also work with a Thai keyboard layout.
  document.addEventListener('keydown', function (e) {
    if (document.querySelector('dialog[open]')) {
      if ($('viewer').open && !e.ctrlKey && !e.metaKey && !e.altKey) { if (e.key === 'ArrowLeft') go(-1); if (e.key === 'ArrowRight') go(1); }
      return;
    }
    if (!S.files.length) return;
    var typing = e.target.closest('input:not([type=checkbox]):not([type=radio]):not([type=range]), select'), mod = e.ctrlKey || e.metaKey, run = null;
    if (mod && e.code === 'KeyF') run = function () { openTab('find'); $('q').select(); };
    else if (mod && e.code === 'KeyS') run = ACT.openSave;
    else if (typing) return;
    else if (mod) run = { KeyA: ACT.all, KeyZ: e.shiftKey ? ACT.redo : ACT.undo, KeyY: ACT.redo, KeyX: ACT.cutPages, KeyC: getSelection().isCollapsed ? ACT.copyPages : null, KeyV: ACT.paste, KeyD: ACT.duplicate }[e.code];
    else if (e.altKey) run = { ArrowLeft: function () { shift(-1); }, ArrowRight: function () { shift(1); } }[e.code];
    else if (e.code === 'KeyR') run = e.shiftKey ? ACT.ccw : ACT.cw;
    else if (e.code === 'KeyS') run = ACT.cutHere;
    else if (e.key === 'Delete' || e.key === 'Backspace') run = ACT.delete;
    else if (e.key === 'Escape') run = ACT.none;
    else if (e.target.closest('.thumb')) {
      var cards = [...document.querySelectorAll('.pg')], i = cards.indexOf(e.target.closest('.pg')), to = null;
      if (e.key === 'Enter') run = function () { if (cards[i].page.file) openViewer('pages', cards[i].page); };
      if (e.key === 'ArrowLeft') to = cards[i - 1];
      if (e.key === 'ArrowRight') to = cards[i + 1];
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        var here = cards[i].getBoundingClientRect(), dir = e.key === 'ArrowUp' ? -1 : 1, best = Infinity;
        cards.forEach(function (c) {
          var r = c.getBoundingClientRect(), dy = (r.top - here.top) * dir;
          if (dy > 10 && dy * 10 + Math.abs(r.left - here.left) < best) { best = dy * 10 + Math.abs(r.left - here.left); to = c; }
        });
      }
      if (to) run = function () {
        to.firstChild.focus();
        var id = to.dataset.id;
        if (e.shiftKey) sel.add(id); else { sel = new Set([id]); anchor = id; }
        paintSelection();
      };
    }
    if (run) { e.preventDefault(); run(); }
  });

  // ── Saving ──────────────────────────────────────────────
  function download(blob, name) {
    var url = URL.createObjectURL(blob), a = el('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }
  function writer() {
    return E.createWriter(PDFLib, async function (id) {
      var f = FILES[id], bytes;
      try { bytes = new Uint8Array(await f.file.arrayBuffer()); }
      catch (e) { throw new Error('“' + f.name + '” ถูกย้ายหรือแก้ไขหลังจากเปิด ให้เปิดไฟล์นี้ใหม่'); }
      return { name: f.name, bytes: bytes, numPages: f.numPages };
    });
  }
  function saving(work) {
    if (busy) return;
    say('กำลังบันทึก…', { stay: true });
    return working(async function () {
      await new Promise(function (r) { setTimeout(r, 30); });
      try { say(await work()); } catch (e) { throw new Error('ยังไม่ได้บันทึก: ' + e.message); }
    });
  }
  function linkNote(n) { return n ? '\nลิงก์ภายใน ' + num(n) + ' จุดชี้ไปยังหน้าที่ไม่อยู่ในไฟล์ใหม่ จึงกดไม่ได้แล้ว' : ''; }

  function savePdf(pages, name) {
    var hl = S.hl;
    return saving(async function () {
      var r = await writer().build(pages, hl);
      name = E.safeName(name) + '.pdf';
      download(new Blob([r.bytes], { type: 'application/pdf' }), name);
      return 'บันทึก ' + name + ' แล้ว (' + num(pages.length) + ' หน้า)' + linkNote(r.droppedLinks);
    });
  }

  function saveAll() {
    var now = S, pages = P(), base = E.safeName($('outName').value), many = document.querySelector('[name=out]:checked').value === 'many';
    return saving(async function () {
      var w = writer(), done;
      if (many) {
        var files = [], used = new Set(), dropped = 0, pad = String(now.sets.length).length;
        for (var i = 0; i < now.sets.length; i++) {
          say('กำลังบันทึกชุดที่ ' + (i + 1) + '/' + now.sets.length, { stay: true });
          var r = await w.build(now.sets[i].pages, now.hl), n = E.safeName(now.sets[i].name);
          if ($('numbered').checked) n = String(i + 1).padStart(pad, '0') + ' ' + n;
          n = E.uniqueName(n, used); used.add(n);
          dropped += r.droppedLinks; files.push({ name: n + '.pdf', bytes: r.bytes });
        }
        download(E.zip(files), base + '.zip');
        done = 'บันทึก ' + num(files.length) + ' ไฟล์ใน ' + base + '.zip แล้ว' + linkNote(dropped);
      } else {
        var at = 0, items = now.sets.map(function (s) { var o = { title: s.name, at: at }; at += s.pages.length; return o; });
        var one = await w.build(pages, now.hl, { bookmarks: $('marks').checked ? items : [], contents: $('toc').checked ? await contentsPages(items) : [] });
        download(new Blob([one.bytes], { type: 'application/pdf' }), base + '.pdf');
        done = 'บันทึก ' + base + '.pdf แล้ว (' + num(pages.length) + ' หน้า' + ($('toc').checked ? ' และสารบัญ' : '') + ')' + linkNote(one.droppedLinks);
      }
      if (S === now) dirty = false;
      return done;
    });
  }

  /* The contents list, drawn as A4 pictures: pdf-lib cannot place Thai vowels
     and tone marks correctly, the browser can. Links are real PDF links. */
  async function contentsPages(items) {
    var W = 595.28, H = 841.89, K = 2.5, left = 56, right = W - 56, lh = 21, font = '14px Anuphan, "Noto Sans Thai", sans-serif';
    await Promise.all([document.fonts.load(font, 'กa'), document.fonts.load('700 26px Anuphan', 'กa')]);
    var c = el('canvas', { width: Math.round(W * K), height: Math.round(H * K) }), g = c.getContext('2d');
    g.font = font;
    var words = window.Intl && Intl.Segmenter ? new Intl.Segmenter('th', { granularity: 'word' }) : null;
    function wrap(text, width) {
      var lines = [''];
      (words ? [...words.segment(text)].map(function (x) { return x.segment; }) : [...text]).forEach(function (w) {
        while (g.measureText(w).width > width) {                    // one very long word
          var k = w.length;
          while (g.measureText(w.slice(0, k)).width > width) k--;
          lines.push(w.slice(0, k)); w = w.slice(k);
        }
        if (g.measureText(lines[lines.length - 1] + w).width > width) lines.push(w.trimStart()); else lines[lines.length - 1] += w;
      });
      return lines.filter(Boolean);
    }
    var sheets = [[]], y = 122;
    items.forEach(function (it, i) {
      var lines = wrap(it.title, right - left - 84), h = lines.length * lh + 8;
      if (y + h > H - 56) { sheets.push([]); y = 64; }
      sheets[sheets.length - 1].push({ n: i + 1, at: it.at, lines: lines, y: y, h: h });
      y += h;
    });
    var out = [];
    for (var s = 0; s < sheets.length; s++) {
      g.setTransform(K, 0, 0, K, 0, 0);
      g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.fillStyle = '#111';
      if (!s) { g.font = '700 26px Anuphan, "Noto Sans Thai", sans-serif'; g.textAlign = 'left'; g.fillText('สารบัญ', left, 86); }
      g.font = font;
      sheets[s].forEach(function (row) {
        var base = row.y + 15, last = base + (row.lines.length - 1) * lh, page = String(row.at + 1 + sheets.length);
        g.textAlign = 'right'; g.fillText(row.n + '.', left + 26, base); g.fillText(page, right, last);
        g.textAlign = 'left';
        row.lines.forEach(function (t, k) { g.fillText(t, left + 36, base + k * lh); });
        var from = left + 42 + g.measureText(row.lines[row.lines.length - 1]).width, to = right - g.measureText(page).width - 6;
        g.fillStyle = '#999';
        for (var x = to; x > from; x -= 5) g.fillRect(x, last - 1, 1, 1);
        g.fillStyle = '#111';
      });
      var blob = await new Promise(function (r) { c.toBlob(r, 'image/png'); });
      out.push({ png: new Uint8Array(await blob.arrayBuffer()), w: W, h: H, links: sheets[s].map(function (row) { return { at: row.at, rect: [left, H - row.y - row.h + 4, right, H - row.y] }; }) });
    }
    return out;
  }

  // ── Page viewer and highlighting ────────────────────────
  var V = null, zoom = 1, turn = 0;

  function openViewer(list, at, match) {
    V = { list: list === 'hits' ? hits : P().filter(function (p) { return p.file; }), match: match };
    V.at = list === 'hits' ? at : V.list.indexOf(at);
    if (!$('viewer').open) $('viewer').showModal();
    drawPage();
  }
  function current() {
    var x = V.list[V.at], p = x.id ? x : P().find(function (p) { return p.file === x.file && p.idx === x.idx; });
    return { file: x.file, idx: x.idx, rot: p ? p.rot : 0, m: x.m || [] };
  }

  async function drawPage() {
    var mine = ++turn, p = current(), f = FILES[p.file], host = $('vPage');
    $('vTitle').textContent = f.name + ' หน้า ' + (p.idx + 1);
    $('vPrev').disabled = V.at === 0; $('vNext').disabled = V.at === V.list.length - 1;
    host.replaceChildren(); V.page = null; $('vHls').replaceChildren();
    try {
      var page = await f.pdf.getPage(p.idx + 1), rotation = (page.rotate + p.rot) % 360;
      var one = page.getViewport({ scale: 1, rotation: rotation });
      var fit = Math.max(200, Math.min(900, $('vScroll').clientWidth - 32)) / one.width;
      var vp = page.getViewport({ scale: fit * zoom, rotation: rotation });
      var ratio = Math.min(window.devicePixelRatio || 1, Math.sqrt(16e6 / (vp.width * vp.height)));
      var canvas = el('canvas', { width: Math.floor(vp.width * ratio), height: Math.floor(vp.height * ratio) });
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, transform: [ratio, 0, 0, ratio, 0, 0] }).promise;
      var layer = el('div', { class: 'textLayer' });
      layer.style.setProperty('--scale-factor', vp.scale);
      var tl = new pdfjsLib.TextLayer({ textContentSource: await page.getTextContent(), container: layer, viewport: vp });
      await tl.render();
      if (mine !== turn) return;
      host.style.width = vp.width + 'px'; host.style.height = vp.height + 'px';
      var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 ' + vp.width + ' ' + vp.height);
      host.append(canvas, svg, layer);
      V.page = { p: p, vp: vp, layer: layer, divs: tl.textDivs, svg: svg, rotation: rotation };
      paintMarks();
      var goal = svg.querySelector('.now') || svg.querySelector('.match');
      if (goal) goal.scrollIntoView({ block: 'center', inline: 'nearest' }); else $('vScroll').scrollTop = 0;
      var t = f.text[p.idx], none = !tl.textDivs.some(function (d) { return d.textContent.trim(); });
      $('vHint').textContent = f.locked ? 'PDF นี้เข้ารหัสไว้ จึงบันทึกไฮไลต์ไม่ได้'
        : none ? 'หน้านี้ไม่มีข้อความให้เลือก จึงไฮไลต์ไม่ได้'
        : t && t.quality === 'garbled' ? 'ลากเลือกข้อความ แล้วกดสี (ข้อความเบื้องหลังหน้านี้เพี้ยน แต่ตำแหน่งไฮไลต์ถูกต้อง)'
        : 'ลากเลือกข้อความ แล้วกดสี';
      $('vSwatches').hidden = f.locked || none;
    } catch (e) {
      if (mine === turn) host.replaceChildren(el('p', { class: 'warn' }, 'แสดงหน้านี้ไม่ได้: ' + e.message));
    }
  }

  // Rectangles, in page pixels, that a DOM range covers: one per line of text.
  function lineRects(range) {
    var o = $('vPage').getBoundingClientRect(), g = V.page;
    var node = range.startContainer.parentElement, m = /rotate\((-?[\d.]+)deg\)/.exec(node && node.style ? node.style.transform : '');
    var vertical = Math.abs(Math.sin((g.rotation + (m ? +m[1] : 0)) * Math.PI / 180)) > 0.7;
    var rects = [...range.getClientRects()].map(function (r) {
      return { a: r.left - o.left, b: r.right - o.left, c: r.top - o.top, d: r.bottom - o.top };
    }).filter(function (r) { return r.b - r.a > 0.5 && r.d - r.c > 0.5; });
    function flip(r) { return { a: r.c, b: r.d, c: r.a, d: r.b }; }
    if (vertical) rects = rects.map(flip);
    var lines = [];
    rects.sort(function (x, y) { return x.a - y.a; }).forEach(function (r) {
      var line = lines.find(function (l) {
        var h = Math.min(l.d - l.c, r.d - r.c);
        return Math.min(l.d, r.d) - Math.max(l.c, r.c) > h * 0.6 && r.a - l.b < h * 2;
      });
      if (!line) return lines.push(Object.assign({}, r));
      line.b = Math.max(line.b, r.b); line.c = Math.min(line.c, r.c); line.d = Math.max(line.d, r.d);
    });
    return vertical ? lines.map(flip) : lines;
  }

  function matchRange(m) {
    var g = V.page, starts = FILES[g.p.file].text[g.p.idx].starts, r = document.createRange(), set = 0;
    g.divs.forEach(function (d, i) {
      var node = d.firstChild, from = starts[i], len = node ? node.length : 0;
      if (!len) return;
      if (!(set & 1) && m[0] < from + len) { r.setStart(node, Math.max(0, m[0] - from)); set |= 1; }
      if (m[1] > from) { r.setEnd(node, Math.min(len, m[1] - from)); set |= 2; }
    });
    return set === 3 ? r : null;
  }

  function paintMarks() {
    var g = V.page, svg = g.svg;
    svg.replaceChildren();
    function poly(points, fill, cls) {
      var n = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
      n.setAttribute('points', points.map(function (p) { return p.join(','); }).join(' '));
      n.setAttribute('fill', fill);
      if (cls) n.setAttribute('class', cls);
      if (cls && /now/.test(cls)) { n.setAttribute('stroke', '#d62f48'); n.setAttribute('stroke-width', '2'); }
      svg.append(n);
    }
    var mine = S.hl.filter(function (h) { return h.file === g.p.file && h.idx === g.p.idx; });
    mine.forEach(function (h) {
      h.quads.forEach(function (q) {
        var c = [0, 2, 6, 4].map(function (i) { return g.vp.convertToViewportPoint(q[i], q[i + 1]); });
        poly(c, css(h.color));
      });
    });
    g.p.m.forEach(function (m) {
      var r = matchRange(m);
      if (r) lineRects(r).forEach(function (l) { poly([[l.a, l.c], [l.b, l.c], [l.b, l.d], [l.a, l.d]], '#ffb14a', V.match && V.match[0] === m[0] ? 'match now' : 'match'); });
    });
    $('vHls').replaceChildren(...mine.map(function (h) {
      var chip = el('i'); chip.style.background = css(h.color);
      var rm = el('button', { class: 'btn', type: 'button', 'aria-label': 'ลบไฮไลต์: ' + h.text }, 'ลบ');
      rm.onclick = function () { commit({ hl: S.hl.filter(function (x) { return x !== h; }) }); paintMarks(); };
      return el('div', { class: 'hlrow' }, [chip, el('span', {}, h.text), rm]);
    }));
  }

  function highlight(color) {
    var s = getSelection(), g = V && V.page;
    if (!g) return;
    if (!s.rangeCount || s.isCollapsed || !g.layer.contains(s.anchorNode) || !g.layer.contains(s.focusNode)) {
      $('vHint').textContent = 'ลากเลือกข้อความบนหน้าก่อน แล้วค่อยกดสี';
      return;
    }
    var quads = lineRects(s.getRangeAt(0)).map(function (l) {
      return [[l.a, l.c], [l.b, l.c], [l.a, l.d], [l.b, l.d]].map(function (c) { return g.vp.convertToPdfPoint(c[0], c[1]); }).flat();
    });
    if (!quads.length) return;
    commit({ hl: S.hl.concat([{ file: g.p.file, idx: g.p.idx, color: color, quads: quads, text: E.readable(s.toString()).replace(/\s+/g, ' ').trim() }]) });
    s.removeAllRanges();
    $('vHint').textContent = 'ไฮไลต์แล้ว จะติดไปกับไฟล์ที่บันทึก';
    paintMarks();
  }

  COLORS.forEach(function (c) {
    var b = el('button', { class: 'swatch', type: 'button', title: c[0], 'aria-label': 'ไฮไลต์' + c[0] });
    b.style.background = css(c[1]);
    b.onmousedown = function (e) { e.preventDefault(); };       // keep the text selected
    b.onclick = function () { highlight(c[1]); };
    $('vSwatches').append(b);
  });
  function go(by) { if (V.list[V.at + by]) { V.at += by; V.match = null; drawPage(); } }
  $('vPrev').onclick = function () { go(-1); };
  $('vNext').onclick = function () { go(1); };
  $('vIn').onclick = function () { zoom = Math.min(4, zoom * 1.25); drawPage(); };
  $('vOut').onclick = function () { zoom = Math.max(0.5, zoom / 1.25); drawPage(); };
  $('vClose').onclick = function () { $('viewer').close(); };
  $('viewer').addEventListener('close', function () { turn++; $('vPage').replaceChildren(); });

  // ── Wiring ──────────────────────────────────────────────
  function openTab(name) {
    ['find', 'split', 'save'].forEach(function (t) { $('t-' + t).setAttribute('aria-selected', t === name); $('p-' + t).hidden = t !== name; });
    document.body.classList.remove('show-left'); document.body.classList.add('show-right');
    if (name === 'find') $('q').focus();
  }
  document.querySelectorAll('[role=tab]').forEach(function (t) { t.onclick = function () { openTab(t.id.slice(2)); }; });
  document.querySelector('[role=tablist]').onkeydown = function (e) {
    var tabs = [...document.querySelectorAll('[role=tab]')], i = tabs.indexOf(document.activeElement), to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : -9;
    if (to === -9) return;
    var t = tabs[(to + tabs.length) % tabs.length]; t.click(); t.focus();
  };
  $('mat').addEventListener('pointerdown', function () { document.body.classList.remove('show-left', 'show-right'); });
  document.querySelectorAll('[name=by]').forEach(function (r) {
    r.onchange = function () {
      document.querySelectorAll('[data-by]').forEach(function (f) { f.hidden = f.dataset.by !== r.value; });
      $('scopeField').hidden = r.value === 'range';
    };
  });
  document.querySelectorAll('[name=out]').forEach(function (r) { r.onchange = paintSelection; });
  $('byText').onkeydown = $('byRange').onkeydown = $('byN').onkeydown = function (e) { if (e.key === 'Enter') autoSplit(); };
  $('zoom').oninput = function () {
    var v = +$('zoom').value, want = v > 200 ? 760 : 320;
    document.documentElement.style.setProperty('--th', v + 'px');
    if (want !== big) { big = want; paint(); }
  };

  $('file').onchange = function () { var l = [...$('file').files]; $('file').value = ''; addFiles(l); };
  function hasFiles(e) { return !drag && [...e.dataTransfer.types].includes('Files'); }
  document.addEventListener('dragover', function (e) { if (hasFiles(e)) { e.preventDefault(); document.body.classList.add('over'); } });
  document.addEventListener('dragleave', function (e) { if (!e.relatedTarget) document.body.classList.remove('over'); });
  document.addEventListener('drop', function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault(); document.body.classList.remove('over'); addFiles([...e.dataTransfer.files]);
  });
  var timer;
  function searchSoon() {
    // Drop the old results at once, so they can never be saved under the new phrase.
    hits = []; $('results').textContent = ''; clearTimeout(timer);
    timer = setTimeout(function () { shown = 100; unchecked.clear(); search(); }, 200);
  }
  $('q').oninput = searchSoon; $('tones').onchange = searchSoon;
  window.addEventListener('beforeunload', function (e) { if (dirty && S.files.length) e.preventDefault(); });

  document.addEventListener('DOMContentLoaded', function () {
    try {
      var port = new Worker(URL.createObjectURL(new Blob([$('pdfWorkerSrc').textContent], { type: 'text/javascript' })));
      port.onerror = noReader;
      worker = new pdfjsLib.PDFWorker({ port: port });
    } catch (e) { noReader(); }
    function noReader() {
      document.querySelectorAll('[data-act=pick]').forEach(function (b) { b.disabled = true; });
      say('เบราว์เซอร์นี้เปิดตัวอ่าน PDF ไม่ได้ อัปเดตเบราว์เซอร์แล้วโหลดหน้านี้ใหม่', { bad: true });
    }
  });
})();
