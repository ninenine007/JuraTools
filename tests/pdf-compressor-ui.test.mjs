// Drives utilities/pdf-compressor.html from disk (file://) in Chromium.
//   node --test tests/pdf-compressor-ui.test.mjs      SHOTS=<dir> also saves screenshots
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

const { chromium } = createRequire(import.meta.url)('playwright');
const url = new URL('../utilities/pdf-compressor.html', import.meta.url).href;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfcomp-'));
let browser, page, errors = [], outside = [];
const file = (n) => path.join(tmp, n);
const shot = (n) => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, n + '.png'), fullPage: true });
const done = () => page.waitForFunction(() => !document.querySelector('.working') && document.querySelector('.file'));
const save = async (click) => {
  const [d] = await Promise.all([page.waitForEvent('download'), click()]);
  await d.saveAs(file(d.suggestedFilename())); return d.suggestedFilename();
};
const why = (n = 0) => page.locator('.file').nth(n).locator('.pages small').allTextContents();
// What the page images of a PDF are now: [filter, width, has text]
const inspect = (bytes) => page.evaluate(async (b64) => {
  const doc = await PDFLib.PDFDocument.load(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))), pdf = PdfCompressor.openPdf(PDFLib, doc);
  return Array.from({ length: pdf.pages }, (_, i) => { const s = pdf.survey(i); return s.ref ? [doc.context.lookup(s.ref).dict.get(PDFLib.PDFName.of('Filter')).toString(), s.w, s.text] : s.why; });
}, Buffer.from(bytes).toString('base64'));

before(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('request', (r) => { if (!/^(file|blob|data):/.test(r.url())) outside.push(r.url()); });
  await page.goto(url);
  await shot('empty');
  // Scans drawn at 600 DPI on a 3.6 × 5 inch page, with a hidden OCR layer
  const make = async (name, kinds) => fs.writeFileSync(file(name), Buffer.from(await page.evaluate(async (kinds) => {
    const doc = await PDFLib.PDFDocument.create(), N = (s) => PDFLib.PDFName.of(s), c = doc.context;
    for (const kind of kinds) {
      const p = doc.addPage([259.2, 360]);
      if (kind === 'typed') { p.drawText('Typed, not scanned'); continue; }
      const cv = Object.assign(document.createElement('canvas'), { width: 2160, height: 3000 }), g = cv.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, 2160, 3000); g.fillStyle = '#111'; g.font = '90px Anuphan';
      for (let y = 300; y < 2700; y += 150) g.fillText('ที่ดินทั้งสองจะต้องรับภาระแห่งหนี้ 1,000,000 บาท', 200, y);
      if (kind === 'stamp') { g.strokeStyle = '#c22a3a'; g.lineWidth = 22; g.beginPath(); g.arc(1500, 2100, 300, 0, 7); g.stroke(); }
      const jpg = await new Promise((r) => cv.toBlob(r, 'image/jpeg', .9)), im = await doc.embedJpg(await jpg.arrayBuffer());
      p.drawImage(im, { x: 0, y: 0, width: 259.2, height: 360 });
      p.node.set(N('Contents'), c.register(c.stream('BT 3 Tr /F 9 Tf 20 300 Td (1,000,000) Tj ET q 259.2 0 0 360 0 0 cm /' + p.node.normalizedEntries().XObject.keys()[0].toString().slice(1) + ' Do Q')));
      await im.embed();
    }
    return Array.from(await doc.save({ useObjectStreams: false }));
  }, kinds)));
  await make('book.pdf', ['text', 'text', 'stamp', 'typed']); await make('typed.pdf', ['typed']);
  fs.writeFileSync(file('locked.pdf'), fs.readFileSync(file('typed.pdf'), 'latin1').replace(/trailer\s*<</, (m) => m + '/Encrypt 1 0 R '), 'latin1');
  fs.mkdirSync(file('b')); fs.copyFileSync(file('book.pdf'), file('b/book.pdf')); fs.writeFileSync(file('note.txt'), 'x');
});
after(async () => { await browser.close(); fs.rmSync(tmp, { recursive: true }); });

