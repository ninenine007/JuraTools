import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const dir = new URL('../utilities/_build/pdf-organizer/', import.meta.url);
const read = (n) => fs.readFileSync(new URL(n, dir), 'utf8');
const html = fs.readFileSync(new URL('../utilities/pdf-organizer.html', import.meta.url), 'utf8');
vm.runInThisContext(read('vendor/pdf-lib.min.js'));
vm.runInThisContext(read('engine.js'));
const E = globalThis.PdfOrganizer, L = globalThis.PDFLib;
const plain = (x) => JSON.parse(JSON.stringify(x));
const found = (text, q, tones) => plain(E.findAll(text, q, tones)).map(([a, b]) => text.slice(a, b));

test('the built page is current, and the browser is told to block all network access', () => {
  assert.ok(html.includes(read('engine.js').trim()) && html.includes(read('app.js').trim()), 're-run assemble.py');
  assert.match(html, /Content-Security-Policy" content="default-src 'none'/);
  assert.doesNotMatch(html, /<(?:script|link|img)[^>]+(?:src|href)="https?:/);
  assert.doesNotMatch(read('app.js'), /\bfetch\(|XMLHttpRequest|localStorage/);
});

test('Thai search ignores stray spaces, digit style, mark order and sara am spelling', () => {
  assert.deepEqual(found('ตาม มาต รา ๑๑๗๕ แห่ง', 'มาตรา 1175'), ['มาต รา ๑๑๗๕']);
  assert.deepEqual(found('พ.ศ. ๒๕๖๗', 'พ.ศ.2567'), ['พ.ศ. ๒๕๖๗']);
  assert.equal(found('น\u0E49\u0E4D\u0E32', 'น้ำ').length, 1);
  assert.equal(found('น\u0E4D\u0E49\u0E32', 'น้ำ').length, 1);
  assert.equal(found('เเละ', 'และ').length, 1);
  assert.equal(found('ท\uF702\uF70A', 'ที่').length, 1);
});

test('tone marks count unless the switch is on', () => {
  assert.equal(found('หุนส่วน', 'หุ้นส่วน').length, 0);
  assert.deepEqual(found('หุนส่วน', 'หุ้นส่วน', true), ['หุนส่วน']);
});

test('English keeps word spacing but crosses line breaks, case and curly quotes', () => {
  assert.deepEqual(found('the Share\nTransfer of', 'share transfer'), ['Share\nTransfer']);
  assert.equal(found('therapist', 'the rapist').length, 0);
  assert.equal(found('Seller’s', "seller's").length, 1);
  assert.equal(found('aaaa', 'aa').length, 2);
  assert.equal(found('abc', '   ').length, 0);
});

test('scans and wrongly encoded Thai are recognised', () => {
  assert.equal(E.textQuality(' \n 1 '), 'none');
  assert.equal(E.textQuality('ºÃÔÉÑ· ¨Ó¡Ñ´ ÁËÒª¹'), 'garbled');
  assert.equal(E.textQuality('บริษัท จำกัด (มหาชน)'), 'ok');
});

test('page ranges: open ends and Thai digits work, bad input is refused', () => {
  assert.deepEqual(plain(E.parseRanges('1-3, ๕, 8-', 9)), [[1, 2, 3], [5], [8, 9]]);
  for (const bad of ['', 'x', '0', '3-1', '10', '2-99']) assert.throws(() => E.parseRanges(bad, 9));
  assert.equal(E.formatRanges([1, 2, 3, 5]), '1–3, 5');
});

test('moving pages, also when the drop target is itself moving', () => {
  const p = 'abcde'.split('').map((id) => ({ id }));
  const go = (ids, before) => E.movePages(p, new Set(ids), before).map((x) => x.id).join('');
  assert.equal(go(['a', 'c'], 'e'), 'bdace');
  assert.equal(go(['e'], 'a'), 'eabcd');
  assert.equal(go(['a'], null), 'bcdea');
  assert.equal(go(['b', 'c'], 'c'), 'abcde');
});

// ── PDF writing ─────────────────────────────────────────────
// Three pages; page n shows SECRETn. Page 1 links to 2 (direct), 3 (named). One
// field has a widget on pages 1 and 3.
async function sample() {
  const N = L.PDFName.of, doc = await L.PDFDocument.create(), c = doc.context;
  const pages = [1, 2, 3].map((n) => { const p = doc.addPage([300, 400 + n]); p.drawText('SECRET' + n); return p; });
  const link = (extra) => c.register(c.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9], P: pages[0].ref, ...extra }));
  pages[0].node.addAnnot(link({ Dest: [pages[1].ref, 'XYZ', 0, 100, null] }));
  pages[0].node.addAnnot(link({ A: { S: 'GoTo', D: L.PDFString.of('third') } }));
  doc.catalog.set(N('Names'), c.obj({ Dests: { Names: [L.PDFString.of('third'), [pages[2].ref, 'Fit']] } }));
  const f = doc.getForm().createTextField('who'); f.setText('Somchai');
  f.addToPage(pages[0]); f.addToPage(pages[2]);
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}
const bytes = await sample();
const writer = () => E.createWriter(L, async () => ({ name: 'x.pdf', bytes, numPages: 3 }));
const pg = (idx, rot = 0) => ({ file: 'f', idx, rot });
// Every decoded stream in the file, reachable or not.
async function allText(out) {
  const doc = await L.PDFDocument.load(out, { updateMetadata: false });
  let t = '';
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (o instanceof L.PDFRawStream) { try { t += Buffer.from(L.decodePDFRawStream(o).decode()).toString('latin1'); } catch { /* image */ } }
  }
  return t.replace(/<([0-9A-F]+)>/g, (_, h) => Buffer.from(h, 'hex').toString('latin1'));
}

