import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUSY, CUSTOM, FREE, MAYBE, curfewOn, dayPlan, emptySchedule, findBestDays, parseTime, rangesOn, readRange, suggestSlots, suggestedStart, weekday,
} from '../public/planner.js';

// Monday 7 December 2026, 07:00 local time
const MONDAY = new Date(2026, 11, 7, 7, 0);
const day = (offset) => new Date(2026, 11, 7 + offset);
const key = (offset) => `2026-12-${String(7 + offset).padStart(2, '0')}`;
const t = (hours, minutes = 0) => hours * 60 + minutes;

function schedule({ weekly = [], days = {} } = {}) {
  return { ...emptySchedule(), weekly, days, weeklySet: true };
}

test('typed times are read in the usual Czech ways', () => {
  assert.equal(parseTime('8'), t(8));
  assert.equal(parseTime('8:30'), t(8, 30));
  assert.equal(parseTime('8.30'), t(8, 30));
  assert.equal(parseTime('8,30'), t(8, 30));
  assert.equal(parseTime(' 8 30 '), t(8, 30));
  assert.equal(parseTime('830'), t(8, 30));
  assert.equal(parseTime('1430'), t(14, 30));
  assert.equal(parseTime('24:00'), t(24));
  assert.equal(parseTime('15h'), t(15));
  assert.equal(parseTime(''), null);
  for (const bad of ['25', '8:75', '24:30', 'abc', '8:3', '12345']) assert.ok(Number.isNaN(parseTime(bad)), bad);
});

test('a typed range needs a start before its end; 0:00 at the end means midnight', () => {
  assert.deepEqual(readRange('8', '15:30'), { range: { from: t(8), to: t(15, 30) } });
  assert.deepEqual(readRange('22', '0'), { range: { from: t(22), to: t(24) } });
  assert.deepEqual(readRange('8', ''), { incomplete: true });
  assert.ok(readRange('15', '8').error);
  assert.ok(readRange('x', '9').error);
});

test('weekday is 0 for Monday and 6 for Sunday', () => {
  assert.equal(weekday(day(0)), 0);
  assert.equal(weekday(day(6)), 6);
});

test("a date's own entry wins over the usual week", () => {
  const s = schedule({ weekly: [{ day: 0, from: t(8), to: t(15), kind: BUSY, note: 'škola' }] });
  assert.deepEqual(rangesOn(s, day(0)), [{ day: 0, from: t(8), to: t(15), kind: BUSY, note: 'škola' }]);
  assert.deepEqual(rangesOn(s, day(1)), []);

  s.days[key(0)] = { mode: FREE };
  assert.deepEqual(rangesOn(s, day(0)), []);
  assert.equal(rangesOn(s, day(7)).length, 1, 'the next Monday still follows the usual week');

  s.days[key(0)] = { mode: MAYBE, note: 'směna' };
  assert.deepEqual(rangesOn(s, day(0)), [{ from: 0, to: t(24), kind: MAYBE, note: 'směna' }]);

  s.days[key(0)] = { mode: CUSTOM, ranges: [{ from: t(18), to: t(20), kind: BUSY, note: '' }] };
  assert.deepEqual(rangesOn(s, day(0)).map((r) => [r.from, r.to]), [[t(18), t(20)]]);
});

test('best days put days when both are surely free first, then the sooner day', () => {
  const a = schedule({ days: { [key(0)]: { mode: BUSY } } }); // Monday: A can't
  const b = schedule({ days: { [key(1)]: { mode: MAYBE } } }); // Tuesday: B maybe
  const best = findBestDays([{ name: 'Anna', schedule: a }, { name: 'Tomáš', schedule: b }], { now: MONDAY, days: 7, limit: 3 });
  assert.deepEqual(best.map((d) => d.date.getDate()), [9, 10, 11]);
  assert.ok(best.every((d) => d.status === FREE));
  assert.deepEqual([best[0].from, best[0].to], [t(8), t(24)]);
});