test('text turns black and white at 400 DPI, a stamp keeps its colour, the rest is untouched', async () => {
  await page.setInputFiles('#file', file('book.pdf')); await done();
  assert.deepEqual(await why(), ['ขาวดำ: ตัวหนังสือ', 'ขาวดำ: ตัวหนังสือ', 'สีหรือเทา: พบสี', 'คงเดิม: ไม่ใช่หน้าสแกน']);
  assert.equal(await page.locator('.pages select').count(), 3);
  await shot('book');
  assert.equal(await save(() => page.click('#save')), 'book-compressed.pdf');
  const out = fs.readFileSync(file('book-compressed.pdf'));
  assert.deepEqual(await inspect(out), [['/CCITTFaxDecode', 1440, true], ['/CCITTFaxDecode', 1440, true], ['/DCTDecode', 1080, true], 'notscan']);
  assert.ok(out.length < fs.statSync(file('book.pdf')).size / 3);
});

test('one page can be overridden and put back, and settings redo only what they affect', async () => {
  const third = page.locator('.pages li').nth(2);
  await third.locator('select').selectOption('bw'); await done();
  assert.equal((await why())[2], 'ขาวดำ'); assert.match(await third.getAttribute('class'), /changed/);
  await page.locator('.pages select').first().selectOption('keep'); await done();
  await page.check('[name=dpi][value="600"]', { force: true });
  assert.ok(await page.isDisabled('#save'), 'an old result cannot be saved under new settings');
  await page.waitForFunction(() => !document.querySelector('#save').disabled);
  await save(() => page.click('#save'));
  assert.deepEqual((await inspect(fs.readFileSync(file('book-compressed.pdf')))).slice(0, 3), [['/DCTDecode', 2160, true], ['/CCITTFaxDecode', 2160, true], ['/CCITTFaxDecode', 2160, true]]);
  await third.locator('.back').click(); await done();
  assert.equal((await why())[2], 'สีหรือเทา: พบสี');
  await page.click('#defaults'); await page.waitForFunction(() => !document.querySelector('#save').disabled);
});

test('several files go into one ZIP; same names, unchanged and locked files are accounted for', async () => {
  await page.setInputFiles('#file', [file('b/book.pdf'), file('typed.pdf'), file('locked.pdf'), file('note.txt')]); await page.waitForFunction(() => document.querySelectorAll('.file').length === 4); await done();
  assert.match(await page.textContent('#notice'), /ข้าม 1 ไฟล์/);
  assert.match(await page.locator('.file').nth(3).locator('.warn').textContent(), /ล็อก/);
  assert.match(await page.locator('.file').nth(2).locator('> .note').textContent(), /คงเดิม/);
  assert.ok(await page.isVisible('#zipNote'));
  await shot('several');
  assert.equal(await save(() => page.click('#save')), 'compressed-pdfs.zip');
  const zip = fs.readFileSync(file('compressed-pdfs.zip')), got = {};
  for (let p = 0; zip.readUInt32LE(p) === 0x04034b50;) { const n = zip.readUInt32LE(p + 18), l = zip.readUInt16LE(p + 26); got[zip.toString('utf8', p + 30, p + 30 + l)] = zip.subarray(p + 30 + l, p + 30 + l + n); p += 30 + l + n; }
  assert.deepEqual(Object.keys(got), ['book-compressed.pdf', 'book-compressed (2).pdf', 'typed.pdf']);
  assert.ok(got['typed.pdf'].equals(fs.readFileSync(file('typed.pdf'))));
  assert.equal((await inspect(got['book-compressed (2).pdf']))[0][0], '/CCITTFaxDecode');
});

