// Drives utilities/meeting-notes.html from disk (file://) in Chromium.
//   node --test tests/meeting-notes.test.mjs      SHOTS=<dir> also saves screenshots; the .m4a test needs ffmpeg
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

const { chromium } = createRequire(import.meta.url)('playwright');
const url = new URL('../utilities/meeting-notes.html', import.meta.url).href;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'meeting-')), errors = [], outside = [];
let browser, page;
const shot = (n, p = page) => process.env.SHOTS && p.screenshot({ path: path.join(process.env.SHOTS, n + '.png') });
const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('meetingNotes_v1:' + location.hash.slice(1))));
const watch = (p) => { p.setDefaultTimeout(10000); p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); }); p.on('request', (r) => { if (!/^(file|blob|data):/.test(r.url())) outside.push(r.url()); }); };
const wav = (pcm, rate) => { const b = Buffer.alloc(44 + pcm.length * 2); b.write('RIFF'); b.writeUInt32LE(36 + pcm.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(pcm.length * 2, 40); pcm.forEach((v, i) => b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(v * 32767))), 44 + i * 2)); return b; };
// A room: noise, a voice-like buzz, echo, and the beep at a given second
const room = (code, at, secs, o = {}) => page.evaluate(([code, at, secs, { gain = 0.1, noise = 0.02, voice = 0.08 }]) => {
  const rate = 16000, x = new Float32Array(secs * rate); let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 * 2 - 1;
  for (let i = 0; i < x.length; i++) { const t = i / rate, f = 140 + 30 * Math.sin(t * 3); let v = 0; for (let h = 1; h < 20; h++) v += Math.sin(2 * Math.PI * f * h * t) / h; x[i] = rnd() * noise + v * voice * Math.max(0, Math.sin(t * 9)) * 0.5; }
  if (code != null) { const b = MeetingNotes.render(code, rate), s = Math.round(at * rate); for (const [d, g] of [[0, 1], [0.021, 0.5], [0.047, 0.35], [0.083, 0.2]]) for (let i = 0; i < b.length; i++) x[s + Math.round(d * rate) + i] += b[i] / 0.6 * gain * g; }
  return [...x];
}, [code, at, secs, o]);
const detect = (pcm) => page.evaluate((x) => MeetingNotes.detect(Float32Array.from(x), 16000), pcm);

before(async () => { browser = await chromium.launch(); page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, acceptDownloads: true })).newPage(); watch(page); await page.goto(url); });
after(async () => { await browser?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('finds every beep, by number, through noise, voice and echo', async () => {
  for (const code of [0, 1, 7, 20, 35]) { const r = await detect(await room(code, 6.4, 12)); assert.equal(r?.code, code); assert.ok(Math.abs(r.at - 6.4) < 0.05, `code ${code} at ${r.at}`); }
});
test('does not find a beep where there is none', async () => {
  assert.equal(await detect(await room(null, 0, 60)), null);
  assert.equal(await detect(await room(null, 0, 60, { noise: 0.2, voice: 0 })), null);
});
test('reads times', async () => {
  assert.deepEqual(await page.evaluate(() => ['12:45', '1:02:03', '5', '1:75', 'x', ''].map(MeetingNotes.parseTime)), [765000, 3723000, 300000, null, null, null]);
});
test('lifts the opening of an .m4a out as playable AAC', { skip: !fs.existsSync('/usr/local/bin/ffmpeg') && !fs.existsSync('/usr/bin/ffmpeg') }, async () => {
  const f = (n) => path.join(tmp, n); fs.writeFileSync(f('a.wav'), wav(await room(4, 6.4, 40), 16000));
  for (const extra of [[], ['-movflags', '+faststart', '-ar', '44100', '-ac', '2']]) {
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', f('a.wav'), '-c:a', 'aac', '-b:a', '48k', ...extra, f('a.m4a')]);
    const b64 = await page.evaluate(async (b) => { const r = await MeetingNotes.mp4Head(new Blob([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))]), 15); let s = ''; new Uint8Array(r).forEach((v) => { s += String.fromCharCode(v); }); return btoa(s); }, fs.readFileSync(f('a.m4a')).toString('base64'));
    fs.writeFileSync(f('h.aac'), Buffer.from(b64, 'base64'));
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', f('h.aac'), '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], { maxBuffer: 1e8 });
    const pcm = Array.from({ length: raw.length / 2 }, (_, i) => raw.readInt16LE(i * 2) / 32768), r = await detect(pcm);
    assert.ok(Math.abs(pcm.length / 16000 - 15) < 0.2); assert.equal(r.code, 4); assert.ok(Math.abs(r.at - 6.4) < 0.12, 'at ' + r.at);
  }
});

