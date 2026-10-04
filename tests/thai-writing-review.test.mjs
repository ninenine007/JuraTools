import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../thai-writing-review.html', import.meta.url), 'utf8');
const source = html.match(/<script id="writing-review-core">([\s\S]*?)<\/script>/)?.[1];
assert.ok(source, 'the page exposes its pure engine');

const context = { window: {} };
vm.createContext(context);
vm.runInContext(source, context);
const Core = context.window.WritingReviewCore;
// Objects come from another realm, so compare through JSON.
const plain = (x) => JSON.parse(JSON.stringify(x));

const rules = (text, genre = 'formal') => Core.lint(text, genre).map((f) => f.rule);
const has = (text, id, genre) => assert.ok(rules(text, genre).includes(id), `expected ${id} in: ${text} → ${rules(text, genre)}`);
const lacks = (text, id, genre) => assert.ok(!rules(text, genre).includes(id), `did not expect ${id} in: ${text}`);

test('prescribed-wording rules fire where the skills say, and not on look-alikes', () => {
  has('เจ้าพนักงานทำการจับกุมจำเลย', 'tham-kan');
  lacks('บริษัททำการค้าระหว่างประเทศ', 'tham-kan');
  has('ตามที่ปรากฎในสำนวน', 'spell-ปรากฎ');
  lacks('ตามที่ปรากฏในสำนวน', 'spell-kot');
  has('ตามกฏหมาย', 'spell-kot');
  has('โจทก์แจ้งความกับพนักงานสอบสวน', 'tor');
  lacks('โจทก์แจ้งความต่อพนักงานสอบสวน', 'tor');
  has('สัญญาระหว่างบริษัทเอและบริษัทบี', 'rawang-lae');
  lacks('สัญญาระหว่างบริษัทเอกับบริษัทบี', 'rawang-lae');
  has('ประชุมผ่าน Microsoft Teams', 'online-meeting');
  lacks('ประชุมผ่านระบบสื่ออิเล็กทรอนิกส์ Zoom', 'online-meeting');
  has('ตามมาตรา 420 ของประมวลกฎหมายแพ่งและพาณิชย์', 'hang-khong');
  lacks('ถูกต้องถูกต้องถูกต้อง', 'passive');
  has('ถูกฟ้อง ถูกจับ ถูกยึด', 'passive');
});

test('judgment-only rules wait for the judgment document type', () => {
  for (const [text, id] of [['ดอกเบี้ย 5% ต่อปี', 'percent'], ['จำเลยให้การรับสารภาพโดยดี', 'doy-di'], ['ควรลดโทษให้กึ่งหนึ่ง', 'khuan']]) {
    has(text, id, 'judgment');
    lacks(text, id, 'formal');
  }
  lacks('จำเลยกระทำความผิดตามฟ้อง', 'kra-tham-phid', 'judgment');
  has('จำเลยทำความผิดตามฟ้อง', 'kra-tham-phid', 'judgment');
});

test('spoken particles are whole words only, and offsets point at the match', () => {
  has('ผมว่านะครับ ถ้างั้นก็ได้', 'spoken-token');
  lacks('จำเลยชนะคดี คะแนนสอบสูง', 'spoken-token');
  const text = 'เจ้าพนักงานทำการจับกุม';
  const f = Core.lint(text, 'formal').find((x) => x.rule === 'tham-kan');
  assert.equal(text.slice(f.start, f.end), 'ทำการ');
});

test('lexical cues are noted separately from faults', () => {
  const ids = new Set(Core.cues('**สำคัญ** — ในยุคปัจจุบัน ✅\n- ข้อ 1').map((c) => c.rule));
  for (const id of ['md-bold', 'em-dash', 'stock-phrase', 'emoji', 'md-bullet']) assert.ok(ids.has(id), id);
  assert.equal(Core.cues('จำเลยชำระหนี้แก่โจทก์แล้ว').length, 0);
});

test('eight criteria: one by rule, six per paragraph by the model, one over the document', () => {
  assert.equal(Core.CRITERIA.length, 8);
  const para = plain(Core.buildRequest('ข้อความ', 'judgment', 'paragraph'));
  assert.deepEqual(Object.keys(para.questions), ['clarity', 'reasoning', 'flow', 'concision', 'register', 'naturalness']);
  assert.equal(para.model, 'jev-latest');
  assert.match(para.state.genre, /court judgment/);
  assert.equal(para.state.text, 'ข้อความ');
  for (const q of Object.values(para.questions)) {
    assert.equal(q.type, 'score');
    assert.ok(q.criteria.length >= 2 && q.criteria.length <= 10);
    assert.match(q.instructions, /`text`/);
  }
  assert.deepEqual(Object.keys(plain(Core.buildRequest('x', 'formal', 'document')).questions), ['terminology']);
});

test('answers are read strictly: a missing one is an error, not a silent zero', () => {
  const body = { answers: { clarity: { score: 1.5, confidence: 0.4 }, reasoning: { score: 0 }, flow: { score: 3 }, concision: { score: 0 }, register: { score: 0 }, naturalness: { score: 0 } } };
  const a = plain(Core.readAnswers('paragraph', body));
  assert.equal(a.clarity.score, 1.5);
  assert.equal(a.reasoning.confidence, null);
  delete body.answers.flow;
  assert.throws(() => Core.readAnswers('paragraph', body), /Flow and connectives/);
});

