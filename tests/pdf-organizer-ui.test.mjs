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
      text: (await pg.getTextContent()).items.map((x) => x.str).join(''), rotate: pg.rotate, h: Math.round(pg.view[3]),
      hl: (await pg.getAnnotations()).filter((a) => a.subtype === 'Highlight').map((a) => a.rect)
    });
  }
  return out;
}, fs.readFileSync(p).toString('base64'));
const starts = async (p) => (await inspect(p)).map((x) => x.text.slice(0, 6).trim());
const sets = () => page.$$eval('.set', (l) => l.map((s) => s.querySelector('.sname').value + ':' + s.querySelectorAll('.pg').length));
const act = (n) => page.click(`[data-act=${n}]`);
const card = (n) => page.locator('.pg').nth(n - 1);
const thumb = (n) => card(n).locator('.thumb');
const menu = (t) => page.locator('#menu button', { hasText: t }).first().click();
const toast = (re) => page.waitForFunction((r) => new RegExp(r).test(document.querySelector('#toast p').textContent), re);
const undoAll = async () => { while (await page.locator('[data-act=undo]').isEnabled() && (await page.evaluate(() => document.querySelectorAll('.set').length)) && !(await atStart())) await act('undo'); };
const atStart = async () => JSON.stringify(await sets()) === JSON.stringify(['alpha:3', 'beta:2']) && !(await page.locator('.hlcount').count());

before(async () => {
  browser = await chromium.launch();
  const maker = await browser.newPage();
  const pdf = async (name, bodies, format = 'A4') => {
    await maker.setContent(`<style>@font-face{font-family:T;src:url(data:font/ttf;base64,${font})}body{font:20px T;margin:0}section{break-after:page;padding:40px}section:last-child{break-after:auto}</style>` + bodies.map((b) => `<section>${b}</section>`).join(''));
    await maker.evaluate(() => document.fonts.ready);
    await maker.pdf({ path: file(name), format });
  };
  await pdf('alpha.pdf', ['ALPHA1 ผู้ถือหุ้นตามมาตรา ๑๑๗๕ แห่งประมวลกฎหมายแพ่งและพาณิชย์', 'ALPHA2 share transfer', 'ALPHA3 น้ำท่วม มาตรา 1175']);
  await pdf('beta.pdf', ['BETA1 Share Transfer agreement', '<svg width="200" height="200"><rect width="200" height="200" fill="teal"/></svg>']);
  await pdf('bundle 10.pdf', ['สัญญาเลขที่ 1/2567 หน้าแรก', 'เนื้อหา', '&nbsp;', 'สัญญาเลขที่ 2/2567 หน้าแรก', 'เนื้อหาสอง']);
  await pdf('bundle 2.pdf', ['WIDE'], undefined);
  await maker.close();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('request', (r) => { if (!/^(file|blob|data):/.test(r.url())) outside.push(r.url()); });
  await page.goto(url);
  await shot('empty');
  await page.setInputFiles('#file', [file('beta.pdf'), file('alpha.pdf')]);
  await page.waitForFunction(() => document.querySelectorAll('.pg img').length === 5 && /ครบ 5 หน้า/.test(document.getElementById('indexInfo').textContent));
});
after(async () => { await browser.close(); fs.rmSync(tmp, { recursive: true }); });

test('each file becomes a set, in name order', async () => {
  assert.deepEqual(await sets(), ['alpha:3', 'beta:2']);
});

test('search finds Thai across digit styles, names the unsearchable page, and saves the pages found', async () => {
  await page.fill('#q', 'มาตรา 1175');
  await page.waitForSelector('.hit');
  assert.equal(await page.locator('.hit').count(), 2);
  assert.match(await page.textContent('#textWarn'), /beta\.pdf หน้า 2: ไม่มีหรือแทบไม่มีข้อความ/);
  await shot('search');
  await page.click('#pickHits');
  assert.equal(await page.textContent('#selInfo'), 'เลือก 2 หน้า');
  await page.fill('#q', 'น้ำท่วม');
  await page.waitForSelector('.hit');
  assert.match(await page.textContent('#textWarn'), /alpha\.pdf หน้า 3: สระหรือวรรณยุกต์บางตัว/);
  await page.fill('#q', 'share transfer');
  await page.waitForSelector('#saveHits');
  assert.deepEqual(await starts(await save(() => page.click('#saveHits'))), ['ALPHA2', 'BETA1']);
});

