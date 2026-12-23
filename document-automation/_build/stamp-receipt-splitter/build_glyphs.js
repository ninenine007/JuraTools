/* Averages the receipt printer's digits 0–9 into glyphs.json.

   node build_glyphs.js <folder outside the repo> [--holdout <page number>]

   The folder holds real scans, so it never comes into the repo: pages as raw
   300 dpi RGBA plus truth.json —
     [{ "file": "p1.rgba", "width": 4949, "height": 3496,
        "at": [{ "x": 4400, "y": 1177, "doc": "01234567-25690101-1-01-000001", "receipt": "000001" }, …] }]
   What comes out is ten 18×40 averages of a printer font; no receipt can be
   read back from it. --holdout reads one page with
   glyphs made from the other pages, and writes nothing.                        */
'use strict';
const fs = require('fs'), path = require('path'), E = require('./receipt-engine.js');
const dir = process.argv[2], N = E.CELL_W * E.CELL_H;
const pages = JSON.parse(fs.readFileSync(path.join(dir, 'truth.json'), 'utf8'));

function raw(ink, w, x, y) { const v = new Float32Array(N); for (let r = 0; r < E.CELL_H; r++) for (let c = 0; c < E.CELL_W; c++) {
  const p = (y + r) * w + x + c; v[r * E.CELL_W + c] = (ink[p] * 4 + (ink[p - 1] + ink[p + 1] + ink[p - w] + ink[p + w]) * 2 + ink[p - w - 1] + ink[p - w + 1] + ink[p + w - 1] + ink[p + w + 1]) / 16; } return v; }
function corr(a, b) { let ma = 0, mb = 0; for (let i = 0; i < N; i++) { ma += a[i]; mb += b[i]; } ma /= N; mb /= N; let s = 0, x = 0, y = 0;
  for (let i = 0; i < N; i++) { s += (a[i] - ma) * (b[i] - mb); x += (a[i] - ma) ** 2; y += (b[i] - mb) ** 2; } return s / Math.sqrt(x * y || 1); }

// every located document number on every page, matched to the nearest truth entry
function lines(pg) {
  const img = { width: pg.width, height: pg.height, data: fs.readFileSync(path.join(dir, pg.file)) };
  return E._.inkBlocks(img).filter(b => Math.min(b.w, b.h) >= 45).map(b => {
    const side = Math.round((Math.max(b.w, b.h) + 8) * E.MM), s = E._.skew(img, b); let best = null;
    for (const q of [0, 180, 90, 270]) { const ink = E._.patch(img, b.cx, b.cy, s + q, side, side, 'ink'), l = E._.locateDoc(ink, side, side)[0]; if (l && (!best || l.s > best.s)) best = { ...l, ink, side, cx: b.cx, cy: b.cy }; }
    const t = pg.at.map(a => ({ a, d: Math.hypot(a.x - b.cx, a.y - b.cy) })).sort((x, y) => x.d - y.d)[0].a;
    return { ...best, doc: t.doc };
  });
}
function average(ls) {
  let g = null;
  for (let it = 0; it < 5; it++) {
    const acc = Array.from({ length: 10 }, () => ({ v: new Float32Array(N), n: 0 }));
    ls.forEach(l => {
      let bx = l.x, by = l.y;
      if (g) { let bs = -9; for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { let s = 0; for (let i = 0; i < E.DOC_LEN; i += 3) { const ch = l.doc[i]; if (ch !== '-') s += corr(raw(l.ink, l.side, l.x + dx + i * E.CELL_W, l.y + dy), g[ch]); } if (s > bs) { bs = s; bx = l.x + dx; by = l.y + dy; } } }
      for (let i = 0; i < E.DOC_LEN; i++) { const ch = l.doc[i]; if (ch === '-') continue; const v = raw(l.ink, l.side, bx + i * E.CELL_W, by), a = acc[ch]; a.n++; for (let k = 0; k < N; k++) a.v[k] += v[k]; }
    });
    g = acc.map(a => a.v.map(x => x / Math.max(1, a.n))); g.counts = acc.map(a => a.n);
  }
  return g;
}
const pack = g => { const b = Buffer.alloc(10 * N); g.forEach((v, k) => v.forEach((x, i) => { b[k * N + i] = Math.round(Math.min(1, x) * 255); })); return b.toString('base64'); };

const hold = process.argv.indexOf('--holdout') > 0 ? +process.argv[process.argv.indexOf('--holdout') + 1] - 1 : -1;
const all = pages.map((p, i) => i === hold ? [] : lines(p));
if (hold >= 0) {
  let ok = 0, okr = 0, n = 0;
  [pages[hold]].forEach(pg => {
    const g = E.unpack(pack(average(all.flat())));
    const img = { width: pg.width, height: pg.height, data: fs.readFileSync(path.join(dir, pg.file)) }, t0 = Date.now(), f = E.find(img, g);
    f.receipts.forEach(r => { const t = pg.at.map(a => ({ a, d: Math.hypot(a.x - r.cx, a.y - r.cy) })).sort((x, y) => x.d - y.d)[0].a; n++; ok += r.doc === t.doc; okr += r.receipt === t.receipt;
      console.log(pg.file, r.doc === t.doc ? 'ok ' : 'BAD', r.doc, r.docSure, r.docScore && r.docScore.toFixed(3), '|', r.receipt === t.receipt ? 'ok ' : 'BAD', r.receipt, r.receiptSure, '|', r.deg.toFixed(1), (r.w / E.MM).toFixed(1), (r.h / E.MM).toFixed(1), r.edgeSure ? '' : 'edge guessed'); });
    console.log('  ', f.receipts.length, 'receipts, skipped', f.skipped, (Date.now() - t0) + ' ms');
  });
  console.log(`document numbers ${ok}/${n}, receipt numbers ${okr}/${n} (glyphs from the other pages)`);
} else {
  const g = average(all.flat()); console.log('samples per digit', g.counts);
  fs.writeFileSync(path.join(__dirname, 'glyphs.json'), JSON.stringify({ w: E.CELL_W, h: E.CELL_H, b64: pack(g) }) + '\n');
}