test('many pages, in several files, are changed in one go and put back in one go', async () => {
  await page.click('#clear');
  await page.setInputFiles('#file', [file('book.pdf'), file('b/book.pdf')]); await page.waitForFunction(() => document.querySelectorAll('.file').length === 2); await done();
  const chips = (n) => page.locator('.file').nth(n).locator('.chips .chip').allTextContents(), bar = () => page.textContent('#barText');
  const pic = (f, n) => page.locator('.file').nth(f).locator('.pages li').nth(n - 1).locator('.pic');
  assert.deepEqual(await chips(0), ['ทุกหน้า 3', 'ตัวหนังสือ 2', 'พบสี 1']);
  // Shift reaches across files and passes over the page that cannot be changed
  await pic(0, 2).click(); await pic(1, 1).click({ modifiers: ['Shift'] });
  assert.equal(await bar(), 'เลือก 3 หน้า จาก 2 ไฟล์'); await shot('batch');
  await pic(1, 1).click(); assert.equal(await bar(), 'เลือก 2 หน้า');
  await page.keyboard.press('Escape'); assert.ok(await page.isHidden('#bar'));
  // By reason, in both files
  for (const n of [0, 1]) await page.locator('.file').nth(n).locator('.chip', { hasText: 'พบสี' }).click();
  await page.click('[data-mode=bw]'); assert.equal(await bar(), 'เปลี่ยน 2 หน้าเป็นขาวดำแล้ว'); await done();
  assert.deepEqual([(await why(0))[2], (await why(1))[2]], ['ขาวดำ', 'ขาวดำ']);
  assert.deepEqual(await chips(1), ['ทุกหน้า 3', 'ตัวหนังสือ 2', 'พบสี 1', 'แก้เองแล้ว 1']);
  await page.click('#undo'); await done();
  assert.deepEqual([(await why(0))[2], (await why(1))[2]], ['สีหรือเทา: พบสี', 'สีหรือเทา: พบสี']); assert.ok(await page.isHidden('#bar'));
  // By number; what cannot be selected is named
  const first = page.locator('.file').first(), range = first.locator('.range input');
  await range.fill('๒-4, 9'); await range.press('Enter');
  assert.equal(await bar(), 'เลือก 2 หน้า'); assert.equal(await first.locator('.bad').textContent(), 'ไม่มีหน้า 9 (ไฟล์นี้มี 4 หน้า)\nหน้า 4 เปลี่ยนไม่ได้ จึงไม่ได้เลือก');
  await page.click('[data-mode=keep]'); await done();
  assert.deepEqual((await why(0)).slice(0, 3), ['ขาวดำ: ตัวหนังสือ', 'คงเดิม', 'คงเดิม']);
  // Pages out of sight are never changed
  await first.locator('.chip', { hasText: 'ทุกหน้า' }).click(); await first.locator('summary').click(); await page.waitForSelector('#bar', { state: 'hidden' });
  await first.locator('summary').click(); await first.locator('.chip', { hasText: 'แก้เองแล้ว' }).click(); await page.click('[data-mode=auto]'); await done();
  assert.equal(await page.locator('.changed').count(), 0);
});

test('one setting says when colour is kept', async () => {
  await page.check('[name=keep][value=pictures]'); await page.waitForFunction(() => !document.querySelector('#save').disabled);
  assert.equal((await why(0))[2], 'ขาวดำ: พบสี');
  await page.click('#defaults'); await page.waitForFunction(() => !document.querySelector('#save').disabled);
  assert.equal((await why(0))[2], 'สีหรือเทา: พบสี');
  await page.keyboard.press('Escape');
  await page.locator('.file .chip').first().click();
});

test('fits a phone, remembers settings, never touches the network', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await shot('phone');
  await page.click('#clear'); assert.ok(await page.isVisible('#start'));
  await page.check('[name=dpi][value="300"]', { force: true }); await page.reload();
  assert.ok(await page.isChecked('[name=dpi][value="300"]'));
  assert.deepEqual([errors, outside], [[], []]);
});
