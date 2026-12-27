import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const at = (p) => new URL('../' + p, import.meta.url);
const dir = 'document-automation/_build/scan-cropper/';
const html = fs.readFileSync(at('document-automation/scan-cropper.html'), 'utf8');
const page = fs.readFileSync(at(dir + 'page.js'), 'utf8');
const E = createRequire(import.meta.url)(at(dir + 'scan-engine.js').pathname);

// A drawn page, w × h mm. Pieces: { cx, cy, w, h, deg, rgb, lines } in mm; `lines` prints rows on white.
function scan(w, h, bg, pieces) {
  const ground = Array.isArray(bg) ? bg : [bg, bg, bg], W = w * E.PX, H = h * E.PX, data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let c = ground;
    for (const p of pieces) {
      const a = (p.deg || 0) * Math.PI / 180, dx = (x + .5) / E.PX - p.cx, dy = (y + .5) / E.PX - p.cy;
      const u = dx * Math.cos(a) + dy * Math.sin(a) + p.w / 2, v = -dx * Math.sin(a) + dy * Math.cos(a) + p.h / 2;
      if (u >= 0 && v >= 0 && u < p.w && v < p.h) c = p.lines && v % 3 > 1.6 && v < p.h - 1.6 ? (p.on ? [p.on, p.on, p.on] : ground) : p.rgb;
    }
    data.set([...c, 255], (y * W + x) * 4);
  }
  return { width: W, height: H, data };
}
const near = (q, p, tol = 1) => {
  const s = E.size(q), c = E.centre(q), deg = Math.atan2(q[1][1] - q[0][1], q[1][0] - q[0][0]) * 180 / Math.PI;
  assert.ok(Math.abs(s[0] - p.w) < tol && Math.abs(s[1] - p.h) < tol, `size ${s} for ${p.w} × ${p.h}`);
  assert.ok(Math.hypot(c[0] - p.cx, c[1] - p.cy) < tol, `centre ${c}`);
  assert.ok(Math.abs(deg - (p.deg || 0)) < .6, `angle ${deg}`);
};

test('tilted pieces are found lid up and lid down, in reading order', () => {
  const p = [{ cx: 60, cy: 45, w: 85.6, h: 54, deg: 6, rgb: [190, 210, 225] }, { cx: 160, cy: 50, w: 50, h: 70, deg: -9, rgb: [200, 90, 60] }, { cx: 90, cy: 140, w: 120, h: 60, deg: 0, rgb: [120, 160, 90] }];
  for (const bg of [8, 253]) {
    const r = E.find(scan(210, 200, bg, p));
    assert.equal(r.dark, bg === 8); assert.equal(r.quads.length, 3);
    r.quads.forEach((q, i) => near(q, p[i]));
    assert.deepEqual(r.quads.map(E.isCard), [true, false, false]);
  }
});

test('a sheet of coloured paper laid over the pieces is background too', () => {
  const p = [{ cx: 60, cy: 45, w: 85.6, h: 54, deg: 6, rgb: [245, 245, 245] }, { cx: 150, cy: 60, w: 60, h: 80, deg: -3, rgb: [45, 55, 55] }];
  const r = E.find(scan(210, 120, [60, 72, 120], p));
  assert.equal(r.kind, 'colour'); assert.equal(r.quads.length, 2); r.quads.forEach((q, i) => near(q, p[i]));
});

test('white paper on a white lid is found by the hairline of shadow round it', () => {
  const edge = { cx: 70, cy: 60, w: 90, h: 55, deg: 2, rgb: [238, 240, 240] }, paper = { ...edge, w: 89.2, h: 54.2, rgb: [253, 253, 253] };
  const print = { ...edge, cx: 60, cy: 62, w: 40, h: 20, rgb: [40, 40, 40], lines: true };
  const r = E.find(scan(150, 120, 253, [edge, paper, print]));
  assert.equal(r.quads.length, 1); near(r.quads[0], edge, 1.5);
});

test('a sheet barely darker than the lid is found by its size', () => {
  const paper = { cx: 105, cy: 125, w: 148, h: 210, deg: 1, rgb: [250, 250, 250] };
  const rows = [70, 110, 150].map((cy) => ({ cx: 105, cy, w: 100, h: 24, deg: 1, rgb: [60, 60, 60], lines: true, on: 250 }));
  const r = E.find(scan(210, 250, 253, [paper, ...rows]));
  assert.equal(r.quads.length, 1); near(r.quads[0], paper, 1.5);
});

test('a lid half open: light fading across the glass is not a piece', () => {
  const p = { cx: 80, cy: 60, w: 90, h: 55, deg: -2, rgb: [240, 240, 240] }, im = scan(160, 120, 8, [p]);
  for (let y = 0; y < im.height; y++) for (let x = 0; x < im.width; x++) {
    const i = (y * im.width + x) * 4; if (im.data[i] === 8) im.data[i] = im.data[i + 1] = im.data[i + 2] = 8 + 130 * y / im.height;
  }
  const r = E.find(im); assert.equal(r.quads.length, 1); near(r.quads[0], p);
});

