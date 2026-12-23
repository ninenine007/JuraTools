/* node --test test/engine.test.js — invented numbers on a drawn page; no real receipt. */
'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), path = require('path');
const E = require('../receipt-engine.js');
const B64 = require('../glyphs.json').b64, G = E.unpack(B64), RAW = Buffer.from(B64, 'base64');
const W = 2480, H = 3508, PW = 820, PH = 1857;

function blank(w = W, h = H) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(255) }; }
// A receipt drawn upright: yellow lines edge to edge, lines of print, the two numbers in the printer's own digits.
function receipt(doc, rec, yellow = true) {
  const r = blank(PW, PH), px = (x, y, a, b, c) => { const i = (y * PW + x) * 4; r.data[i] = a; r.data[i + 1] = b; r.data[i + 2] = c; };
  if (yellow) for (let y = 0; y < PH; y++) if (y % 46 < 22) for (let x = 0; x < PW; x++) if ((x * 7 + y * 3) % 11 < 4) px(x, y, 240, 200, 60);
  const word = (x0, x1, y) => { for (let x = x0; x < x1; x++) for (let v = 0; v < 34; v++) if (x % 9 < 4 && v % 9 < 5) px(x, y + v, 90, 90, 95); };
  const digits = (s, x, y) => [...s].forEach((ch, i) => { for (let v = 0; v < 40; v++) for (let u = 0; u < 18; u++) {
    const ink = ch === '-' ? (v >= 18 && v < 23 && u > 2 && u < 15 ? 1 : 0) : RAW[+ch * 720 + v * 18 + u] / 255;
    if (ink > .35) px(x + i * 18 + u, y + v, 95, 95, 100); } });
  const top = 1026;                                   // the document number's line
  word(260, 610, top - 540); word(260, 640, top - 480); word(70, 790, top - 420); word(70, 780, top - 360);
  digits(rec, 289, top - 277); word(70, 270, top - 277); word(520, 790, top - 277);
  word(70, 600, top - 220); word(70, 700, top - 165); word(70, 520, top - 110); word(70, 300, top - 55); word(560, 790, top - 55);
  digits(doc, 267, top); word(70, 230, top + 62); word(420, 790, top + 120); word(240, 790, top + 180); word(70, 430, top + 240); word(70, 790, top + 300);
  return r;
}
function place(page, r, cx, cy, deg) {                // deg: how far the receipt must be turned to be upright
  const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), R = Math.hypot(r.width, r.height) / 2 | 0;
  for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) {
    const u = Math.floor(x * c - y * s + r.width / 2), v = Math.floor(x * s + y * c + r.height / 2), X = cx + x, Y = cy + y;
    if (u < 0 || v < 0 || u >= r.width || v >= r.height || X < 0 || Y < 0 || X >= page.width || Y >= page.height) continue;
    const i = (v * r.width + u) * 4, j = (Y * page.width + X) * 4; for (let k = 0; k < 3; k++) page.data[j + k] = r.data[i + k];
  }
}
const D = n => '01234567-25690930-1-02-' + String(n).padStart(6, '0');

test('receipts lying four ways round are found, read and put upright', () => {
  const p = blank(4200, 3000);
  place(p, receipt(D(48), '000123'), 500, 1000, 1.5); place(p, receipt(D(690), '004578'), 1340, 1000, 180);
  place(p, receipt(D(7), '903216'), 2800, 500, 90); place(p, receipt(D(135), '000789'), 2800, 1500, 268.5);
  const f = E.find(p, G);
  assert.equal(f.receipts.length, 4); assert.equal(f.skipped, 0);
  assert.deepEqual(f.receipts.map(r => [r.doc, r.receipt]).sort(), [[D(7), '903216'], [D(48), '000123'], [D(135), '000789'], [D(690), '004578']]);
  f.receipts.forEach(r => {
    assert.ok(r.docSure && r.receiptSure && r.edgeSure);
    const want = { 48: [500, 1000, 1.5], 690: [1340, 1000, 180], 7: [2800, 500, 90], 135: [2800, 1500, 268.5] }[+r.doc.slice(-6)];
    assert.ok(Math.hypot(r.cx - want[0], r.cy - want[1]) < 30, `${r.doc} centre ${r.cx},${r.cy}`);
    assert.ok(Math.abs((r.deg - want[2] + 540) % 360 - 180) < .6, `${r.doc} angle ${r.deg}`);
  });
});

test('a grey scan is still read, and its edges are marked as a guess', () => {
  const p = blank(1200, 2200); place(p, receipt(D(12), '000345', false), 600, 1100, 0);
  const r = E.find(p, G).receipts[0];
  assert.equal(r.doc, D(12)); assert.equal(r.edgeSure, false);
});

test('a blank page finds nothing; other print is counted, not dropped silently', () => {
  assert.deepEqual(E.find(blank(1000, 1000), G), { receipts: [], skipped: 0 });
  const p = blank(1500, 1000); for (let y = 300; y < 500; y++) for (let x = 200; x < 900; x++) if ((x + y) % 5 < 2) p.data.fill(60, (y * 1500 + x) * 4, (y * 1500 + x) * 4 + 3);
  assert.deepEqual(E.find(p, G), { receipts: [], skipped: 1 });
});

test('a document number must hold a real Buddhist Era date', () => {
  assert.deepEqual(E.checkDoc(D(5)), { office: '01234567', date: '2026-09-30', machine: '02', run: '000005' });
  ['01234567-25690931-1-02-000005', '01234567-25691301-1-02-000005', '01234567-20260930-1-02-000005', '0123456-25690930-1-02-000005', ''].forEach(s => assert.equal(E.checkDoc(s), null, s));
});