test('the marked match sits on the matched words', async () => {
  await page.fill('#q', 'มาตรา ๑๑๗๕');
  await page.waitForSelector('.snip');
  await page.locator('.snip').first().click();
  await page.waitForSelector('#vPage .match');
  await shot('viewer');
  const [m, row] = await page.evaluate(() => {
    const spans = [...document.querySelectorAll('.textLayer span')].filter((s) => s.textContent.trim()).map((s) => s.getBoundingClientRect());
    return [document.querySelector('.match').getBoundingClientRect(), { left: Math.min(...spans.map((r) => r.left)), right: Math.max(...spans.map((r) => r.right)) }];
  });
  const whole = row.right - row.left;
  assert.ok(m.left > row.left + whole * 0.2 && m.right < row.right - whole * 0.2 && m.width > 40, JSON.stringify([m, row]));
  await page.click('#vClose');
});

for (const turned of [false, true]) {
  test('selected text is highlighted and saved in the right place' + (turned ? ', also on a page rotated here' : ''), async () => {
    await thumb(1).click();
    if (turned) await page.keyboard.press('r');
    await thumb(1).dblclick();
    await page.waitForSelector('.textLayer span');
    await page.evaluate(() => {
      const s = [...document.querySelectorAll('.textLayer span')].find((x) => x.textContent.trim());
      getSelection().setBaseAndExtent(s.firstChild, 0, s.firstChild, 6);
    });
    await page.click('.swatch >> nth=0');
    assert.match(await page.textContent('#vHls'), /ALPHA1/);
    await page.click('#vClose');
    assert.equal(await page.locator('.hlcount').count(), 1);
    await page.click('#t-save');
    const got = await inspect(await save(() => act('saveSel')));
    assert.equal(got.length, 1); assert.equal(got[0].rotate, turned ? 90 : 0);
    const [x1, y1, x2, y2] = got[0].hl[0];
    assert.ok(x1 > 25 && x2 - x1 > 30 && x2 < 160 && y2 - y1 > 8 && y2 - y1 < 40 && y1 > 700, String(got[0].hl[0]));
    await undoAll();
    assert.ok(await atStart());
  });
}

test('scissors cut a set in two; one zip holds one file per set', async () => {
  await card(2).locator('.cut').click();
  assert.deepEqual(await sets(), ['alpha:1', 'alpha (2):2', 'beta:2']);
  await page.check('[name=out][value=many]');
  await shot('cut');
  const z = fs.readFileSync(await save(() => act('saveAll')));
  assert.equal(z.readUInt16LE(z.length - 12), 3);
  for (const n of ['1 alpha.pdf', '2 alpha (2).pdf', '3 beta.pdf']) assert.ok(z.includes(n), n);
  await page.check('[name=out][value=one]');
  await undoAll();
});

test('dragging: a page into another set, and a whole set above another', async () => {
  await thumb(1).dragTo(card(5), { targetPosition: { x: 8, y: 80 } });
  assert.deepEqual(await sets(), ['alpha:2', 'beta:3']);
  await page.locator('#sets li').nth(1).dragTo(page.locator('#sets li').nth(0), { targetPosition: { x: 60, y: 4 } });
  assert.deepEqual(await sets(), ['beta:3', 'alpha:2']);
  await page.uncheck('#marks');
  assert.deepEqual(await starts(await save(() => act('saveAll'))), ['BETA1', 'ALPHA1', '', 'ALPHA2', 'ALPHA3']);
  await page.check('#marks');
  await undoAll();
});

test('keyboard: cut and paste, duplicate, move, delete, undo', async () => {
  const order = () => page.$$eval('.pg', (l) => l.map((c) => c.title.replace('.pdf หน้า ', '')).join(' '));
  await thumb(1).click(); await page.keyboard.press('Control+x');
  await thumb(4).click(); await page.keyboard.press('Control+v');
  assert.equal(await order(), 'alpha2 alpha3 beta1 alpha1 beta2');
  await page.keyboard.press('Alt+ArrowLeft');
  assert.equal(await order(), 'alpha2 alpha3 alpha1 beta1 beta2');
  await page.keyboard.press('Control+d');
  assert.equal(await order(), 'alpha2 alpha3 alpha1 alpha1 beta1 beta2');
  await page.keyboard.press('Delete');
  assert.equal(await order(), 'alpha2 alpha3 alpha1 beta1 beta2');
  await thumb(1).click(); await thumb(3).click({ modifiers: ['Shift'] });
  assert.equal(await page.textContent('#selInfo'), 'เลือก 3 หน้า');
  await act('reverse');
  assert.equal(await order(), 'alpha1 alpha3 alpha2 beta1 beta2');
  await undoAll();
  assert.equal(await order(), 'alpha1 alpha2 alpha3 beta1 beta2');
});

