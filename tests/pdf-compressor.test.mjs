import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const dir = new URL('../utilities/_build/pdf-compressor/', import.meta.url);
const read = (n) => fs.readFileSync(new URL(n, dir), 'utf8');
const html = fs.readFileSync(new URL('../utilities/pdf-compressor.html', import.meta.url), 'utf8');
vm.runInThisContext(read('../pdf-organizer/vendor/pdf-lib.min.js'));
vm.runInThisContext(read('engine.js'));
const E = globalThis.PdfCompressor, L = globalThis.PDFLib;
let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

// A second, separately written G4 reader: it follows the bits, not the encoder's tables.
const src = read('engine.js'), table = (n) => src.match(new RegExp(`var ${n} = '([^']+)'`))[1].trim().split(' ');
const white = new Map(), black = new Map();
table('WHITE').forEach((c, i) => white.set(c, i)); table('BLACK').forEach((c, i) => black.set(c, i));
table('WHITE64').forEach((c, i) => white.set(c, 64 * (i + 1))); table('BLACK64').forEach((c, i) => black.set(c, 64 * (i + 1)));
src.match(/var LONG64 = '([^']+)'/)[1].trim().split(' ').forEach((c, i) => { white.set(c, 1792 + 64 * i); black.set(c, 1792 + 64 * i); });
function decodeG4(bytes, w, h) {
  let p = 0; const bit = () => (bytes[p >> 3] >> (7 - (p++ & 7))) & 1;
  const modes = { '1': 0, '011': 1, '010': -1, '000011': 2, '000010': -2, '0000011': 3, '0000010': -3, '0001': 'P', '001': 'H' };
  const word = (has) => { let s = ''; for (;;) { s += bit(); if (has(s)) return s; assert.ok(s.length < 14, 'lost the thread'); } };
  const run = (c) => { let n = 0, k; do { k = (c ? black : white).get(word((s) => (c ? black : white).has(s))); n += k; } while (k > 63); return n; };
  let ref = new Uint8Array(w); const out = [];
  for (let y = 0; y < h; y++) {
    const cur = new Uint8Array(w); let a0 = -1, c = 0;
    while (a0 < w) {
      const px = (i) => i < 0 ? 0 : ref[i];
      let b1 = a0 + 1; while (b1 < w && !(px(b1) !== px(b1 - 1) && px(b1) !== c)) b1++;
      let b2 = b1 + 1; while (b2 < w && px(b2) === px(b2 - 1)) b2++; b2 = Math.min(b2, w);
      const m = modes[word((s) => s in modes)], from = Math.max(a0, 0);
      if (m === 'P') { cur.fill(c, from, b2); a0 = b2; }
      else if (m === 'H') { const x = from + run(c), z = x + run(c ^ 1); cur.fill(c, from, x); cur.fill(c ^ 1, x, z); a0 = z; }
      else { cur.fill(c, from, b1 + m); a0 = b1 + m; c ^= 1; }
    }
    out.push(cur); ref = cur;
  }
  return out;
}

