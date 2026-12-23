// Drives utilities/pdf-organizer.html from disk (file://) in Chromium.
//   node --test tests/pdf-organizer-ui.test.mjs      SHOTS=<dir> also saves screenshots
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

const { chromium } = createRequire(import.meta.url)('playwright');
const url = new URL('../utilities/pdf-organizer.html', import.meta.url).href;
const font = fs.readFileSync(new URL('../document-automation/_build/os4/assets/NotoSansThaiLooped-Regular.ttf', import.meta.url)).toString('base64');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pdforg-'));
let browser, page, errors = [], outside = [];
const file = (n) => path.join(tmp, n);
const shot = (n) => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, n + '.png') });
const save = async (click) => {
  const [d] = await Promise.all([page.waitForEvent('download'), click()]);
  const to = file(d.suggestedFilename()); await d.saveAs(to); return to;
};
// Text and highlight count of each page of a saved PDF, read back by pdf.js.
const inspect = (p) => page.evaluate(async (b64) => {
  pdfjsLib.GlobalWorkerOptions.workerPort ||= new Worker(URL.createObjectURL(new Blob([document.getElementById('pdfWorkerSrc').textContent])));
  const pdf = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) }).promise, out = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const pg = await pdf.getPage(i);
    out.push({
      text: (await pg.getTextContent()).items.map((x) => x.str).join(''), rotate: pg.rotate,
      hl: (await pg.getAnnotations()).filter((a) => a.subtype === 'Highlight').map((a) => a.rect)
    });
  }
  return out;
}, fs.readFileSync(p).toString('base64'));

before(async () => {
  browser = await chromium.launch();
  const maker = await browser.newPage();
  const pdf = async (name, bodies) => {
    await maker.setContent(`<style>@font-face{font-family:T;src:url(data:font/ttf;base64,${font})}body{font:20px T;margin:0}section{break-after:page;padding:40px}section:last-child{break-after:auto}</style>` + bodies.map((b) => `<section>${b}</section>`).join(''));
    await maker.evaluate(() => document.fonts.ready);
    await maker.pdf({ path: file(name), format: 'A4' });
  };
  await pdf('alpha.pdf', ['ALPHA1 ผู้ถือหุ้นตามมาตรา ๑๑๗๕ แห่งประมวลกฎหมายแพ่งและพาณิชย์', 'ALPHA2 share transfer', 'ALPHA3 น้ำท่วม มาตรา 1175']);
  await pdf('beta.pdf', ['BETA1 Share Transfer agreement', '<svg width="200" height="200"><rect width="200" height="200" fill="teal"/></svg>']);
  await maker.close();
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('request', (r) => { if (!/^(file|blob|data):/.test(r.url())) outside.push(r.url()); });
  await page.goto(url);
  await page.setInputFiles('#file', [file('alpha.pdf'), file('beta.pdf')]);
  await page.waitForFunction(() => document.querySelectorAll('.pg img').length === 5 && /^5 pages read/.test(document.getElementById('indexInfo').textContent));
});
after(async () => { await browser.close(); fs.rmSync(tmp, { recursive: true }); });

test('search finds Thai across digit styles, in every file, and names the unsearchable page', async () => {
  await page.fill('#q', 'มาตรา 1175');
  await page.waitForSelector('.hit');
  assert.equal(await page.locator('.hit').count(), 2);
  assert.match(await page.textContent('#textWarn'), /beta\.pdf, page 2: no searchable text/);
  await shot('search');
  await page.fill('#q', 'share transfer');
  await page.waitForFunction(() => /2 matches on 2 pages/.test(document.getElementById('results').textContent));
  const got = await inspect(await save(() => page.click('#saveHits')));
  assert.deepEqual(got.map((p) => p.text.slice(0, 6)), ['ALPHA2', 'BETA1 ']);
});

test('the marked match sits on the matched words', async () => {
  await page.fill('#q', 'มาตรา ๑๑๗๕');
  await page.waitForFunction(() => /ALPHA1/.test(document.getElementById('results').textContent));
  await page.locator('.snip').first().click();
  await page.waitForSelector('#vPage .match');
  await shot('viewer-match');
  const [m, row] = await page.evaluate(() => {
    const spans = [...document.querySelectorAll('.textLayer span')].filter((s) => s.textContent.trim()).map((s) => s.getBoundingClientRect());
    return [document.querySelector('.match').getBoundingClientRect(), { left: Math.min(...spans.map((r) => r.left)), right: Math.max(...spans.map((r) => r.right)) }];
  });
  const whole = row.right - row.left;
  assert.ok(m.left > row.left + whole * 0.2 && m.right < row.right - whole * 0.2 && m.width > 40, JSON.stringify([m, row]));
});