test('right-click menu, page range and odd/even selection', async () => {
  await thumb(3).click({ button: 'right' });
  await shot('menu');
  await menu('เริ่มชุดใหม่ที่หน้านี้');
  assert.deepEqual(await sets(), ['alpha:2', 'alpha (2):1', 'beta:2']);
  await undoAll();
  await act('selectMenu'); await menu('หน้าคี่');
  assert.equal(await page.getAttribute('#selInfo', 'title'), 'หน้า 1, 3, 5');
  await act('selectMenu'); await menu('ระบุเลขหน้า');
  await page.fill('#askInput', '๒-3'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('selInfo').title === 'หน้า 2–3');
});

test('interleaving two piles, with a warning when they differ', async () => {
  await page.click('#t-split');
  await act('interleave');
  await toast('ต่างกัน 1 หน้า');
  assert.deepEqual(await page.$$eval('.pg', (l) => l.map((c) => c.title.replace('.pdf หน้า ', ''))), ['alpha1', 'beta1', 'alpha2', 'beta2', 'alpha3']);
  await undoAll();
});

test('contents page and bookmarks in the merged file', async () => {
  await page.click('#t-save'); await page.check('#toc');
  const out = await save(() => act('saveAll'));
  if (process.env.SHOTS) fs.copyFileSync(out, path.join(process.env.SHOTS, 'toc.pdf'));
  const got = await starts(out);
  assert.deepEqual(got, ['', 'ALPHA1', 'ALPHA2', 'ALPHA3', 'BETA1', '']);
  const [marks, links] = await page.evaluate(async (b64) => {
    const pdf = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) }).promise;
    const at = async (d) => (await pdf.getPageIndex(d[0])) + 1;
    return [await Promise.all((await pdf.getOutline()).map(async (o) => o.title + at.length + (await at(o.dest)))),
      await Promise.all((await (await pdf.getPage(1)).getAnnotations()).map((a) => at(a.dest)))];
  }, fs.readFileSync(out).toString('base64'));
  assert.deepEqual(marks, ['alpha12', 'beta15']); assert.deepEqual(links, [2, 5]);
  await page.uncheck('#toc');
});

test('splitting on a phrase names each set; splitting on blank pages drops them', async () => {
  await page.setInputFiles('#file', [file('bundle 10.pdf'), file('bundle 2.pdf')]);
  await page.waitForFunction(() => /ครบ 11 หน้า/.test(document.getElementById('indexInfo').textContent));
  assert.deepEqual((await sets()).slice(2), ['bundle 2:1', 'bundle 10:5']);
  await page.click('#t-split');
  await page.fill('#byText', 'สัญญาเลขที่');
  await act('autoSplit'); await toast('ตอนนี้มี 5 ชุด');
  assert.deepEqual((await sets()).slice(3), ['สัญญาเลขที่ 1/2567 หน้าแรก:3', 'สัญญาเลขที่ 2/2567 หน้าแรก:2']);
  await shot('split');
  await act('toastDo');
  await page.check('[name=by][value=blank]');
  await act('autoSplit'); await toast('ลบหน้าว่าง 1 หน้า');
  assert.deepEqual((await sets()).slice(2), ['bundle 2:1', 'bundle 10:2', 'bundle 10 (2):2']);
  assert.equal((await sets())[1], 'beta:2', 'a picture page is not blank');
  await page.check('[name=by][value=n]'); await page.fill('#byN', '1');
  await act('autoSplit'); await toast('ตอนนี้มี 10 ชุด');
});

test('a broken file is reported by name; narrow screens do not scroll sideways', async () => {
  fs.writeFileSync(file('broken.pdf'), 'not a pdf');
  await page.setInputFiles('#file', file('broken.pdf'));
  await toast('broken\\.pdf');
  for (const [w, n] of [[720, 'narrow-720'], [390, 'narrow-390']]) {
    await page.setViewportSize({ width: w, height: 800 });
    await shot(n);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.getElementById('top').scrollWidth <= innerWidth && document.getElementById('mat').scrollWidth <= document.getElementById('mat').clientWidth), n);
  }
  await act('openSave'); await page.waitForTimeout(50); await shot('narrow-save');
});

test('no script errors and no network requests', () => {
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
});
