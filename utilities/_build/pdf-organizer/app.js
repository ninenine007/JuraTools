(function () {
  'use strict';
  var E = PdfOrganizer;
  var $ = function (id) { return document.getElementById(id); };
  var COLORS = [['Yellow', [1, 0.88, 0.4]], ['Green', [0.65, 0.93, 0.6]], ['Blue', [0.62, 0.85, 1]], ['Pink', [1, 0.7, 0.82]]];

  // S is replaced, never mutated, so undo is a stack of old S values.
  var S = { files: [], pages: [], hl: [] };
  var FILES = {};               // id → {name, file, pdf, numPages, locked, warn, text: []}
  var undo = [], redo = [], sel = new Set(), anchor = null, thumbs = {}, nextId = 1, dirty = false, busy = false;
  var worker, hits = [], unchecked = new Set(), shown = 100;

  function el(tag, props, kids) {
    var n = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === 'class') n.className = props[k];
      else if (k.indexOf('-') > 0) n.setAttribute(k, props[k]);
      else n[k] = props[k];
    });
    [].concat(kids || []).forEach(function (c) { n.append(c); });
    return n;
  }
  function plural(n, w, many) { return n.toLocaleString('en') + ' ' + (n === 1 ? w : many || w + 's'); }
  function css(c) { return 'rgb(' + c.map(function (v) { return Math.round(v * 255); }).join(',') + ')'; }
  function message(id, text, tone) {
    var n = $(id); n.hidden = !text; n.textContent = text || ''; n.className = 'callout ' + (tone || '');
  }

  function commit(next) {
    undo.push(S); redo = [];
    S = Object.assign({}, S, next); dirty = true;
    paint();
  }
  function step(from, to) {
    if (!from.length) return;
    to.push(S); S = from.pop(); dirty = true; paint();
  }

  // ── Opening files ───────────────────────────────────────
  function askPassword(name, again) {
    return new Promise(function (resolve) {
      $('pwText').textContent = (again ? 'That password did not work. ' : '') + '“' + name + '” needs a password.';
      $('pw').value = '';
      var d = $('pwDialog');
      d.returnValue = 'cancel';
      d.addEventListener('close', function () { resolve(d.returnValue === 'ok' ? $('pw').value : null); }, { once: true });
      d.showModal();
    });
  }

  async function openPdf(file) {
    var data = new Uint8Array(await file.arrayBuffer()), skipped = false;
    var task = pdfjsLib.getDocument({ data: data, worker: worker, isEvalSupported: false });
    task.onPassword = async function (retry, reason) {
      var pw = await askPassword(file.name, reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD);
      if (pw === null) { skipped = true; task.destroy(); } else retry(pw);
    };
    var pdf;
    try { pdf = await task.promise; }
    catch (e) { throw new Error(skipped ? 'skipped, no password given' : e.message); }
    var meta = await pdf.getMetadata().catch(function () { return { info: {} }; });
    var f = { name: file.name, file: file, pdf: pdf, numPages: pdf.numPages, text: [], warn: [], locked: !!meta.info.EncryptFilterName };
    if (f.locked) f.warn.push('Encrypted: you can search it, but not arrange, highlight or save its pages.');
    if (meta.info.IsSignaturesPresent) f.warn.push('Digitally signed: a saved copy will not carry a valid signature.');
    if (await pdf.getOutline().catch(function () { return null; })) f.warn.push('Has bookmarks: kept only if you save this whole file in its original order.');
    if (meta.info.IsAcroFormPresent) f.warn.push('Has form fields: once merged or split, they may stop being fillable. Check the filled values in the saved file.');
    var layers = await pdf.getOptionalContentConfig().catch(function () { return null; });
    if (layers && Object.values(layers.getGroups() || {}).some(function (g) { return !g.visible; })) {
      f.warn.push('Has hidden layers: they may become visible once merged or split. Check the saved file.');
    }
    return f;
  }

  async function addFiles(list) {
    if (busy || !list.length) return;
    busy = true; $('pick').disabled = true;
    message('loadMsg', '');
    var problems = [], files = [], pages = [];
    for (var file of list) {
      $('pick').textContent = 'Opening ' + file.name + '…';
      try {
        var f = await openPdf(file), id = 'f' + nextId++;
        FILES[id] = f; files.push(id);
        if (!f.locked) for (var i = 0; i < f.numPages; i++) pages.push({ id: 'p' + nextId++, file: id, idx: i, rot: 0 });
      } catch (e) { problems.push('“' + file.name + '” was not opened: ' + e.message); }
    }
    busy = false; $('pick').disabled = false; $('pick').textContent = 'Choose PDFs…';
    if (files.length) {
      if (!$('outName').value) $('outName').value = E.safeName(FILES[files[0]].name) + ' (edited)';
      commit({ files: S.files.concat(files), pages: S.pages.concat(pages) });
      readText();
    }
    message('loadMsg', problems.join('\n'), 'red');
  }

  // ── Reading text for search ─────────────────────────────
  var reading = false;
  async function readText() {
    if (reading) return;
    reading = true;
    for (var id of Object.keys(FILES)) {
      var f = FILES[id];
      for (var i = f.text.length; f && i < f.numPages; i++) {
        var entry;
        try {
          var page = await f.pdf.getPage(i + 1);
          var content = await page.getTextContent(), text = '', starts = [];
          content.items.forEach(function (it) { starts.push(text.length); text += it.str + (it.hasEOL ? '\n' : ''); });
          entry = { text: text, starts: starts, quality: E.textQuality(text) };
        } catch (e) { entry = { text: '', starts: [], quality: 'error' }; }
        if (FILES[id] !== f) break;
        f.text.push(entry);
        if (i % 10 === 0) indexStatus();
      }
    }
    reading = false;
    if (Object.keys(FILES).some(function (k) { return FILES[k].text.length < FILES[k].numPages; })) return readText();
    search();
  }

  function indexStatus() {
    var done = 0, total = 0, lines = [];
    var words = { none: 'no searchable text (scanned or blank)', garbled: 'unreliable text (the font gives wrong characters)', error: 'text that could not be read' };
    S.files.forEach(function (id) {
      var f = FILES[id], by = { none: [], garbled: [], error: [] };
      done += f.text.length; total += f.numPages;
      f.text.forEach(function (t, i) { if (by[t.quality]) by[t.quality].push(i + 1); });
      Object.keys(by).forEach(function (k) {
        if (by[k].length) lines.push(f.name + ', ' + (by[k].length === 1 ? 'page ' : 'pages ') + E.formatRanges(by[k]) + ': ' + words[k]);
      });
    });
    $('indexInfo').textContent = done < total ? 'Reading text: ' + done + ' of ' + total + ' pages. Results are incomplete until this finishes.' : plural(total, 'page') + ' read.';
    message('textWarn', lines.length ? 'Search cannot be relied on for these pages:\n' + lines.join('\n') : '');
    return done === total;
  }

  // ── Search ──────────────────────────────────────────────
  function search() {
    var q = $('q').value, complete = indexStatus();
    hits = [];
    if (q.trim()) S.files.forEach(function (id) {
      FILES[id].text.forEach(function (t, i) {
        var m = E.findAll(t.text, q, $('tones').checked);
        if (m.length) hits.push({ key: id + ':' + i, file: id, idx: i, m: m });
      });
    });
    var host = $('results'); host.textContent = '';
    if (!q.trim()) return;
    var total = hits.reduce(function (a, h) { return a + h.m.length; }, 0);
    if (!total) {
      host.append(el('p', { class: 'note' }, complete ? 'No matches in the text that could be read.' : 'No matches so far.'));
      return;
    }
    var save = el('button', { class: 'btn btn-primary', type: 'button', id: 'saveHits' });
    save.onclick = saveHits;
    var pick = el('button', { class: 'btn', type: 'button' }, 'Select them in step 2');
    pick.onclick = function () {
      sel = new Set(S.pages.filter(function (p) { return checkedHits().some(function (h) { return h.file === p.file && h.idx === p.idx; }); }).map(function (p) { return p.id; }));
      paintSelection(); $('arrange').scrollIntoView();
    };
    host.append(el('div', { class: 'row' }, [el('strong', {}, plural(total, 'match', 'matches') + ' on ' + plural(hits.length, 'page')), el('span', { class: 'gap' }), pick, save]));
    var place = {};
    S.pages.forEach(function (p, i) { if (p.file) place[p.file + ':' + p.idx] = i + 1; });
    hits.slice(0, shown).forEach(function (h) {
      var f = FILES[h.file], text = f.text[h.idx].text, body = el('div', { class: 'body' });
      var where = f.locked ? 'search only' : place[h.key] ? 'now page ' + place[h.key] : 'deleted from step 2';
      var box = el('input', { type: 'checkbox', checked: !unchecked.has(h.key) && !f.locked, disabled: f.locked, 'aria-label': 'Include ' + f.name + ' page ' + (h.idx + 1) });
      box.onchange = function () { box.checked ? unchecked.delete(h.key) : unchecked.add(h.key); saveLabel(); };
      body.append(el('div', {}, [el('strong', {}, f.name + ', page ' + (h.idx + 1)), el('span', { class: 'note' }, ' · ' + plural(h.m.length, 'match', 'matches') + ' · ' + where)]));
      function addSnips(from, to) {
        h.m.slice(from, to).forEach(function (m) {
          var flat = function (s) { return s.replace(/\s+/g, ' '); };
          var b = el('button', { class: 'snip', type: 'button' }, ['…' + flat(text.slice(Math.max(0, m[0] - 50), m[0])), el('mark', {}, flat(text.slice(m[0], m[1]))), flat(text.slice(m[1], m[1] + 60)) + '…']);
          b.onclick = function () { openViewer('hits', hits.indexOf(h), m); };
          body.append(b);
        });
      }
      addSnips(0, 3);
      if (h.m.length > 3) {
        var more = el('button', { class: 'btn', type: 'button' }, 'Show ' + (h.m.length - 3) + ' more on this page');
        more.onclick = function () { more.remove(); addSnips(3); };
        body.append(more);
      }
      host.append(el('div', { class: 'hit' }, [box, body]));
    });
    if (hits.length > shown) {
      var next = el('button', { class: 'btn', type: 'button' }, 'Show more pages (' + (hits.length - shown) + ' not shown)');
      next.onclick = function () { shown += 200; search(); };
      host.append(next);
    }
    saveLabel();
  }
  function checkedHits() { return hits.filter(function (h) { return !unchecked.has(h.key) && !FILES[h.file].locked; }); }
  function saveLabel() {
    var n = checkedHits().length, b = $('saveHits');
    if (b) { b.textContent = 'Save ' + plural(n, 'matching page'); b.disabled = !n; }
  }
  function saveHits() {
    var pages = checkedHits().map(function (h) {
      return S.pages.find(function (p) { return p.file === h.file && p.idx === h.idx; }) || { file: h.file, idx: h.idx, rot: 0 };
    });
    savePdf(pages, E.safeName($('q').value) + ' - matching pages');
  }

  // ── Page grid ───────────────────────────────────────────
  var queue = [], drawing = 0;
  var watcher = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) { if (e.isIntersecting) { watcher.unobserve(e.target); queue.push(e.target); } });
    drain();
  }, { root: $('grid'), rootMargin: '400px' });

  function thumbKey(p) { return p.file + ':' + p.idx + ':' + p.rot; }
  function drain() {
    while (drawing < 2 && queue.length) {
      var card = queue.shift();
      if (!card.isConnected) continue;
      drawing++;
      drawThumb(card).catch(function () { card.querySelector('.ph').textContent = 'Preview failed'; })
        .finally(function () { drawing--; drain(); });
    }
  }
  async function drawThumb(card) {
    var p = S.pages.find(function (x) { return x.id === card.dataset.id; });
    if (!p) return;
    var key = thumbKey(p);
    if (!thumbs[key]) {
      var page = await FILES[p.file].pdf.getPage(p.idx + 1);
      var v = page.getViewport({ scale: 1, rotation: (page.rotate + p.rot) % 360 });
      v = page.getViewport({ scale: 320 / Math.max(v.width, v.height), rotation: v.rotation });
      var c = el('canvas', { width: Math.ceil(v.width), height: Math.ceil(v.height) });
      await page.render({ canvasContext: c.getContext('2d'), viewport: v }).promise;
      var blob = await new Promise(function (r) { c.toBlob(r, 'image/jpeg', 0.85); });
      thumbs[key] = URL.createObjectURL(blob);
    }
    var ph = card.querySelector('.ph');
    if (ph) ph.replaceWith(el('img', { src: thumbs[key], alt: '' }));
  }

  function paint() {
    var ids = new Set(S.pages.map(function (p) { return p.id; }));
    sel = new Set([...sel].filter(function (id) { return ids.has(id); }));
    var any = S.files.length > 0;
    ['arrange', 'saveCard', 'searchCard'].forEach(function (id) { $(id).hidden = !any; });

    $('files').replaceChildren(...S.files.map(function (id) {
      var f = FILES[id];
      var rm = el('button', { class: 'btn', type: 'button', 'aria-label': 'Remove ' + f.name }, 'Remove');
      rm.onclick = function () {
        commit({
          files: S.files.filter(function (x) { return x !== id; }),
          pages: S.pages.filter(function (p) { return p.file !== id; }),
          hl: S.hl.filter(function (h) { return h.file !== id; })
        });
      };
      return el('li', {}, [el('div', { class: 'meta' }, [el('strong', {}, f.name), ' · ' + plural(f.numPages, 'page')].concat(f.warn.map(function (w) { return el('div', { class: 'warn' }, w); }))), rm]);
    }));

    var grid = $('grid'), top = grid.scrollTop, focus = document.activeElement && document.activeElement.closest && document.activeElement.closest('.pg');
    var focusId = focus && focus.dataset.id;
    queue = []; watcher.disconnect();
    grid.replaceChildren(...S.pages.map(function (p, i) {
      var n = S.hl.filter(function (h) { return p.file && h.file === p.file && h.idx === p.idx; }).length;
      var src = p.file ? FILES[p.file].name + ', page ' + (p.idx + 1) : 'Blank page';
      var pic = thumbs[thumbKey(p)] && p.file ? el('img', { src: thumbs[thumbKey(p)], alt: '' }) : el('div', { class: 'ph' }, p.file ? '…' : 'Blank');
      var card = el('div', { class: 'pg', draggable: true, 'data-id': p.id, title: src }, [
        el('button', { class: 'thumb', type: 'button', 'aria-pressed': 'false', 'aria-label': 'Select page ' + (i + 1) + ': ' + src }, pic),
        el('div', { class: 'cap' }, [el('b', {}, String(i + 1)), el('span', {}, p.file ? 'p. ' + (p.idx + 1) + ' · ' + FILES[p.file].name : src)].concat(p.file ? el('button', { type: 'button', 'data-view': i, 'aria-label': 'Open page ' + (i + 1) }, 'Open') : []))
      ]);
      if (n) card.append(el('div', { class: 'hlcount', title: plural(n, 'highlight') }, '🖍 ' + n));
      if (p.file && !thumbs[thumbKey(p)]) watcher.observe(card);
      return card;
    }));
    grid.scrollTop = top;
    if (focusId) { var again = grid.querySelector('[data-id="' + focusId + '"] .thumb'); if (again) again.focus({ preventScroll: true }); }
    paintSelection();
    search();
  }

  function paintSelection() {
    document.querySelectorAll('.pg').forEach(function (c) {
      var on = sel.has(c.dataset.id);
      c.classList.toggle('sel', on);
      c.firstChild.setAttribute('aria-pressed', on);
    });
    document.querySelectorAll('.need').forEach(function (b) { b.disabled = !sel.size; });
    document.querySelector('[data-act=undo]').disabled = !undo.length;
    document.querySelector('[data-act=redo]').disabled = !redo.length;
    ['saveAll', 'split', 'all'].forEach(function (a) { document.querySelector('[data-act=' + a + ']').disabled = !S.pages.length; });
    var nums = [];
    S.pages.forEach(function (p, i) { if (sel.has(p.id)) nums.push(i + 1); });
    $('selInfo').textContent = plural(S.pages.length, 'page') + '. ' + (nums.length ? 'Selected: ' + E.formatRanges(nums) + '.' : 'Click to select, Shift-click for a run, drag to reorder. Open a page to highlight it.');
  }

  $('grid').addEventListener('click', function (e) {
    var view = e.target.closest('[data-view]');
    if (view) return openViewer('pages', +view.dataset.view);
    var card = e.target.closest('.pg');
    if (!card) return;
    var id = card.dataset.id, ids = S.pages.map(function (p) { return p.id; });
    if (e.shiftKey && ids.indexOf(anchor) >= 0) {
      var a = ids.indexOf(anchor), b = ids.indexOf(id);
      ids.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(function (x) { sel.add(x); });
    } else { sel.has(id) ? sel.delete(id) : sel.add(id); anchor = id; }
    paintSelection();
  });

  var dragging = null;
  function clearMarks() { document.querySelectorAll('.before,.after').forEach(function (c) { c.classList.remove('before', 'after'); }); }
  $('grid').addEventListener('dragstart', function (e) {
    var card = e.target.closest('.pg');
    if (!card) return;
    dragging = sel.has(card.dataset.id) ? new Set(sel) : new Set([card.dataset.id]);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', 'pages');
  });
  $('grid').addEventListener('dragover', function (e) {
    if (!dragging) return;
    e.preventDefault(); clearMarks();
    var card = e.target.closest('.pg'), box = $('grid').getBoundingClientRect();
    if (e.clientY < box.top + 40) $('grid').scrollTop -= 14;
    if (e.clientY > box.bottom - 40) $('grid').scrollTop += 14;
    if (card) { var r = card.getBoundingClientRect(); card.classList.add(e.clientX < r.left + r.width / 2 ? 'before' : 'after'); }
  });
  $('grid').addEventListener('drop', function (e) {
    if (!dragging) return;
    e.preventDefault(); e.stopPropagation();
    var card = e.target.closest('.pg'), before = null;
    if (card) {
      var i = S.pages.findIndex(function (p) { return p.id === card.dataset.id; });
      if (!card.classList.contains('before')) i++;
      before = S.pages[i] ? S.pages[i].id : null;
    }
    move(dragging, before);
  });
  $('grid').addEventListener('dragend', function () { dragging = null; clearMarks(); });

  function move(ids, before) {
    var next = E.movePages(S.pages, ids, before);
    if (next.some(function (p, i) { return p !== S.pages[i]; })) commit({ pages: next });
  }

  async function sizeOf(p) {
    if (!p) return { w: 595.28, h: 841.89 };
    if (!p.file) return p.rot % 180 ? { w: p.h, h: p.w } : { w: p.w, h: p.h };
    var page = await FILES[p.file].pdf.getPage(p.idx + 1), v = page.getViewport({ scale: 1, rotation: (page.rotate + p.rot) % 360 });
    return { w: v.width, h: v.height };
  }

  var ACT = {
    all: function () { sel = new Set(S.pages.map(function (p) { return p.id; })); paintSelection(); },
    none: function () { sel.clear(); paintSelection(); },
    selectRange: function () {
      try {
        E.parseRanges($('selRange').value, S.pages.length).flat().forEach(function (n) { sel.add(S.pages[n - 1].id); });
        paintSelection();
      } catch (e) { $('selInfo').textContent = e.message; }
    },
    undo: function () { step(undo, redo); },
    redo: function () { step(redo, undo); },
    left: function () {
      var i = S.pages.findIndex(function (p) { return sel.has(p.id); });
      move(sel, S.pages[Math.max(0, i - 1)].id);
    },
    right: function () {
      var last = S.pages.length - 1;
      while (!sel.has(S.pages[last].id)) last--;
      move(sel, S.pages[last + 2] ? S.pages[last + 2].id : null);
    },
    moveTo: function () {
      var n = Math.floor(+$('moveTo').value), rest = S.pages.filter(function (p) { return !sel.has(p.id); });
      if (!(n >= 1 && n <= rest.length + 1)) { $('selInfo').textContent = 'Type a position from 1 to ' + (rest.length + 1) + '.'; return; }
      move(sel, rest[n - 1] ? rest[n - 1].id : null);
    },
    cw: function () { rotate(90); },
    ccw: function () { rotate(270); },
    delete: function () { commit({ pages: S.pages.filter(function (p) { return !sel.has(p.id); }) }); },
    blank: async function () {
      var at = S.pages.length;
      if (sel.size) { at = 0; S.pages.forEach(function (p, i) { if (sel.has(p.id)) at = i + 1; }); }
      var size = await sizeOf(S.pages[at - 1] || S.pages[0]);
      commit({ pages: S.pages.slice(0, at).concat([{ id: 'p' + nextId++, file: null, w: size.w, h: size.h, rot: 0 }], S.pages.slice(at)) });
    },
    saveAll: function () { return savePdf(S.pages, $('outName').value); },
    saveSel: function () { return savePdf(S.pages.filter(function (p) { return sel.has(p.id); }), $('outName').value + ' - selected'); },
    split: split,
    reset: function () {
      if (S.files.length && !confirm('Close every file and discard unsaved changes?')) return;
      Object.values(FILES).forEach(function (f) { f.pdf.loadingTask.destroy(); });
      Object.values(thumbs).forEach(function (u) { URL.revokeObjectURL(u); });
      FILES = {}; thumbs = {}; undo = []; redo = []; sel.clear(); unchecked.clear();
      S = { files: [], pages: [], hl: [] };
      ['q', 'outName', 'selRange', 'splitR', 'moveTo'].forEach(function (id) { $(id).value = ''; });
      message('saveMsg', ''); message('loadMsg', '');
      paint(); dirty = false;
    }
  };
  function rotate(by) {
    commit({ pages: S.pages.map(function (p) { return sel.has(p.id) ? Object.assign({}, p, { rot: (p.rot + by) % 360 }) : p; }) });
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]');
    if (b) ACT[b.dataset.act]();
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
      catch (e) { throw new Error('“' + f.name + '” has been moved or changed since you opened it. Open it again.'); }
      return { name: f.name, bytes: bytes, numPages: f.numPages };
    });
  }
  async function saving(work) {
    if (busy) return;
    busy = true;
    message('saveMsg', 'Saving…');
    $('saveMsg').scrollIntoView({ block: 'nearest' });
    await new Promise(function (r) { setTimeout(r, 30); });
    try { message('saveMsg', await work(), 'green'); }
    catch (e) { message('saveMsg', 'Nothing was saved. ' + e.message, 'red'); }
    busy = false;
  }
  function linkNote(n) { return n ? '\n' + plural(n, 'internal link') + ' pointed to a page that is not in the file, so ' + (n === 1 ? 'it no longer works.' : 'they no longer work.') : ''; }

  function savePdf(pages, name) {
    var hl = S.hl, whole = pages === S.pages, at = S;
    return saving(async function () {
      var r = await writer().build(pages, hl);
      name = E.safeName(name) + '.pdf';
      download(new Blob([r.bytes], { type: 'application/pdf' }), name);
      if (whole && S === at) dirty = false;
      return 'Saved ' + name + ' (' + plural(pages.length, 'page') + ').' + linkNote(r.droppedLinks);
    });
  }
  function split() {
    return saving(async function () {
      var groups;
      if ($('splitMode').value === 'n') {
        var n = Math.floor(+$('splitN').value);
        if (!(n >= 1)) throw new Error('Type how many pages go in each file.');
        groups = E.chunk(S.pages.map(function (p, i) { return i + 1; }), n);
      } else groups = E.parseRanges($('splitR').value, S.pages.length);
      var w = writer(), base = E.safeName($('outName').value), files = [], dropped = 0, used = new Set();
      for (var i = 0; i < groups.length; i++) {
        var g = groups[i], r = await w.build(g.map(function (n) { return S.pages[n - 1]; }), S.hl);
        dropped += r.droppedLinks;
        g.forEach(function (n) { used.add(n); });
        files.push({ name: base + ' ' + String(i + 1).padStart(String(groups.length).length, '0') + ' (p' + (g.length > 1 ? g[0] + '-' + g[g.length - 1] : g[0]) + ').pdf', bytes: r.bytes });
      }
      download(E.zip(files), base + ' - split.zip');
      var left = S.pages.map(function (p, i) { return i + 1; }).filter(function (n) { return !used.has(n); });
      return 'Saved ' + plural(files.length, 'file') + ' in ' + base + ' - split.zip.' + (left.length ? '\nNot in any file: pages ' + E.formatRanges(left) + '.' : '') + linkNote(dropped);
    });
  }
  $('splitMode').onchange = function () {
    var n = $('splitMode').value === 'n'; $('splitN').hidden = !n; $('splitR').hidden = n;
  };

  // ── Page viewer and highlighting ────────────────────────
  var V = null, zoom = 1, turn = 0;

  function openViewer(list, at, match) {
    V = { list: list === 'hits' ? hits : S.pages.filter(function (p) { return p.file; }), hits: list === 'hits', match: match };
    V.at = list === 'hits' ? at : V.list.indexOf(S.pages[at]);
    if (!$('viewer').open) $('viewer').showModal();
    drawPage();
  }
  function current() {
    var x = V.list[V.at], p = S.pages.find(function (p) { return p.file === x.file && p.idx === x.idx; });
    return { file: x.file, idx: x.idx, rot: p ? p.rot : 0, m: x.m || [] };
  }

  async function drawPage() {
    var mine = ++turn, p = current(), f = FILES[p.file], host = $('vPage');
    $('vTitle').textContent = f.name + ', page ' + (p.idx + 1);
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
      $('vHint').textContent = f.locked ? 'This PDF is encrypted, so highlights cannot be saved.'
        : none ? 'This page has no text to select, so it cannot be highlighted.'
        : t && t.quality === 'garbled' ? 'Select text, then choose a color. The text behind this page is garbled, but the highlight itself will be right.'
        : 'Select text, then choose a color:';
      $('vSwatches').hidden = f.locked || none;
    } catch (e) {
      if (mine === turn) host.replaceChildren(el('p', { class: 'warn' }, 'This page could not be shown: ' + e.message));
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
      if (cls && /now/.test(cls)) { n.setAttribute('stroke', '#c2410c'); n.setAttribute('stroke-width', '2'); }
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
      if (r) lineRects(r).forEach(function (l) { poly([[l.a, l.c], [l.b, l.c], [l.b, l.d], [l.a, l.d]], '#ffb347', V.match && V.match[0] === m[0] ? 'match now' : 'match'); });
    });
    $('vHls').replaceChildren(...mine.map(function (h) {
      var chip = el('i'); chip.style.background = css(h.color);
      var rm = el('button', { class: 'btn', type: 'button', 'aria-label': 'Remove highlight: ' + h.text }, 'Remove');
      rm.onclick = function () { commit({ hl: S.hl.filter(function (x) { return x !== h; }) }); paintMarks(); };
      return el('div', { class: 'hlrow' }, [chip, el('span', {}, h.text), rm]);
    }));
  }

  function highlight(color) {
    var s = getSelection(), g = V && V.page;
    if (!g) return;
    if (!s.rangeCount || s.isCollapsed || !g.layer.contains(s.anchorNode) || !g.layer.contains(s.focusNode)) {
      $('vHint').textContent = 'Select some text on the page first, then choose a color:';
      return;
    }
    var quads = lineRects(s.getRangeAt(0)).map(function (l) {
      return [[l.a, l.c], [l.b, l.c], [l.a, l.d], [l.b, l.d]].map(function (c) { return g.vp.convertToPdfPoint(c[0], c[1]); }).flat();
    });
    if (!quads.length) return;
    commit({ hl: S.hl.concat([{ file: g.p.file, idx: g.p.idx, color: color, quads: quads, text: s.toString().replace(/\s+/g, ' ').trim() }]) });
    s.removeAllRanges();
    $('vHint').textContent = 'Highlighted. It will be in the file you save in step 3.';
    paintMarks();
  }

  COLORS.forEach(function (c) {
    var b = el('button', { class: 'swatch', type: 'button', title: c[0], 'aria-label': 'Highlight in ' + c[0].toLowerCase() });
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
  $('pick').onclick = function () { $('file').click(); };
  $('file').onchange = function () { var l = [...$('file').files]; $('file').value = ''; addFiles(l); };
  document.addEventListener('dragover', function (e) {
    if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); $('drop').classList.add('over'); }
  });
  document.addEventListener('dragleave', function (e) { if (!e.relatedTarget) $('drop').classList.remove('over'); });
  document.addEventListener('drop', function (e) {
    if (![...e.dataTransfer.types].includes('Files')) return;
    e.preventDefault(); $('drop').classList.remove('over'); addFiles([...e.dataTransfer.files]);
  });
  var timer;
  function searchSoon() {
    // Drop the old results at once, so they can never be saved under the new phrase.
    hits = []; $('results').textContent = ''; clearTimeout(timer);
    timer = setTimeout(function () { shown = 100; unchecked.clear(); search(); }, 200); }
  $('q').oninput = searchSoon; $('tones').onchange = searchSoon;
  $('selRange').onkeydown = function (e) { if (e.key === 'Enter') ACT.selectRange(); };
  window.addEventListener('beforeunload', function (e) { if (dirty && S.files.length) e.preventDefault(); });

  document.addEventListener('DOMContentLoaded', function () {
    try {
      var src = new Blob([$('pdfWorkerSrc').textContent], { type: 'text/javascript' });
      var port = new Worker(URL.createObjectURL(src));
      port.onerror = noReader;
      worker = new pdfjsLib.PDFWorker({ port: port });
    } catch (e) { noReader(); }
    function noReader() {
      $('pick').disabled = true;
      message('loadMsg', 'The PDF reader could not start in this browser. Update the browser, then reload this page.', 'red');
    }
  });
})();