test('selected text is highlighted, listed, and written to the file; undo removes it', async () => {
  const pick = () => page.evaluate(() => {
    const spans = [...document.querySelectorAll('.textLayer span')].filter((s) => s.textContent.trim());
    getSelection().setBaseAndExtent(spans[0].firstChild, 0, spans[0].firstChild, 6);
  });
  await pick();
  await page.click('.swatch >> nth=0');
  assert.match(await page.textContent('#vHls'), /ALPHA1/);
  await shot('viewer-highlight');
  await page.click('#vClose');
  assert.equal(await page.locator('.hlcount').count(), 1);
  const out = await save(() => page.click('[data-act=saveAll]'));
  const got = await inspect(out);
  assert.equal(got.length, 5);
  assert.equal(got[0].hl.length, 1);
  const [x1, y1, x2, y2] = got[0].hl[0];
  assert.ok(x1 > 25 && x2 - x1 > 30 && x2 < 160 && y2 - y1 > 8 && y2 - y1 < 40 && y1 > 700, String(got[0].hl[0]));
  if (process.env.SHOTS) fs.copyFileSync(out, path.join(process.env.SHOTS, 'highlighted.pdf'));
  await page.click('[data-act=undo]');
  assert.equal(await page.locator('.hlcount').count(), 0);
});

test('highlighting a page that was rotated here lands on the same words', async () => {
  await page.fill('#selRange', '1'); await page.click('[data-act=none]'); await page.click('[data-act=selectRange]');
  await page.click('[data-act=cw]');
  await page.locator('[data-view="0"]').click();
  await page.waitForSelector('.textLayer span');
  await page.evaluate(() => {
    const s = [...document.querySelectorAll('.textLayer span')].find((s) => s.textContent.trim());
    getSelection().setBaseAndExtent(s.firstChild, 0, s.firstChild, 6);
  });
  await page.click('.swatch >> nth=1');
  await shot('viewer-rotated');
  await page.click('#vClose');
  const got = await inspect(await save(() => page.click('[data-act=saveSel]')));
  assert.equal(got[0].rotate, 90);
  const [x1, y1, x2, y2] = got[0].hl[0];
  assert.ok(x1 > 25 && x2 - x1 > 30 && x2 < 160 && y2 - y1 > 8 && y2 - y1 < 40 && y1 > 700, String(got[0].hl[0]));
  await page.click('[data-act=undo]'); await page.click('[data-act=undo]');
});

test('drag, buttons, delete and blank page give the saved order', async () => {
  await page.click('[data-act=none]');
  await page.locator('.pg').nth(3).dragTo(page.locator('.pg').nth(0), { targetPosition: { x: 10, y: 60 } });
  await page.fill('#selRange', '3'); await page.click('[data-act=selectRange]');
  await page.click('[data-act=delete]');
  await page.click('[data-act=none]');
  await page.fill('#selRange', '1'); await page.click('[data-act=selectRange]');
  await page.click('[data-act=blank]');
  await shot('grid');
  const got = await inspect(await save(() => page.click('[data-act=saveAll]')));
  assert.deepEqual(got.map((p) => p.text.slice(0, 6)), ['BETA1 ', '', 'ALPHA1', 'ALPHA3', '']);
});

test('split writes one zip and says which pages were left out', async () => {
  await page.selectOption('#splitMode', 'r'); await page.fill('#splitR', '1-2, 4');
  const z = fs.readFileSync(await save(() => page.click('[data-act=split]')));
  assert.equal(z.readUInt16LE(z.length - 12), 2);
  await page.waitForFunction(() => /Not in any file: pages 3, 5/.test(document.getElementById('saveMsg').textContent));
});

test('a broken file is reported by name; narrow screens do not scroll sideways', async () => {
  fs.writeFileSync(file('broken.pdf'), 'not a pdf');
  await page.setInputFiles('#file', file('broken.pdf'));
  await page.waitForSelector('#loadMsg:not([hidden])');
  assert.match(await page.textContent('#loadMsg'), /broken\.pdf/);
  await page.setViewportSize({ width: 390, height: 800 });
  await shot('narrow');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test('no script errors and no network requests', () => {
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
});