test('windows follow typed minutes, not whole hours', () => {
  const a = schedule({ weekly: [{ day: 2, from: t(8), to: t(16, 30), kind: BUSY, note: '' }] });
  const b = schedule({ weekly: [{ day: 2, from: t(22, 15), to: t(24), kind: BUSY, note: '' }] });
  const plan = dayPlan([{ name: 'A', schedule: a }, { name: 'B', schedule: b }], day(2), MONDAY);
  assert.deepEqual([plan.best.status, plan.best.from, plan.best.to], [FREE, t(16, 30), t(22, 15)]);
});

test('a "depends" evening is offered with who it depends on and why', () => {
  const a = schedule({
    weekly: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ day: d, from: t(8), to: t(24), kind: BUSY, note: '' })),
    days: { [key(4)]: { mode: CUSTOM, ranges: [{ from: t(8), to: t(18), kind: BUSY, note: '' }] } },
  });
  const b = schedule({ days: { [key(4)]: { mode: CUSTOM, ranges: [{ from: t(18), to: t(24), kind: MAYBE, note: 'záleží na směně' }] } } });
  const [best, ...rest] = findBestDays([{ name: 'Anna', schedule: a }, { name: 'Tomáš', schedule: b }], { now: MONDAY, days: 7 });
  assert.equal(rest.length, 0);
  assert.equal(best.status, MAYBE);
  assert.deepEqual([best.from, best.to], [t(18), t(24)]);
  assert.deepEqual(best.dependsOn, [{ name: 'Tomáš', note: 'záleží na směně' }]);
});

test('today only counts time that is still ahead (from the next half hour)', () => {
  const [best] = findBestDays([{ name: 'A', schedule: emptySchedule() }], { now: new Date(2026, 11, 7, 21, 40), days: 1 });
  assert.deepEqual([best.from, best.to], [t(22), t(24)]);
  const late = dayPlan([{ name: 'A', schedule: emptySchedule() }], day(0), new Date(2026, 11, 7, 22, 10));
  assert.equal(late.best, null);
});

test('past days and windows under 2 hours are not offered', () => {
  assert.equal(dayPlan([{ name: 'A', schedule: emptySchedule() }], day(-1), MONDAY).past, true);
  const a = schedule({ days: { [key(0)]: { mode: CUSTOM, ranges: [{ from: t(8), to: t(20), kind: BUSY, note: '' }, { from: t(21, 30), to: t(24), kind: BUSY, note: '' }] } } });
  assert.equal(dayPlan([{ name: 'A', schedule: a }], day(0), MONDAY).best, null);
});

test('the curfew ends the evening; Friday and Saturday can have their own', () => {
  const a = { ...emptySchedule(), weeklySet: true, curfew: { weekday: t(22), weekend: t(23, 30) } };
  assert.equal(curfewOn(a, day(0)), t(22)); // Monday
  assert.equal(curfewOn(a, day(4)), t(23, 30)); // Friday
  assert.equal(curfewOn(a, day(6)), t(22)); // Sunday
  const friday = dayPlan([{ name: 'A', schedule: a }], day(4), MONDAY);
  assert.deepEqual([friday.best.from, friday.best.to], [t(8), t(23, 30)]);
  assert.deepEqual(rangesOn(a, day(0)).at(-1), { from: t(22), to: t(24), kind: BUSY, note: 'večerka', curfew: true });

  const sameEveryNight = { ...emptySchedule(), curfew: { weekday: t(21), weekend: null } };
  assert.equal(curfewOn(sameEveryNight, day(5)), t(21), 'an empty weekend curfew means the same as the other nights');

  // even a day marked "free" ends at the curfew
  const b = { ...emptySchedule(), days: { [key(2)]: { mode: FREE } }, curfew: { weekday: t(20), weekend: null } };
  assert.equal(dayPlan([{ name: 'B', schedule: b }], day(2), MONDAY).best.to, t(20));
});