test('the built page is current, and the browser is told to block all network access', () => {
  for (const f of ['engine.js', 'worker.js', 'app.js']) assert.ok(html.includes(read(f).trim()), f + ': re-run assemble.py');
  assert.match(html, /Content-Security-Policy" content="default-src 'none'/);
  assert.doesNotMatch(html, /<(?:script|link|img)[^>]+(?:src|href)="https?:/);
  assert.doesNotMatch(read('app.js') + read('worker.js'), /\bfetch\(|XMLHttpRequest/);
});

test('Group 4 gives back every pixel, at widths that need every kind of run', () => {
  for (const w of [1, 7, 8, 64, 65, 1728, 2600, 5300]) {
    const rows = [];
    for (let y = 0; y < 25; y++) {
      let r = [], x = rnd() < .3 ? 0 : Math.floor(rnd() * w);
      if (y && rnd() < .5) { for (const v of rows[y - 1]) { const n = Math.min(w, v + Math.floor(rnd() * 7)); if (!r.length || n > r[r.length - 1]) r.push(n); } if (r.length % 2) r.pop(); }
      else while (x < w) { const e = Math.min(w, x + 1 + Math.floor(rnd() ** 4 * w)); r.push(x, e); x = e + 1 + Math.floor(rnd() ** 3 * w); }
      rows.push(r);
    }
    const want = E.fromRows(rows, w).data, got = decodeG4(E.encodeG4(rows, w), w, rows.length);
    got.forEach((line, y) => line.forEach((v, x) => { if (v !== (want[y * w + x] ? 0 : 1)) assert.fail(`width ${w}, line ${y}, pixel ${x}`); }));
  }
});

test('shrinking averages every source pixel once', () => {
  const w = 97, h = 61, data = Uint8ClampedArray.from({ length: w * h }, () => rnd() * 256), avg = (d) => d.reduce((a, b) => a + b, 0) / d.length;
  for (const [W, H] of [[64, 40], [48, 61], [33, 20], [1, 1]]) {
    const s = E.resize({ w, h, n: 1, data }, W, H);
    assert.equal(s.data.length, W * H); assert.ok(Math.abs(avg(s.data) - avg(data)) < .6, `${W}×${H}`);
  }
  const two = E.resize({ w: 4, h: 2, n: 1, data: Uint8ClampedArray.of(0, 100, 200, 200, 100, 200, 0, 0) }, 2, 1);
  assert.deepEqual([...two.data], [100, 100]);
});

test('dust goes, dots joined to a letter only by a corner stay', () => {
  const rows = [[0, 3], [3, 6], [], [10, 12], [10, 12], []];
  const d = E.despeckle(rows, 5);
  assert.equal(d.removed, 1); assert.deepEqual(d.rows, [[0, 3], [3, 6], [], [], [], []]);
});

// 150 DPI A5-ish page with lines of “type”
function sheet({ n = 3, paper = [255, 255, 255], draw = () => {} } = {}) {
  const w = 874, h = 1240, data = new Uint8ClampedArray(w * h * n);
  const px = (x, y, c) => { for (let k = 0; k < n; k++) data[(y * w + x) * n + k] = c[k]; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px(x, y, paper);
  for (let y = 120; y < 1100; y += 30) for (let x = 110; x < 760; x += 12) for (let j = 0; j < 14; j++) { px(x, y + j, [20, 20, 20]); px(x + 1, y + j, [20, 20, 20]); if (j < 2) for (let i = 0; i < 8; i++) px(x + i, y + j, [20, 20, 20]); }
  draw(px, w, h, data);
  return { w, h, n, data };
}
test('pages are sorted, leaning towards keeping colour and pale marks', () => {
  const kind = (o) => E.classify(sheet(o), 150);
  assert.equal(kind({}), 'text'); assert.equal(kind({ n: 1 }), 'text');
  assert.equal(kind({ paper: [238, 220, 175] }), 'text', 'yellowed paper is not colour');
  assert.equal(kind({ draw: (px) => { for (let a = 0; a < 6.283; a += .004) for (let t = 0; t < 4; t++) px(Math.round(600 + (70 + t) * Math.cos(a)), Math.round(900 + (70 + t) * Math.sin(a)), [200, 40, 50]); } }), 'colour', 'a red stamp');
  assert.equal(kind({ n: 1, draw: (px) => { for (let y = 400; y < 700; y++) for (let x = 250; x < 600; x++) px(x, y, [120 + (x + y) % 60]); } }), 'tone', 'a photo');
  assert.equal(kind({ n: 1, draw: (px) => { for (let y = 60; y < 64; y++) for (let x = 120; x < 700; x++) px(x, y, [185]); } }), 'faint', 'a pencil line');
  const gutter = (px, w, h, d) => { for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[y * w + x] *= 1 - .55 * Math.exp(-x / 60); };
  assert.equal(kind({ n: 1, draw: gutter }), 'text', 'the shadow by the spine');
  const rows = E.blackAndWhite(sheet({ n: 1, draw: gutter }), 150, 150).rows;
  assert.deepEqual(rows[60], [], 'and the shadow does not turn black');
  assert.equal(rows[125].length / 2, 55, 'while the type inside it survives');
});

test('the flaws of a colour scan are not taken for colour', () => {
  const kind = (draw) => E.classify(sheet({ draw }), 150), each = (f) => (px, w, h, d) => { const s = d.slice(); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) d[(y * w + x) * 3 + c] = f(s, x, y, c, w, h); };
  assert.equal(kind(each((s, x, y, c, w) => s[(y * w + Math.min(w - 1, Math.max(0, x + 1 - c))) * 3 + c])), 'text', 'channels a pixel apart');
  assert.equal(kind(each((s, x, y, c, w, h) => s[(y * w + x) * 3 + c] * (1 - [.12, .24, .42][c] * Math.exp(-Math.min(x, y, w - x, h - y) / 120)))), 'text', 'paper browned at its edges');
  assert.equal(kind(each((s, x, y, c, w) => x < 45 ? [30, 70, 140][c] : s[(y * w + x) * 3 + c])), 'text', 'a blue lid showing at the side');
  assert.equal(kind(each((s, x, y, c, w) => (x % 97 < 4 && y % 131 < 4 ? [.88, .76, .58][c] : 1) * s[(y * w + x) * 3 + c])), 'text', 'spots of age');
  assert.equal(kind((px) => { for (let y = 700; y < 703; y++) for (let x = 200; x < 420; x++) px(x, y, [210, 50, 50]); }), 'colour', 'but a thin red line is');
  assert.equal(kind((px) => { for (let y = 300; y < 600; y++) for (let x = 150; x < 700; x++) if ((x + y) % 5) px(x, y, [255, 160, 205]); }), 'colour', 'and marker is colour, not a photo');
});

test('page numbers are read as people type them', () => {
  const p = (s) => { const r = E.parsePages(s, 60); return [r.pages, r.bad]; };
  assert.deepEqual(p('3, 1-2 ,๕๙–๖๐'), [[1, 2, 3, 59, 60], []]);
  assert.deepEqual(p('5 ถึง 4 7'), [[4, 5, 7], []]);
  assert.deepEqual(p('0, 61, 58-61, x, 9'), [[9], ['0', '61', '58-61', 'x']]);
});

test('PNG row filters are undone', () => {
  assert.deepEqual([...E.unpredict(Uint8Array.of(1, 5, 1, 1, 2, 1, 1, 1, 4, 1, 0, 0), 3, 3, 1, 15)], [5, 6, 7, 6, 7, 8, 7, 7, 8]);
  assert.equal(E.unpredict(new Uint8Array(12), 3, 3, 1, 2), null);
});

test('page instructions are read past strings, comments and inline images', () => {
  const ops = [];
  E.scan(new TextEncoder().encode('q % Do\n(a \\) (Do) b) Tj <446f> Tj BI /W 1 ID \x01Do EI /Im#41 Do Q'), (op, a) => ops.push(op + (a.length && a[a.length - 1] ? a[a.length - 1] : '')));
  assert.deepEqual(ops, ['q', 'Tj', 'Tj', 'BI', 'Do/Im#41', 'Q']);
});

test('only a single full-page picture is swapped, and the open document is put back', async () => {
  const doc = await L.PDFDocument.create(), c = doc.context, N = L.PDFName.of.bind(L.PDFName);
  const pic = c.register(c.flateStream(new Uint8Array(100 * 140).fill(255), { Type: 'XObject', Subtype: 'Image', Width: 100, Height: 140, BitsPerComponent: 8, ColorSpace: 'DeviceGray' }));
  const add = (ops) => { const p = doc.addPage([500, 700]); p.node.setXObject(N('I'), pic); p.node.set(N('Contents'), c.register(c.stream(ops))); };
  add('BT 3 Tr (x) Tj ET q 500 0 0 700 0 0 cm /I Do Q'); add('q 100 0 0 140 20 20 cm /I Do Q'); add('q 500 0 0 700 0 0 cm /I Do /I Do Q'); add('0 0 9 9 re f');
  const pdf = E.openPdf(L, await L.PDFDocument.load(await doc.save())), s = [0, 1, 2, 3].map(pdf.survey);
  assert.deepEqual(s.map((x) => x.why), [undefined, 'notscan', 'layered', 'notscan']);
  assert.deepEqual([s[0].text, Math.round(s[0].dpi * 10) / 10, s[0].turn], [true, 14.4, 0]);
  const before = pdf.pixels(s[0].ref); assert.equal(before.raw.length, 14000);
  const out = E.openPdf(L, await L.PDFDocument.load(await pdf.write([{ ref: s[0].ref, type: 'g4', w: 80, h: 112, bytes: E.encodeG4(Array(112).fill([]), 80) }])));
  assert.deepEqual([out.survey(0).w, out.survey(0).text, out.pixels(out.survey(0).ref)], [80, true, { why: 'mono' }]);
  assert.equal(pdf.pixels(s[0].ref).raw.length, 14000);
});

test('the tool is registered', () => {
  const at = (n) => fs.readFileSync(new URL('../' + n, import.meta.url), 'utf8');
  assert.match(at('utilities/index.html'), /href="pdf-compressor\.html"/);
  assert.match(at('index.html'), /PDF Compressor/); assert.match(at('README.md'), /pdf-compressor/);
});
