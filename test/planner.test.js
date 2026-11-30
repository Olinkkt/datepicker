import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUSY, FREE, MAYBE, emptySchedule, findBestDays, isInherited, noteFor, setSlot, setWeekly, stateAt, weekday,
} from '../public/planner.js';

// Monday 7 December 2026, 07:00 local time
const MONDAY = new Date(2026, 11, 7, 7, 0);
const day = (offset) => new Date(2026, 11, 7 + offset);

function busyAllDay(schedule, date, state = BUSY) {
  for (let h = 8; h < 24; h++) setSlot(schedule, date, h, state);
}

test('weekday is 0 for Monday and 6 for Sunday', () => {
  assert.equal(weekday(day(0)), 0);
  assert.equal(weekday(day(6)), 6);
});

test('a date-specific entry overrides the weekly schedule', () => {
  const s = emptySchedule();
  setWeekly(s, 0, 10, BUSY);
  assert.equal(stateAt(s, day(0), 10), BUSY);
  assert.equal(isInherited(s, day(0), 10), true);

  setSlot(s, day(0), 10, FREE);
  assert.equal(stateAt(s, day(0), 10), FREE);
  assert.equal(stateAt(s, day(7), 10), BUSY, 'the next Monday still follows the weekly schedule');

  setSlot(s, day(0), 10, BUSY);
  assert.deepEqual(s.slots, {}, 'setting the same state as the weekly one stores nothing');
});

test('notes fall back to the weekly note for that weekday', () => {
  const s = emptySchedule();
  s.notes.w2 = 'trénink';
  assert.equal(noteFor(s, day(2)), 'trénink');
  s.notes['2026-12-09'] = 'možná přesčas';
  assert.equal(noteFor(s, day(2)), 'možná přesčas');
});

test('best days prefer days when both are surely free, then the sooner day', () => {
  const a = emptySchedule();
  const b = emptySchedule();
  busyAllDay(a, day(0)); // Monday: A can't
  busyAllDay(b, day(1), MAYBE); // Tuesday: B maybe
  // Wednesday onwards: both free all day

  const best = findBestDays(
    [{ name: 'Anna', schedule: a }, { name: 'Tomáš', schedule: b }],
    { now: MONDAY, days: 7, limit: 3 },
  );
  assert.deepEqual(best.map((d) => d.date.getDate()), [9, 10, 11]);
  assert.ok(best.every((d) => d.status === FREE));
  assert.deepEqual([best[0].start, best[0].end], [8, 24]);
});

test('a "depends" day is offered with who it depends on and their note', () => {
  const a = emptySchedule();
  const b = emptySchedule();
  for (let i = 0; i < 7; i++) busyAllDay(a, day(i));
  for (let h = 18; h < 24; h++) setSlot(a, day(4), h, FREE); // Friday evening A is free
  for (let h = 18; h < 24; h++) setSlot(b, day(4), h, MAYBE);
  b.notes['2026-12-11'] = 'záleží na směně';

  const [best, ...rest] = findBestDays(
    [{ name: 'Anna', schedule: a }, { name: 'Tomáš', schedule: b }],
    { now: MONDAY, days: 7 },
  );
  assert.equal(rest.length, 0);
  assert.equal(best.status, MAYBE);
  assert.deepEqual([best.start, best.end], [18, 24]);
  assert.deepEqual(best.dependsOn, [{ name: 'Tomáš', note: 'záleží na směně' }]);
});

test('today only considers hours that have not started yet', () => {
  const now = new Date(2026, 11, 7, 21, 30);
  const [best] = findBestDays([{ name: 'A', schedule: emptySchedule() }], { now, days: 1 });
  assert.deepEqual([best.start, best.end], [22, 24]);
});

test('windows shorter than the minimum are ignored', () => {
  const a = emptySchedule();
  busyAllDay(a, day(0));
  setSlot(a, day(0), 20, FREE);
  assert.deepEqual(findBestDays([{ name: 'A', schedule: a }], { now: MONDAY, days: 1 }), []);
});