test('a meeting: notes are stamped when typing starts, and survive a reload', async () => {
  await shot('home'); await page.fill('#nTitle', 'ประชุมทดสอบ'); await page.fill('#nPeople', 'คุณเอ, คุณบี'); assert.ok(await page.isChecked('[value=quiet]')); await page.check('[value=beep]'); await page.click('.go');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('meetingNotes_v1:' + location.hash.slice(1))).marks.length === 1);
  await page.waitForTimeout(1200); await page.keyboard.type('ก'); await page.waitForTimeout(1300); await page.keyboard.type('ขค'); await page.keyboard.press('Enter');
  await page.waitForTimeout(400); let s = await saved();
  assert.equal(s.notes[0].text, 'กขค'); assert.ok(s.notes[0].t >= 1000 && s.notes[0].t < 2600, 'stamped ' + s.notes[0].t); assert.equal(s.notes[1].t, null);
  await page.keyboard.type('อนุมัติงบ'); await page.keyboard.press('Alt+Digit2'); await page.selectOption('#who', 'คุณบี'); await page.keyboard.press('Control+KeyK');
  await page.fill('#aside', 'ซื้อกาแฟ'); await page.click('summary'); await page.fill('#vocab', 'บริคณห์สนธิ = บริคนสนธิ\nดอกเบี้ยผิดนัด'); await page.fill('#terms', 'โครงการลับ');
  await page.waitForTimeout(500); await shot('live'); await page.reload();
  assert.equal(await page.inputValue('#aside'), 'ซื้อกาแฟ'); assert.match(await page.inputValue('#vocab'), /ดอกเบี้ย/);
  s = await saved(); assert.equal(s.endedAt, null); const n = s.notes.find((x) => x.tag); assert.deepEqual([n.tag, n.who, n.text], ['decision', 'คุณบี', 'อนุมัติงบ']); assert.ok(s.notes.some((x) => x.pin));
  await page.waitForTimeout(1100); assert.ok((await page.textContent('#clock')) >= '00:04');
});
test('enter splits, backspace joins, delete can be undone', async () => {
  const a = page.locator('.row textarea').first(); await a.click(); await a.evaluate((e) => e.setSelectionRange(1, 1)); await page.keyboard.press('Enter');
  const texts = () => page.locator('.row textarea').evaluateAll((l) => l.map((e) => e.value));
  assert.deepEqual((await texts()).slice(0, 2), ['ก', 'ขค']); await page.keyboard.press('Backspace'); assert.equal((await texts())[0], 'กขค');
  const n = (await texts()).length; await page.click('#del'); assert.equal((await texts()).length, n - 1); await page.click('#toast button'); assert.equal((await texts())[0], 'กขค');
});
test('a recording with the beep lines itself up; a click plays from just before the note', async () => {
  await page.click('#end'); let s = await saved(); const f = path.join(tmp, 'phone.wav');
  fs.writeFileSync(f, wav(await room(s.marks[0].code, 9, 30), 16000)); await page.setInputFiles('#files', f); await page.waitForSelector('.sync.ok');
  await page.waitForTimeout(500); s = await saved(); assert.ok(Math.abs(s.audio[0].off - (s.marks[0].t - 9000)) < 60, 'offset ' + s.audio[0].off);
  await page.fill('#lead', '2'); await page.locator('#lead').blur(); await page.locator('.row>button').first().click(); await page.waitForFunction(() => !document.querySelector('#au').paused);
  const at = await page.evaluate(() => document.querySelector('#au').currentTime), want = (s.notes[0].t - s.audio[0].off) / 1000 - 2; assert.ok(at >= want - 0.1 && at < want + 1.5, `${at} vs ${want}`);
  await page.click('#play'); await shot('audio');
  await page.click('.nudge .b:last-child'); await page.waitForTimeout(400); assert.equal((await saved()).audio[0].off, s.audio[0].off + 10000); await page.click('.nudge .b:first-child');
});
test('the prompt uses times in the recording, the word list, and leaves side notes out unless asked', async () => {
  await page.click('#tabAi'); await page.waitForTimeout(500); const s = await saved(), p = await page.inputValue('#prompt'), want = await page.evaluate((ms) => MeetingNotes.fmt(ms), s.notes[0].t - s.audio[0].off);
  assert.ok(p.includes(`[${want}] กขค`), p); assert.match(p, /\(มติ\) คุณบี: อนุมัติงบ/); assert.match(p, /บริคณห์สนธิ \(มักถอดผิดเป็น: บริคนสนธิ\)/); assert.match(p, /โครงการลับ/); assert.doesNotMatch(p, /ซื้อกาแฟ|เทียบจากการกดเริ่ม/);
  await shot('ai'); await page.click('#tabMemo'); await page.check('#asideAi'); await shot('memo'); await page.click('#tabAi'); assert.match(await page.inputValue('#prompt'), /ซื้อกาแฟ/);
});
test('a recording without the beep is marked as unsynced, and can be set by hand', async () => {
  await page.click('#tabAudio'); const f = path.join(tmp, 'other.wav'); fs.writeFileSync(f, wav(await room(null, 0, 20), 16000)); await page.setInputFiles('#files', f);
  const c = page.locator('.aud', { hasText: 'other.wav' }); await c.waitFor(); assert.match(await c.locator('.sync').textContent(), /ไม่พบบี๊บ/); await c.getByText('เอาไฟล์นี้ออก').click(); assert.equal(await page.locator('.aud').count(), 1);
});
test('the recording is still there after a reload', async () => { await page.reload(); await page.waitForFunction(() => !document.querySelector('#play').disabled); await page.waitForSelector('.sync.ok'); });
test('words for one meeting stay out of the next; shared words carry over; backup opens as a copy', async () => {
  await page.click('#tabAudio'); const [d] = await Promise.all([page.waitForEvent('download'), page.click('#backup')]); const f = path.join(tmp, 'b.json'); await d.saveAs(f);
  await page.click('#back'); await page.click('#example'); await page.click('#tabAi'); const p = await page.inputValue('#prompt'); assert.match(p, /ดอกเบี้ยผิดนัด/); assert.doesNotMatch(p, /โครงการลับ/); assert.match(p, /นับจากตอนเริ่มจด/); await shot('example');
  await page.click('#back'); await page.setInputFiles('#import', f); await page.waitForSelector('#doc:not([hidden])'); assert.match(await page.inputValue('#title'), /ไฟล์สำรอง/);
  await page.click('#back'); assert.equal(await page.locator('.meet').count(), 3);
  await page.setInputFiles('#import', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"a":1}') }); await page.waitForSelector('#toast:not([hidden])'); assert.equal(await page.locator('.meet').count(), 3);
});
test('two tabs on one meeting do not overwrite each other', async () => {
  await page.locator('.meet').first().click(); const b = await page.context().newPage(); watch(b); await b.goto(page.url()); await b.fill('#title', 'แก้จากอีกแท็บ'); await page.waitForSelector('#alarm:not([hidden])');
  await page.fill('#title', 'ทับ'); await page.waitForTimeout(500); assert.equal((await saved()).title, 'แก้จากอีกแท็บ'); await page.click('#alarm button'); assert.equal(await page.inputValue('#title'), 'แก้จากอีกแท็บ'); await b.close();
});
test('typing and reloading at once loses nothing', async () => {
  const p = await browser.newPage(); watch(p); await p.goto(url); await p.click('.go'); await p.waitForTimeout(600);
  for (const text of ['ก', 'กขคง']) { await p.locator('.row textarea').first().fill(text); await p.reload(); assert.equal(await p.locator('.row textarea').first().inputValue(), text); }
  await p.locator('.row textarea').first().fill('ก่อนกลับ'); await p.click('#back'); await p.locator('.meet').first().click(); assert.equal(await p.locator('.row textarea').first().inputValue(), 'ก่อนกลับ'); await p.close();
});
const clean = async (o = {}) => { const p = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, acceptDownloads: true, ...o })).newPage(); watch(p); await p.goto(url); return p; };
const store = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('meetingNotes_v1:' + location.hash.slice(1))));
test('suggests words from what is nearly typed, and keeps quiet otherwise', async () => {
  const list = [['หนังสือบริคณห์สนธิ', 'บริคนสนธิ'], ['บริคณห์สนธิ', ''], ['ดอกเบี้ยผิดนัด', ''], ['ค่าสินไหมทดแทน', ''], ['Limitation of Liability', ''], ['การรักษาความลับ', '']];
  const s = (t) => page.evaluate(([t, l]) => MeetingNotes.suggest(t, l).map((x) => t.slice(0, x.from) + x.word), [t, list]);
  assert.equal((await s('แก้ไขดอกเบี้'))[0], 'แก้ไขดอกเบี้ยผิดนัด'); // starts mid-line, no space
  assert.ok((await s('ตามบริคนสนธิ')).includes('ตามบริคณห์สนธิ')); // sounds the same
  assert.equal((await s('เรียกค่าสินใหม'))[0], 'เรียกค่าสินไหมทดแทน'); // a wrong vowel
  assert.equal((await s('the limitat'))[0], 'the Limitation of Liability');
  for (const t of ['', 'ประชุมวันนี้', 'ดอกเบี้ยผิดนัด', 'ดอกเบี้ย ', 'delimitat', 'ส่งร่างสัญญาพรุ่งนี้', 'คุณบีขอเพิ่ม']) assert.deepEqual(await s(t), [], t);
});
test('Tab takes a suggestion, Escape drops it, a button inserts a word, undo works', async () => {
  const p = await clean(); await p.click('.go'); const a = p.locator('.row textarea').first(); await p.click('summary'); await p.locator('#packs button').first().click(); await p.locator('#packs button').nth(1).click();
  assert.ok(await p.locator('#words button').count() > 20); await a.click(); await p.keyboard.type('อนุมัติตามหนังสือบริค'); await p.waitForSelector('.sug'); await shot('suggest', p); await p.keyboard.press('Tab');
  assert.equal(await a.inputValue(), 'อนุมัติตามหนังสือบริคณห์สนธิ'); assert.equal(await p.locator('.sug').count(), 0); await p.keyboard.press('Control+KeyZ'); assert.equal(await a.inputValue(), 'อนุมัติตามหนังสือบริค');
  await a.fill(''); await p.keyboard.type('เหตุสุด'); await p.keyboard.press('Escape'); assert.equal(await p.locator('.sug').count(), 0); await p.keyboard.press('Enter'); assert.equal(await p.locator('.row').count(), 2);
  await p.locator('#words button', { hasText: 'มอบฉันทะ' }).click(); assert.equal(await p.locator('.row textarea').nth(1).inputValue(), 'มอบฉันทะ'); await p.waitForTimeout(400); assert.ok((await store(p)).notes[1].t != null);
  await p.check('#wordHere'); await p.fill('#newWord', 'บริษัทลับ'); await p.keyboard.press('Enter'); assert.equal(await p.inputValue('#terms'), 'บริษัทลับ'); assert.doesNotMatch(await p.inputValue('#vocab'), /ลับ$/); await p.context().close();
});
test('a second recording and a return days later keep their place on the clock', async () => {
  const p = await clean(); await p.click('.go'); await p.keyboard.type('หนึ่ง'); await p.waitForTimeout(1500); await p.click('#part'); await p.click('#end'); let s = await store(p); const [, second] = s.parts, len = s.len; assert.ok(second > 1000 && len >= second);
  await p.evaluate(() => { const k = 'meetingNotes_v1:' + location.hash.slice(1), s = JSON.parse(localStorage.getItem(k)); for (const x of ['startedAt', 'clock0', 'endedAt']) s[x] -= 3 * 864e5; localStorage.setItem(k, JSON.stringify(s)); }); await p.reload();
  await p.click('#resume'); await p.click('#dlg [value=ok]'); await p.waitForFunction(() => document.activeElement.matches('.row:last-child textarea') && !document.activeElement.value); assert.match(await p.textContent('#clock'), /^00:0/); await p.keyboard.type('สอง'); await p.click('#end'); s = await store(p); assert.equal(s.parts[2], len); assert.ok(s.notes.at(-1).t >= len && s.notes.at(-1).t < len + 5000);
  const files = [1, 2, 3].map((n) => ({ name: n + '.wav', mimeType: 'audio/wav', buffer: wav(new Array(16000).fill(0), 16000) })); await p.setInputFiles('#files', files); await p.waitForFunction(() => document.querySelectorAll('.aud').length === 3); await p.waitForTimeout(400);
  assert.deepEqual((await store(p)).audio.map((f) => [f.name, f.off]), [['1.wav', 0], ['2.wav', second], ['3.wav', len]].map(([a, b]) => [a, Math.round(b)])); assert.equal(await p.locator('.sync.warn').count(), 0); await p.context().close();
});
test('meetings stay apart, can be searched, and all go into one backup', async () => {
  const p = await clean(); for (const n of ['หนึ่ง', 'สอง', 'สาม', 'สี่']) { await p.fill('#nTitle', 'งาน ' + n); await p.click('.go'); await p.waitForTimeout(100); await p.keyboard.type('โน้ตของ ' + n); await p.click('#end'); await p.click('#back'); }
  assert.equal(await p.locator('.meet').count(), 4); await p.fill('#find', 'โน้ตของ สาม'); assert.deepEqual(await p.locator('.meet b').allTextContents(), ['งาน สาม']); await p.fill('#find', '');
  const [d] = await Promise.all([p.waitForEvent('download'), p.click('#backupAll')]), f = path.join(tmp, 'all.json'); await d.saveAs(f); await p.setInputFiles('#import', f); await p.waitForSelector('#toast:not([hidden])'); assert.equal(await p.locator('.meet').count(), 4);
  const q = await clean(); await q.setInputFiles('#import', f); await q.waitForFunction(() => document.querySelectorAll('.meet').length === 4); await q.locator('.meet', { hasText: 'สอง' }).click(); assert.equal(await q.locator('.row textarea').first().inputValue(), 'โน้ตของ สอง'); await p.context().close(); await q.context().close();
});
test('English covers every screen, the prompt too, and is remembered', async () => {
  const p = await clean(), thai = () => p.evaluate(() => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), out = []; while (w.nextNode()) { const n = w.currentNode; if (/[ก-๛]/.test(n.data) && !n.parentNode.closest('script,style,[data-lang]')) out.push(n.data.trim()); } document.querySelectorAll('[placeholder],[aria-label],[title]').forEach((e) => ['placeholder', 'aria-label', 'title'].forEach((a) => { if (/[ก-๛]/.test(e.getAttribute(a)) && !e.matches('[data-lang]')) out.push(a + ': ' + e.getAttribute(a)); })); return out; });
  await p.click('#home [data-lang]'); assert.deepEqual(await thai(), []); await shot('en-home', p); await p.click('#example'); await p.click('#tabAi'); assert.deepEqual(await thai(), []); assert.doesNotMatch(await p.inputValue('#prompt'), /[ก-๛]/); await shot('en-ai', p);
  await p.click('#tabMemo'); await p.click('#tabAudio'); await p.setInputFiles('#files', { name: 'a.wav', mimeType: 'audio/wav', buffer: wav(new Array(16000).fill(0), 16000) }); await p.waitForSelector('.aud'); assert.deepEqual(await thai(), []); await p.reload(); assert.deepEqual(await thai(), []);
  await p.click('.deck [data-lang]'); assert.equal(await p.textContent('#end'), 'จบ'); assert.equal(await p.textContent('#tabAi'), 'ส่งให้ AI'); await p.context().close();
});
test('narrow and dark screens hold together', async () => {
  const p = await browser.newPage({ viewport: { width: 375, height: 720 }, colorScheme: 'dark' }); watch(p); const fits = async () => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.deck,.deck *,.home *')].every((e) => e.getBoundingClientRect().right <= innerWidth + 1)));
  const apart = async () => assert.deepEqual(await p.evaluate(() => { const l = [...document.querySelectorAll('.back,.clock,.state,.acts>*,.tl')].filter((e) => e.offsetWidth && e.textContent !== '' || e.id === 'tl').map((e) => [e.id || e.className, e.getBoundingClientRect()]); return l.flatMap(([a, x], i) => l.slice(i + 1).filter(([, y]) => x.left < y.right - 1 && y.left < x.right - 1 && x.top < y.bottom - 1 && y.top < x.bottom - 1).map(([b]) => a + ' over ' + b)); }), []);
  await p.goto(url); await fits(); await shot('m-home', p); await p.fill('#nTitle', 'ประชุมบนมือถือ'); await p.click('.go'); await p.waitForTimeout(300); await p.keyboard.type('บันทึกจากมือถือที่ยาวพอจะขึ้นบรรทัดใหม่เพื่อดูว่าจัดหน้าถูกต้องหรือไม่'); await fits(); await shot('m-live', p);
  await p.waitForTimeout(500);
  await p.evaluate(() => { const k = 'meetingNotes_v1:' + location.hash.slice(1), s = JSON.parse(localStorage.getItem(k)); s.startedAt -= 72e5; s.clock0 -= 72e5; addEventListener('pagehide', () => localStorage.setItem(k, JSON.stringify(s))); }); await p.reload();
  assert.match(await p.textContent('#clock'), /^2:00:/); assert.match(await p.locator('.row textarea').first().inputValue(), /บันทึกจากมือถือ/); await apart();
  await p.click('.deck [data-lang]'); await fits(); await apart(); await shot('m-en', p); await p.click('.deck [data-lang]'); await shot('m-long', p);
  await p.click('#panel'); await shot('m-memo', p); await p.click('#closeSide'); await p.click('#end'); await fits();
  await p.click('#panel'); await p.click('#tabAudio'); await p.setInputFiles('#files', { name: 'a.wav', mimeType: 'audio/wav', buffer: wav(new Array(16000).fill(0), 16000) }); await p.waitForSelector('.aud'); await p.click('#closeSide'); await fits(); await apart(); await shot('m-done', p); await p.close();
});
test('nothing failed, and nothing left the browser', () => { assert.deepEqual(errors, []); assert.deepEqual(outside, []); });