test('an extracted page carries nothing from the pages it linked to', async () => {
  const r = await writer().build([pg(0)], []);
  const t = await allText(r.bytes);
  assert.match(t, /SECRET1/);
  assert.doesNotMatch(t, /SECRET[23]/);
  assert.equal(r.droppedLinks, 2);
});

test('internal links follow their pages into the new order', async () => {
  const r = await writer().build([pg(2), pg(0), pg(1)], []);
  assert.equal(r.droppedLinks, 0);
  const doc = await L.PDFDocument.load(r.bytes), ps = doc.getPages();
  assert.deepEqual(ps.map((p) => p.getHeight()), [403, 401, 402]);
  const an = ps[1].node.Annots(), to = (i) => an.lookup(i).lookup(L.PDFName.of('Dest')).get(0).toString();
  assert.equal(to(0), ps[2].ref.toString());
  assert.equal(to(1), ps[0].ref.toString());
  const leaves = doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof L.PDFPageLeaf);
  assert.equal(leaves.length, 3, 'no hidden duplicate pages');
});

test('one writer builds many files; blanks and rotation are applied', async () => {
  const w = writer();
  for (const i of [0, 1, 2]) {
    const t = await allText((await w.build([pg(i)], [])).bytes);
    assert.deepEqual([...new Set(t.match(/SECRET\d/g))], ['SECRET' + (i + 1)]);
  }
  const doc = await L.PDFDocument.load((await w.build([pg(1, 270), { file: null, w: 100, h: 50, rot: 0 }], [])).bytes);
  assert.equal(doc.getPage(0).getRotation().angle, 270);
  assert.deepEqual(plain(doc.getPage(1).getSize()), { width: 100, height: 50 });
});

test('a whole file in its own order is edited in place: form fields survive, highlights are real annotations', async () => {
  const quads = [[10, 30, 60, 30, 10, 20, 60, 20]];
  const r = await writer().build([pg(0), pg(1), pg(2)], [{ file: 'f', idx: 1, color: [1, 0.9, 0.4], quads }]);
  assert.ok(r.inPlace);
  const doc = await L.PDFDocument.load(r.bytes);
  assert.equal(doc.getForm().getTextField('who').getText(), 'Somchai');
  const a = doc.getPage(1).node.Annots().lookup(0);
  assert.equal(String(a.lookup(L.PDFName.of('Subtype'))), '/Highlight');
  assert.deepEqual(plain(a.lookup(L.PDFName.of('Rect')).asArray().map((x) => x.asNumber())), [10, 20, 60, 30]);
});

test('the zip has the right checksum and size', async () => {
  assert.equal(E.crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
  const z = Buffer.from(await E.zip([{ name: 'ก.pdf', bytes: new Uint8Array([1, 2]) }]).arrayBuffer());
  assert.equal(z.readUInt32LE(z.length - 22), 0x06054b50);
  assert.equal(z.readUInt32LE(z.readUInt32LE(z.length - 6)), 0x02014b50);
});