// White as the lid, so all that shows is a dark line down the right side of each sheet.
const lone = (x, y, h) => ({ cx: x, cy: y + h / 2, w: .6, h, rgb: [215, 215, 215] });
const words = (cx, cy, w, h) => ({ cx, cy, w, h, rgb: [40, 60, 90], lines: h > 9 });

test('two sheets as white as the lid come out as two, from one edge each', () => {
  const text = [30, 60, 100].flatMap((y) => [words(50, y, 24, 3), words(95, y + 12, 16, 3), words(190, y, 30, 3), words(230, y + 14, 12, 3), words(170, y + 25, 10, 3)]);
  const r = E.find(scan(300, 200, 253, [lone(130, 15, 160), lone(262, 12, 175), ...text]));
  assert.equal(r.quads.length, 2); assert.equal(r.lone, 2);
  near(r.quads[0], { cx: 81.5, cy: 95, w: 97, h: 160 }, 4); near(r.quads[1], { cx: 211, cy: 99.5, w: 102, h: 175 }, 4);
});

test('writing with no edge at all is one block', () => {
  const r = E.find(scan(200, 150, 253, [30, 45, 60, 75].flatMap((y) => [words(60, y, 30, 11), words(100, y, 30, 11)])));
  assert.equal(r.quads.length, 1); assert.equal(r.loose, 1);
});

test('solid pieces laid neatly in a row come apart', () => {
  const p = [35, 86.2, 137.4].map((cx) => ({ cx, cy: 50, w: 50, h: 60, rgb: [190, 60, 60] }));
  for (const bg of [8, 253]) { const r = E.find(scan(175, 100, bg, p)); assert.equal(r.quads.length, 3); r.quads.forEach((q, i) => near(q, p[i])); }
});

test('two printed slips 1 mm apart are cut, and rows of print are not', () => {
  const a = { cx: 45, cy: 70, w: 60, h: 100, rgb: [210, 180, 60], lines: true }, b = { ...a, cx: 106, cy: 85 };
  const r = E.find(scan(180, 160, 253, [a, b]));
  assert.equal(r.quads.length, 2); near(r.quads[0], a, 2); near(r.quads[1], b, 2);
});

test('an empty page has no pieces', () => {
  for (const bg of [8, 253]) assert.equal(E.find(scan(100, 100, bg, [])).quads.length, 0);
});

test('a hand-drawn box closes on what is inside, and is kept when that is little', () => {
  const p = { cx: 50, cy: 50, w: 60, h: 50, rgb: [90, 90, 160] }, im = scan(120, 100, 253, [p]);
  near(E.snap(im, [15, 20, 85, 80]), p);
  assert.deepEqual(E.snap(im, [70, 70, 118, 98])[0], [70, 70]);
});

test('splitting gives two halves', () => {
  const im = scan(140, 80, 8, [{ cx: 35, cy: 40, w: 50, h: 50, rgb: [200, 200, 200] }, { cx: 90, cy: 40, w: 50, h: 50, rgb: [200, 200, 200] }]);
  const l = E.split(im, [[8, 12], [118, 12], [118, 68], [8, 68]]);
  assert.equal(l.length, 2); l.forEach((q) => assert.ok(Math.abs(E.size(q)[0] - 50) < 2));
});

test('warp keeps an upright piece as it is', () => {
  const im = { width: 4, height: 3, data: Uint8ClampedArray.from({ length: 48 }, (_, i) => i % 4 === 3 ? 255 : i * 5) };
  assert.deepEqual([...E.warp(im, [[0, 0], [4, 0], [4, 3], [0, 3]], 4, 3).data], [...im.data]);
});

test('the page is what its sources build', () => {
  execFileSync('python3', [at(dir + 'assemble.py').pathname, '--check']);
});

test('nothing is fetched and only settings are stored', () => {
  assert.doesNotMatch(html, /<(?:script|link|img|iframe)[^>]+(?:src|href)="https?:/i);
  assert.doesNotMatch(page, /\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|sessionStorage|indexedDB/);
  assert.deepEqual(page.match(/localStorage\.setItem\([^;]+;/g), ['localStorage.setItem(KEY, JSON.stringify(O));']);
  assert.match(page, /isEvalSupported: false/);
});

test('the script parses and every id it uses is on the page', () => {
  assert.doesNotThrow(() => new vm.Script(page));
  for (const [, id] of page.matchAll(/\$\('(\w+)'\)/g)) assert.ok(html.includes(`id="${id}"`), id);
});

test('registered on both hubs', () => {
  assert.match(fs.readFileSync(at('document-automation/index.html'), 'utf8'), /href="scan-cropper\.html"/);
  assert.match(fs.readFileSync(at('index.html'), 'utf8'), /Scan Cropper/);
});