test('features need every model answer; states and default verdicts follow the cut-offs', () => {
  assert.equal(Core.featuresOf([], null), null);
  assert.equal(Core.featuresOf([], { clarity: { score: 0 } }), null);
  const f = (s) => Object.fromEntries(Core.FEATURES.map((id) => [id, s]));
  const m = Core.defaultModel();
  assert.equal(Core.verdictOf(Core.predict(m, f(0))), 'good');
  assert.equal(Core.verdictOf(Core.predict(m, f(0.3))), 'fair');
  assert.equal(Core.verdictOf(Core.predict(m, f(0.6))), 'revise');
  assert.equal(Core.stateOf(0.1), 'good');
  assert.equal(Core.stateOf(0.4), 'fair');
  assert.equal(Core.stateOf(0.8), 'revise');
  assert.equal(Core.stateOf(null), null);
});

test('learning: a reviewer who judges only naturalness is learned, and agreement improves', () => {
  // Deterministic pseudo-random features; the reviewer's verdict depends on naturalness alone.
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const samples = [];
  for (let i = 0; i < 40; i++) {
    const fe = Object.fromEntries(Core.FEATURES.map((id) => [id, rnd()]));
    samples.push({ f: fe, y: fe.naturalness < 0.33 ? 0 : fe.naturalness < 0.66 ? 1 : 2 });
  }
  const prior = Core.defaultModel();
  const learned = Core.fit(samples, prior);
  const share = (m, id) => m.weights[id] / Core.FEATURES.reduce((s, k) => s + m.weights[k], 0);
  assert.ok(share(learned, 'naturalness') > 2 * share(prior, 'naturalness'), 'naturalness gains weight');
  for (const id of Core.FEATURES) assert.ok(learned.weights[id] >= 0, id + ' is never negative');
  const a = Core.agreement(samples, prior);
  assert.equal(a.n, 40);
  assert.ok(a.learned > a.baseline + 0.15, `learned ${a.learned} vs default ${a.baseline}`);
});

test('learning waits for enough verdicts of more than one kind', () => {
  const s = (y) => ({ f: Object.fromEntries(Core.FEATURES.map((id) => [id, 0.2])), y });
  assert.equal(Core.canLearn([s(0), s(1), s(2), s(0), s(1)]), false);
  assert.equal(Core.canLearn(Array(8).fill(0).map(() => s(1))), false);
  assert.equal(Core.canLearn([s(0), s(1), s(2), s(0), s(1), s(2)]), true);
});

test('the document leans towards its weakest paragraph; inconsistent terms can pull it down', () => {
  assert.equal(Core.overall([], null), null);
  assert.equal(Core.overall([0, 0, 2], null).verdict, 'fair');
  assert.equal(Core.overall([0, 0, 0], null).verdict, 'good');
  const o = Core.overall([0, 0, 0], 0.9);
  assert.equal(o.verdict, 'revise');
  assert.equal(o.byTerms, true);
});

test('a table pasted from Excel keeps quoted line breaks and quotes', () => {
  // Excel wraps any cell holding a quote or a line break in quotes and doubles the inner quotes.
  const rows = plain(Core.parseTable('"ย่อหน้าแรก\nบรรทัดสอง"\tดี\n"มีคำว่า ""ดังกล่าว"""\tต้องแก้\n'));
  assert.equal(rows.length, 2);
  assert.equal(rows[0][0], 'ย่อหน้าแรก\nบรรทัดสอง');
  assert.equal(rows[1][0], 'มีคำว่า "ดังกล่าว"');
  assert.deepEqual(plain(Core.parseTable('"ก, ข",fair\r\nค,revise')), [['ก, ข', 'fair'], ['ค', 'revise']]);
});

test('importing names every row it could not read', () => {
  const r = plain(Core.importVerdicts('ข้อความ\tคำตัดสิน\nโจทก์ฟ้องต่อศาล\tดี\nจำเลยต่อสู้\tแย่มาก\n\tพอใช้\nศาลพิพากษา\tต้องแก้\tคำพิพากษา'));
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0].verdict, 'good');
  assert.equal(r.rows[1].genre, 'judgment');
  assert.deepEqual(r.problems.map((p) => p.reason.split(' ')[0]), ['header', 'verdict', 'no']);
  for (const w of ['ดี', 'พอใช้', 'ต้องแก้', 'Good', 'FAIR', 'revise']) assert.ok(Core.parseVerdict(w), w);
  assert.equal(Core.parseVerdict('1'), null);
});

test('an export from this tool comes back with its model answers when the criteria match', () => {
  const answers = { clarity: { score: 0, confidence: 1 } };
  const file = JSON.stringify({ tool: 'thai-writing-review', version: 1, criteriaVersion: Core.CRITERIA_VERSION,
    examples: [{ text: 'ก', genre: 'judgment', verdict: 'fair', answers }, { text: 'ข', verdict: 'maybe' }] });
  const r = plain(Core.importVerdicts(file));
  assert.equal(r.rows.length, 1);
  assert.deepEqual(r.rows[0].answers, answers);
  assert.equal(r.problems.length, 1);
  const stale = JSON.parse(file); stale.criteriaVersion = 0;
  assert.equal(plain(Core.importVerdicts(JSON.stringify(stale))).rows[0].answers, null);
  assert.match(plain(Core.importVerdicts('{"tool":"other"}')).problems[0].reason, /not a Thai Writing Review/);
});