test('"can" times typed for a date mean only then, and that date comes first', () => {
  // weekday evenings are free anyway; Saturday the 12th only 18:00–21:00
  const a = schedule({ days: { [key(5)]: { mode: CUSTOM, ranges: [{ from: t(18), to: t(21), kind: FREE, note: 'kino' }] } } });
  const b = schedule();
  const people = [{ name: 'Anna', schedule: a }, { name: 'Tomáš', schedule: b }];

  const saturday = dayPlan(people, day(5), MONDAY);
  assert.deepEqual([saturday.best.status, saturday.best.from, saturday.best.to, saturday.best.chosen], [FREE, t(18), t(21), true]);

  const [first, second] = findBestDays(people, { now: MONDAY, days: 14, limit: 3 });
  assert.equal(first.date.getDate(), 12, 'the date someone picked beats days that are only free by default');
  assert.equal(second.chosen, false);

  // a "can" slot under two hours still counts; the partner's "can't" inside it still cuts it
  a.days[key(5)].ranges = [{ from: t(19), to: t(20, 30), kind: FREE, note: '' }];
  assert.deepEqual([dayPlan(people, day(5), MONDAY).best.from, dayPlan(people, day(5), MONDAY).best.to], [t(19), t(20, 30)]);
  b.days[key(5)] = { mode: CUSTOM, ranges: [{ from: t(19, 30), to: t(24), kind: BUSY, note: '' }] };
  assert.equal(dayPlan(people, day(5), MONDAY).best, null);

  // "Můžu" for the whole date also lifts it above other free days
  const c = schedule({ days: { [key(3)]: { mode: FREE } } });
  assert.equal(findBestDays([{ name: 'C', schedule: c }], { now: MONDAY, days: 7, limit: 1 })[0].date.getDate(), 10);
});

test('a suggested start is after work on weekdays and after lunch at the weekend, inside the window', () => {
  assert.equal(suggestedStart(day(0), t(8), t(24)), t(17)); // Monday
  assert.equal(suggestedStart(day(5), t(8), t(24)), t(14)); // Saturday
  assert.equal(suggestedStart(day(0), t(19), t(24)), t(19)); // opens after the preferred start
  assert.equal(suggestedStart(day(0), t(8), t(12)), t(10)); // ends before it: as late as fits two hours
  assert.equal(suggestedStart(day(0), t(9), t(10, 30)), t(9)); // shorter than a date: from the start
});

test('suggested slots are the soonest surely-free days first, then the "depends" ones', () => {
  const busyMonTue = schedule({ days: { [key(0)]: { mode: BUSY }, [key(1)]: { mode: MAYBE, note: 'trénink' } } });
  const people = [{ name: 'Anna', schedule: busyMonTue }, { name: 'Tomáš', schedule: schedule() }];
  const slots = suggestSlots(people, { now: MONDAY, limit: 3 });
  assert.deepEqual(slots.map((s) => s.date.getDate()), [9, 10, 11]);
  assert.ok(slots.every((s) => s.status === FREE));
  assert.equal(slots[0].start, t(17));

  const allMaybe = schedule({ weekly: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ day: d, from: 0, to: t(24), kind: MAYBE, note: '' })) });
  const maybes = suggestSlots([{ name: 'Anna', schedule: allMaybe }, { name: 'Tomáš', schedule: schedule() }], { now: MONDAY, limit: 2 });
  assert.equal(maybes[0].status, MAYBE);
  assert.equal(maybes[0].date.getDate(), 7);
});

test('suggested slots skip days that already have a date', () => {
  const people = [{ name: 'Anna', schedule: schedule() }, { name: 'Tomáš', schedule: schedule() }];
  const slots = suggestSlots(people, { now: MONDAY, limit: 2, taken: new Set([key(0), key(1)]) });
  assert.deepEqual(slots.map((s) => s.date.getDate()), [9, 10]);
});
