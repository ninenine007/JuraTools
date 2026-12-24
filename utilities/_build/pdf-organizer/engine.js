/* Pure functions: text matching, page lists, ZIP, and PDF writing. No DOM. */
var PdfOrganizer = (function () {
  'use strict';

  // ── Text matching ───────────────────────────────────────
  // Old Windows Thai fonts store shifted marks in the Private Use Area.
  var PUA = {
    0xF700: 0x0E10, 0xF701: 0x0E34, 0xF702: 0x0E35, 0xF703: 0x0E36, 0xF704: 0x0E37,
    0xF705: 0x0E48, 0xF706: 0x0E49, 0xF707: 0x0E4A, 0xF708: 0x0E4B, 0xF709: 0x0E4C,
    0xF70A: 0x0E48, 0xF70B: 0x0E49, 0xF70C: 0x0E4A, 0xF70D: 0x0E4B, 0xF70E: 0x0E4C,
    0xF70F: 0x0E0D, 0xF710: 0x0E31, 0xF711: 0x0E4D, 0xF712: 0x0E47,
    0xF713: 0x0E48, 0xF714: 0x0E49, 0xF715: 0x0E4A, 0xF716: 0x0E4B, 0xF717: 0x0E4C,
    0xF718: 0x0E38, 0xF719: 0x0E39, 0xF71A: 0x0E3A
  };
  var MARK = /[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/;
  var TONE = /[\u0E48-\u0E4B]/;
  var THAI_LETTER = /[\u0E01-\u0E3A\u0E40-\u0E4E]/;
  var INVISIBLE = /[\u00AD\u200B-\u200F\u2060\uFEFF]/;

  function markClass(c) {
    if (c === '\u0E4D') return 1;                       // nikhahit
    if (TONE.test(c)) return 2;
    return c === '\u0E4C' || c === '\u0E4E' || c === '\u0E47' ? 3 : 0;
  }

  /* Returns the comparable form of `text` plus, for each of its characters, the
     index it came from. opts.strip drops all whitespace (Thai queries: PDFs
     scatter spaces inside Thai words); otherwise runs collapse to one space.
     opts.ignoreTones also drops the four tone marks. */
  function normalize(text, opts) {
    var out = [], i, c, code, last;
    for (i = 0; i < text.length; i++) {
      c = text[i]; code = text.charCodeAt(i);
      if (PUA[code]) { c = String.fromCharCode(PUA[code]); code = PUA[code]; }
      if (INVISIBLE.test(c)) continue;
      last = out[out.length - 1];
      if (/\s/.test(c)) {
        if (!opts.strip && last && last.c !== ' ') out.push({ c: ' ', i: i });
        continue;
      }
      if (opts.ignoreTones && TONE.test(c)) continue;
      if (code >= 0x0E50 && code <= 0x0E59) c = String(code - 0x0E50);
      else if (c === '\u0E33') { out.push({ c: '\u0E4D', i: i }); c = '\u0E32'; }   // sara am
      else if (c === '\u0E40' && last && last.c === '\u0E40') { last.c = '\u0E41'; continue; }
      else if (c === '\u2018' || c === '\u2019') c = "'";
      else if (c === '\u201C' || c === '\u201D') c = '"';
      else if (c >= '\u2010' && c <= '\u2015') c = '-';
      else { var low = c.toLowerCase(); if (low.length === 1) c = low; }
      out.push({ c: c, i: i });
    }
    // Put stacked marks in one fixed order, whatever order the PDF stored.
    for (i = 0; i < out.length; i++) {
      if (!MARK.test(out[i].c)) continue;
      var j = i;
      while (j < out.length && MARK.test(out[j].c)) j++;
      if (j - i > 1) {
        var run = out.slice(i, j).sort(function (a, b) { return markClass(a.c) - markClass(b.c); });
        for (var k = i; k < j; k++) out[k] = run[k - i];
      }
      i = j;
    }
    return { s: out.map(function (o) { return o.c; }).join(''), map: out.map(function (o) { return o.i; }) };
  }

  /* PDFs made by Chrome (and others) give no character for shifted Thai marks and
     for ญ ฐ ฎ ฏ in some positions: pdf.js reports U+0000 there. So a mark or one
     of those letters in the query also accepts U+0000, never a different known
     character. */
  function pattern(q, ignoreTones) {
    var gap = ignoreTones ? '\\0*' : '', src = '', i = 0;
    while (i < q.length) {
      var j = i;
      while (j < q.length && MARK.test(q[j])) j++;
      if (j > i) {
        var run = q.slice(i, j);
        // No longer than the query's own run: an extra mark is a different word.
        src += '(?:' + run + '|(?=[' + run + ']*\\0)[' + run + '\\0]{1,' + run.length + '})' + gap;
        i = j;
      } else {
        var c = q[i++];
        src += (/[ญฐฎฏ]/.test(c) ? '(?:' + c + '|\\0)' : c.replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&')) + gap;
      }
    }
    return new RegExp(src, 'g');
  }

  /* All non-overlapping matches as [start, end) offsets into the original text. */
  function findAll(text, query, ignoreTones) {
    var opts = { strip: THAI_LETTER.test(query), ignoreTones: !!ignoreTones };
    var q = normalize(query, opts).s.trim();
    if (!q) return [];
    var n = normalize(text, opts), hits = [], re = pattern(q, ignoreTones), found;
    while ((found = re.exec(n.s))) {
      var at = found.index;
      var from = Infinity, to = -1;
      for (var k = at; k < at + found[0].length; k++) {
        from = Math.min(from, n.map[k]); to = Math.max(to, n.map[k]);
      }
      to++;
      while (to < text.length && (MARK.test(text[to]) || text[to] === '\0')) to++;
      hits.push([from, to]);
    }
    return hits;
  }

  function readable(text) { return text.replace(/\0/g, ''); }

  /* 'none' = nothing to search (a scan or a blank page); 'garbled' = the PDF's
     font gives the wrong characters, so a search cannot be trusted;
     'partial' = some Thai marks are missing, so near misses can match too. */
  function textQuality(text) {
    var t = text.replace(/\s/g, '');
    if (t.length < 10) return 'none';
    var bad = 0;
    for (var i = 0; i < t.length; i++) {
      var c = t.charCodeAt(i);
      if ((c >= 0xA1 && c <= 0xFB) || c === 0xFFFD || c < 32 || (c >= 0xE000 && c <= 0xF8FF && !PUA[c])) bad++;
    }
    return bad / t.length > 0.3 ? 'garbled' : t.indexOf('\0') >= 0 && THAI_LETTER.test(t) ? 'partial' : 'ok';
  }

  // ── Page lists ──────────────────────────────────────────
  function toArabic(s) {
    return s.replace(/[\u0E50-\u0E59]/g, function (d) { return String(d.charCodeAt(0) - 0x0E50); });
  }

  /* "1-3, 5, 8-" → [[1,2,3],[5],[8,…,max]]. Throws a readable error. */
  function parseRanges(input, max) {
    var parts = toArabic(input).split(/[,;\n]+/).map(function (p) { return p.trim(); }).filter(Boolean);
    if (!parts.length) throw new Error('พิมพ์เลขหน้า เช่น 1-3, 5, 8-');
    return parts.map(function (p) {
      var m = /^(\d+)(?:\s*([-\u2013\u2014])\s*(\d*))?$/.exec(p);
      if (!m) throw new Error('\u201C' + p + '\u201D ไม่ใช่เลขหน้าหรือช่วงหน้า');
      var a = +m[1], b = m[2] ? (m[3] ? +m[3] : max) : a;
      if (a < 1 || b > max || a > max) throw new Error('\u201C' + p + '\u201D อยู่นอกหน้า 1\u2013' + max);
      if (a > b) throw new Error('\u201C' + p + '\u201D เรียงจากมากไปน้อย');
      var r = [];
      for (var i = a; i <= b; i++) r.push(i);
      return r;
    });
  }

  function formatRanges(nums) {
    var out = [], i = 0;
    while (i < nums.length) {
      var j = i;
      while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
      out.push(i === j ? String(nums[i]) : nums[i] + '\u2013' + nums[j]);
      i = j + 1;
    }
    return out.join(', ');
  }

  // ── Sets: [{id, name, pages: [page]}] ───────────────────
  // Every function returns new sets and leaves its input alone.
  function flat(sets) { return [].concat.apply([], sets.map(function (s) { return s.pages; })); }
  function withPages(s, pages) { return Object.assign({}, s, { pages: pages }); }
  function mapPages(sets, fn) { return sets.map(function (s) { return withPages(s, fn(s.pages)); }).filter(function (s) { return s.pages.length; }); }

  function uniqueName(name, used) {
    if (!used.has(name)) return name;
    var base = name.replace(/ \(\d+\)$/, ''), n = 2;
    while (used.has(base + ' (' + n + ')')) n++;
    return base + ' (' + n + ')';
  }

  /* Move pages (a Set of ids) into a set, before `beforeId` or at its end. */
  function movePages(sets, ids, setId, beforeId) {
    var moving = flat(sets).filter(function (p) { return ids.has(p.id); });
    return sets.map(function (s) {
      var stay = function (list) { return list.filter(function (p) { return !ids.has(p.id); }); };
      if (s.id !== setId) return withPages(s, stay(s.pages));
      var at = beforeId == null ? -1 : s.pages.findIndex(function (p) { return p.id === beforeId; });
      if (at < 0) at = s.pages.length;
      return withPages(s, stay(s.pages.slice(0, at)).concat(moving, stay(s.pages.slice(at))));
    }).filter(function (s) { return s.pages.length; });
  }

  function insertAfter(sets, pageId, pages) {
    return mapPages(sets, function (list) {
      var i = list.findIndex(function (p) { return p.id === pageId; });
      return i < 0 ? list : list.slice(0, i + 1).concat(pages, list.slice(i + 1));
    });
  }

  /* Start a new set at each page in `starts` (Map of page id → name, or null
     for an automatic name). A page that already starts a set only renames it. */
  function cutAt(sets, starts, newId) {
    var used = new Set(sets.map(function (s) { return s.name; })), out = [];
    sets.forEach(function (s) {
      var cur = withPages(s, []);
      out.push(cur);
      s.pages.forEach(function (p, i) {
        if (starts.has(p.id)) {
          var name = starts.get(p.id);
          if (i > 0) { cur = { id: newId(), name: uniqueName(name || s.name, used), pages: [] }; out.push(cur); }
          else if (name && name !== s.name) cur.name = uniqueName(name, used);
          used.add(cur.name);
        }
        cur.pages.push(p);
      });
    });
    return out;
  }

  function joinPrevious(sets, id) {
    var out = [];
    sets.forEach(function (s) {
      if (s.id === id && out.length) out.push(withPages(out[out.length - 1], out.pop().pages.concat(s.pages)));
      else out.push(s);
    });
    return out;
  }

  /* The chosen pages swap places among themselves, last to first. */
  function reversePages(sets, ids) {
    var back = flat(sets).filter(function (p) { return ids.has(p.id); });
    return mapPages(sets, function (list) { return list.map(function (p) { return ids.has(p.id) ? back.pop() : p; }); });
  }

  /* Fronts 1,3,5 + backs 2,4,6 → 1…6. A stack turned over and scanned has its
     backs last to first. Leftover pages of the longer pile go to the end. */
  function interleave(fronts, backs, backsReversed) {
    var b = backsReversed ? backs.slice().reverse() : backs, out = [];
    for (var i = 0; i < Math.max(fronts.length, b.length); i++) {
      if (fronts[i]) out.push(fronts[i]);
      if (b[i]) out.push(b[i]);
    }
    return out;
  }

  function everyN(pages, n) {
    return pages.filter(function (p, i) { return i > 0 && i % n === 0; }).map(function (p) { return p.id; });
  }

  /* Pages that start a new set because the phrase is on them. textOf(page) →
     text. With `skipSame`, a page whose found line equals the last one found is
     a continuation: a contract number in every page header cuts once. */
  function textStarts(pages, textOf, query, ignoreTones, skipSame) {
    var starts = new Map(), last = null;
    pages.forEach(function (p) {
      var text = textOf(p), m = findAll(text, query, ignoreTones)[0];
      if (!m) return;
      var end = text.indexOf('\n', m[1]);
      // The phrase as typed: the PDF's own copy may lack marks.
      var label = readable(query.trim() + text.slice(m[1], end < 0 ? undefined : end)).replace(/\s+/g, ' ').trim().slice(0, 60);
      var key = normalize(label, { strip: true }).s;
      if (skipSame && key === last) return;
      last = key;
      starts.set(p.id, label);
    });
    return starts;
  }

  var collator = new Intl.Collator('th', { numeric: true, sensitivity: 'base' });
  function compareNames(a, b) { return collator.compare(toArabic(a), toArabic(b)); }

  function safeName(s) {
    return s.replace(/\.pdf$/i, '').replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'เอกสาร';
  }

  // ── ZIP (stored, UTF-8 names) ───────────────────────────
  var CRC = null;
  function crc32(u8) {
    if (!CRC) {
      CRC = new Uint32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        CRC[n] = c >>> 0;
      }
    }
    var r = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) r = CRC[(r ^ u8[i]) & 255] ^ (r >>> 8);
    return (r ^ 0xFFFFFFFF) >>> 0;
  }

  function zip(files) {
    var enc = new TextEncoder(), parts = [], central = [], offset = 0, centralSize = 0;
    files.forEach(function (f) {
      var name = enc.encode(f.name), crc = crc32(f.bytes);
      function header(isCentral) {
        var v = new DataView(new ArrayBuffer(isCentral ? 46 : 30)), o = isCentral ? 2 : 0;
        v.setUint32(0, isCentral ? 0x02014b50 : 0x04034b50, true);
        if (isCentral) v.setUint16(4, 20, true);
        v.setUint16(4 + o, 20, true);
        v.setUint16(6 + o, 0x0800, true);
        v.setUint16(12 + o, 0x0021, true);               // 1 Jan 1980
        v.setUint32(14 + o, crc, true);
        v.setUint32(18 + o, f.bytes.length, true);
        v.setUint32(22 + o, f.bytes.length, true);
        v.setUint16(26 + o, name.length, true);
        if (isCentral) v.setUint32(42, offset, true);
        return new Uint8Array(v.buffer);
      }
      central.push(header(true), name);
      centralSize += 46 + name.length;
      parts.push(header(false), name, f.bytes);
      offset += 30 + name.length + f.bytes.length;
    });
    var e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
    e.setUint32(12, centralSize, true); e.setUint32(16, offset, true);
    return new Blob(parts.concat(central, [new Uint8Array(e.buffer)]), { type: 'application/zip' });
  }

  // ── PDF writing ─────────────────────────────────────────
  /* `readFile(fileId)` → Promise<{name, bytes, numPages}>. The writer caches each
     parsed source, so a split into many files parses it once.
     build(pages, highlights, extra) → {bytes, droppedLinks, inPlace}
       pages:      [{file, idx, rot} | {file: null, w, h, rot}]
       highlights: [{file, idx, color: [r,g,b], quads: [[x1,y1,…x4,y4]]}]
                   corners in PDF space, order TL TR BL BR.
       extra:      {bookmarks: [{title, at}],       at = index into pages
                    contents: [{png, w, h, links: [{rect, at}]}]}  goes first */
  function createWriter(L, readFile) {
    var N = L.PDFName.of, cache = {};

    async function parse(id) {
      var f = await readFile(id), doc;
      try { doc = await L.PDFDocument.load(f.bytes, { updateMetadata: false }); }
      catch (e) { throw new Error('อ่าน \u201C' + f.name + '\u201D เพื่อบันทึกไม่ได้: ' + e.message); }
      if (doc.getPageCount() !== f.numPages) {
        throw new Error('\u201C' + f.name + '\u201D เสียหาย จำนวนหน้าที่นับได้ตอนบันทึกไม่ตรงกับตอนเปิด');
      }
      return doc;
    }

    function namedDests(doc) {
      var found = {}, cat = doc.catalog;
      function put(key, v) {
        v = doc.context.lookup(v);
        if (v instanceof L.PDFDict) v = v.lookup(N('D'));
        if (v instanceof L.PDFArray) found[key] = v;
      }
      function walk(node, depth) {
        if (!(node instanceof L.PDFDict) || depth > 40) return;
        var names = node.lookup(N('Names')), kids = node.lookup(N('Kids')), i;
        if (names instanceof L.PDFArray) {
          for (i = 0; i + 1 < names.size(); i += 2) put(destKey(names.lookup(i)), names.get(i + 1));
        }
        if (kids instanceof L.PDFArray) for (i = 0; i < kids.size(); i++) walk(kids.lookup(i), depth + 1);
      }
      var old = cat.lookup(N('Dests')), tree = cat.lookup(N('Names'));
      if (old instanceof L.PDFDict) old.entries().forEach(function (e) { put(destKey(e[0]), e[1]); });
      if (tree instanceof L.PDFDict) walk(tree.lookup(N('Dests')), 0);
      return found;
    }
    function destKey(o) { return o && o.decodeText ? o.decodeText() : String(o); }

    /* Copying a page follows every reference it holds. A link, form field or
       comment can point at ANOTHER page, which would then be carried, hidden,
       inside the extracted file. So: note the internal links, cut the other
       references, and finally empty every page object that is reached by
       reference (the pages themselves are copied from pdf-lib's own handles). */
    async function source(id) {
      if (cache[id]) return cache[id];
      var doc = await parse(id), pages = doc.getPages(), index = {}, links = [], named = null;
      pages.forEach(function (p, i) { index[p.ref.toString()] = i; });
      pages.forEach(function (p, i) {
        links[i] = [];
        p.node.delete(N('B'));
        var annots = p.node.lookup(N('Annots'));
        if (!(annots instanceof L.PDFArray)) return;
        for (var a = 0; a < annots.size(); a++) {
          var d = annots.lookup(a);
          if (!(d instanceof L.PDFDict)) continue;
          d.delete(N('P'));
          if (d.lookup(N('Subtype')) === N('Widget')) d.delete(N('Parent'));
          var act = d.lookup(N('A')), dest = d.lookup(N('Dest'));
          if (act instanceof L.PDFDict) {
            if (act.lookup(N('S')) === N('GoTo')) { dest = act.lookup(N('D')); d.delete(N('A')); }
            else act.delete(N('Next'));
          }
          if (!dest) continue;
          d.delete(N('Dest'));
          if (!(dest instanceof L.PDFArray)) {
            named = named || namedDests(doc);
            dest = named[destKey(dest)];
          }
          var target = dest && dest.size() ? index[String(dest.get(0))] : undefined;
          links[i].push({ annot: a, target: target, view: dest ? dest.asArray().slice(1).map(String) : [] });
        }
      });
      pages.forEach(function (p) { doc.context.assign(p.ref, doc.context.obj({})); });
      return (cache[id] = { doc: doc, links: links });
    }

    function viewArgs(ctx, view) {
      return view.map(function (v) {
        if (v[0] === '/') return N(v.slice(1));
        return isFinite(+v) ? L.PDFNumber.of(+v) : L.PDFNull;
      });
    }

    function addHighlight(doc, page, h) {
      var xs = [], ys = [], ops = h.color.join(' ') + ' rg /G gs\n', ctx = doc.context;
      h.quads.forEach(function (q) {
        for (var i = 0; i < 8; i += 2) { xs.push(q[i]); ys.push(q[i + 1]); }
        var f = q.map(function (n) { return n.toFixed(3); });
        ops += f[0] + ' ' + f[1] + ' m ' + f[2] + ' ' + f[3] + ' l ' + f[6] + ' ' + f[7] + ' l ' + f[4] + ' ' + f[5] + ' l h f\n';
      });
      var rect = [Math.min.apply(null, xs), Math.min.apply(null, ys), Math.max.apply(null, xs), Math.max.apply(null, ys)];
      var form = ctx.register(ctx.stream(ops, {
        Type: 'XObject', Subtype: 'Form', BBox: rect,
        Group: { S: 'Transparency' },
        Resources: { ExtGState: { G: { Type: 'ExtGState', BM: 'Multiply' } } }
      }));
      page.node.addAnnot(ctx.register(ctx.obj({
        Type: 'Annot', Subtype: 'Highlight', Rect: rect, F: 4, C: h.color,
        QuadPoints: [].concat.apply([], h.quads), AP: { N: form }
      })));
    }

    function finish(doc, page, p, highlights) {
      if (p.rot) page.setRotation(L.degrees((((page.getRotation().angle + p.rot) % 360) + 360) % 360));
      highlights.forEach(function (h) { if (h.file === p.file && h.idx === p.idx) addHighlight(doc, page, h); });
    }

    function addBookmarks(doc, items) {
      var ctx = doc.context, root = ctx.nextRef(), refs = items.map(function () { return ctx.nextRef(); });
      items.forEach(function (b, i) {
        var d = ctx.obj({ Parent: root, Dest: [b.page.ref, 'XYZ', null, null, null] });
        d.set(N('Title'), L.PDFHexString.fromText(b.title));
        if (i) d.set(N('Prev'), refs[i - 1]);
        if (refs[i + 1]) d.set(N('Next'), refs[i + 1]);
        ctx.assign(refs[i], d);
      });
      ctx.assign(root, ctx.obj({ Type: 'Outlines', First: refs[0], Last: refs[refs.length - 1], Count: refs.length }));
      doc.catalog.set(N('Outlines'), root);
      doc.catalog.set(N('PageMode'), N('UseOutlines'));
    }

    async function build(pages, highlights, extra) {
      var bookmarks = (extra && extra.bookmarks) || [], contents = (extra && extra.contents) || [];
      // One whole file in its own order: edit it in place, so its bookmarks,
      // links and form fields all survive.
      var first = pages[0] && pages[0].file;
      if (first && !contents.length && bookmarks.length < 2 && pages.every(function (p, i) { return p.file === first && p.idx === i; })) {
        var info = await readFile(first);
        if (info.numPages === pages.length) {
          var whole = await parse(first);
          whole.getPages().forEach(function (pg, i) { finish(whole, pg, pages[i], highlights); });
          return { bytes: await whole.save({ updateFieldAppearances: false }), droppedLinks: 0, inPlace: true };
        }
      }
      var out = await L.PDFDocument.create(), groups = {}, i, dropped = 0;
      pages.forEach(function (p, at) { if (p.file) (groups[p.file] = groups[p.file] || []).push({ idx: p.idx, at: at }); });
      var made = [];
      for (var id of Object.keys(groups)) {
        var src = await source(id), byIdx = {};
        var copies = await out.copyPages(src.doc, groups[id].map(function (g) { return g.idx; }));
        copies.forEach(function (c, k) { made[groups[id][k].at] = c; byIdx[groups[id][k].idx] = byIdx[groups[id][k].idx] || c; });
        copies.forEach(function (c, k) {
          var links = src.links[groups[id][k].idx];
          if (!links.length) return;
          var annots = c.node.lookup(N('Annots'));
          links.forEach(function (l) {
            var to = byIdx[l.target];
            if (!to) { dropped++; return; }
            annots.lookup(l.annot).set(N('Dest'), out.context.obj([to.ref].concat(viewArgs(out.context, l.view))));
          });
        });
      }
      var sheets = [], placed = [];
      for (i = 0; i < contents.length; i++) {
        var sheet = out.addPage([contents[i].w, contents[i].h]);
        sheet.drawImage(await out.embedPng(contents[i].png), { x: 0, y: 0, width: contents[i].w, height: contents[i].h });
        sheets.push(sheet);
      }
      for (i = 0; i < pages.length; i++) {
        var page = made[i] ? out.addPage(made[i]) : out.addPage([pages[i].w, pages[i].h]);
        // A page used twice shares its annotation list; give each its own.
        var own = made[i] && page.node.lookup(N('Annots'));
        if (own instanceof L.PDFArray) page.node.set(N('Annots'), out.context.obj(own.asArray().slice()));
        finish(out, page, pages[i], highlights);
        placed.push(page);
      }
      contents.forEach(function (c, k) {
        c.links.forEach(function (l) {
          sheets[k].node.addAnnot(out.context.register(out.context.obj({
            Type: 'Annot', Subtype: 'Link', Rect: l.rect, Border: [0, 0, 0], Dest: [placed[l.at].ref, 'XYZ', null, null, null]
          })));
        });
      });
      if (bookmarks.length) addBookmarks(out, bookmarks.map(function (b) { return { title: b.title, page: placed[b.at] }; }));
      return { bytes: await out.save({ updateFieldAppearances: false }), droppedLinks: dropped, inPlace: false };
    }

    return { build: build };
  }

  return {
    normalize: normalize, findAll: findAll, readable: readable, textQuality: textQuality,
    parseRanges: parseRanges, formatRanges: formatRanges,
    flat: flat, mapPages: mapPages, uniqueName: uniqueName, movePages: movePages, insertAfter: insertAfter,
    cutAt: cutAt, joinPrevious: joinPrevious, reversePages: reversePages, interleave: interleave,
    everyN: everyN, textStarts: textStarts, compareNames: compareNames,
    safeName: safeName, crc32: crc32, zip: zip, createWriter: createWriter
  };
})();
