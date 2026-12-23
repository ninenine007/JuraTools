import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { noticePeriod, registrationDeadline } from '../mcp-server/src/dates/gm-notice.mjs';

const html = fs.readFileSync(new URL('../date-time-tools/corporate-date-wheel.html', import.meta.url), 'utf8');
const context = { window: {} };
vm.createContext(context);
vm.runInContext(html.match(/<script id="date-wheel-core">([\s\S]*?)<\/script>/)[1], context);
const C = context.window.DateWheelCore;
const N = { O: 7, S: 14, F: 14 };

test('the example printed on the paper wheel: 1 March after a 28-day February', () => {
  const m = C.parse('2027-03-01'), r = C.read(m, N);
  assert.equal(C.iso(r.S), '2027-02-14');
  assert.equal(C.iso(r.O), '2027-02-21');
  const s = C.landing(C.monthBase(m), r.S, C.layout(N));
  assert.deepEqual([s.ring, s.num], [28, 14]);
});

test('every day of 2027–2028 agrees with the GM notice engine and with the printed cell', () => {
  for (let m = C.day(2027, 1, 1); m <= C.day(2028, 12, 31); m++) {
    const meetingDate = C.iso(m), r = C.read(m, N);
    assert.equal(C.iso(r.O), noticePeriod({ meetingDate, gap: 7 }).latestNoticeDate);
    assert.equal(C.iso(r.S), noticePeriod({ meetingDate, gap: 14 }).latestNoticeDate);
    assert.equal(C.iso(r.F), registrationDeadline({ meetingDate }).deadline);
    for (const k of ['M', 'O', 'S', 'F']) {
      assert.equal(C.landing(C.monthBase(m), r[k], C.layout(N)).num, C.parts(r[k]).d, `${k} ${meetingDate}`);
      assert.equal(C.meetingFrom(k, r[k], N), m);
    }
  }
});

test('the widest allowed counts still land on a real cell', () => {
  const n = C.LIMITS, L = C.layout(n);
  for (let m = C.day(2027, 1, 1); m <= C.day(2028, 12, 31); m++) {
    const r = C.read(m, n);
    for (const k of ['O', 'S', 'F']) {
      const at = C.landing(C.monthBase(m), r[k], L);
      assert.equal(at.num, C.parts(r[k]).d);
      assert.ok(at.slot > -L.back && at.slot <= 31 + L.fwd);
    }
  }
});

test('month steps keep the day where the month has it; bad dates are refused', () => {
  assert.equal(C.iso(C.shiftMonth(C.parse('2027-01-31'), 1)), '2027-02-28');
  assert.equal(C.iso(C.shiftMonth(C.parse('2027-01-15'), -1)), '2026-12-15');
  for (const s of ['', '2027-02-30', '2569-01-01']) assert.equal(C.parse(s), null);
});

test('setting S on a blue number that puts the meeting in the next month', () => {
  const s = C.parse('2026-12-23'), m = C.meetingFrom('S', s, N), L = C.layout(N), base = C.monthBase(s);
  assert.equal(C.iso(m), '2027-01-07');
  assert.equal(C.landing(base, s, L).num, 23);
  assert.equal(C.landing(base, m, L).num, 7);
  assert.equal(C.landing(base, m + 14, L).num, 21);
});

test('whichever arrow is set, all four point at their own date', () => {
  for (const n of [N, C.LIMITS]) {
    const L = C.layout(n);
    for (let m = C.day(2027, 1, 1); m <= C.day(2028, 12, 31); m++) {
      const r = C.read(m, n);
      for (const key of ['M', 'S', 'O', 'F']) for (const k of ['M', 'S', 'O', 'F']) {
        const at = C.landing(C.baseFor(key, m, n), r[k], L);
        assert.ok(at, `${k} off the scale, ${key} set, meeting ${C.iso(m)}`);
        assert.equal(at.num, C.parts(r[k]).d, `${k}, ${key} set, meeting ${C.iso(m)}`);
      }
    }
  }
});
