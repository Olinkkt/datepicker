import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { migrateSchedule } from '../src/migrate.js';
import { createStore } from '../src/app.js';

// 7 December 2026 is a Monday, so the 9th is a Wednesday (2), the 10th a Thursday (3), the 11th a Friday (4)
const allDay = (date, state) => Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`${date}T${String(8 + i).padStart(2, '0')}`, state]));

const OLD = {
  weekly: { '0T08': 'busy', '0T09': 'busy', '0T10': 'busy', '2T18': 'maybe', '2T19': 'maybe' },
  slots: {
    '2026-12-09T18': 'free', // Wednesday's usual "depends" taken back: the whole day is free
    '2026-12-09T19': 'free',
    ...allDay('2026-12-10', 'busy'), // Thursday: can't at all
    '2026-12-11T20': 'maybe', // Friday: one "depends" hour with a note
  },
  notes: { w2: 'trénink', '2026-12-11': 'možná' },
};

test('hour slots become time ranges and per-date entries', () => {
  assert.deepEqual(migrateSchedule(OLD), {
    weekly: [
      { day: 0, from: 480, to: 660, kind: 'busy', note: '' },
      { day: 2, from: 1080, to: 1200, kind: 'maybe', note: 'trénink' },
    ],
    days: {
      '2026-12-09': { mode: 'free' },
      '2026-12-10': { mode: 'busy' },
      '2026-12-11': { mode: 'custom', ranges: [{ from: 1200, to: 1260, kind: 'maybe', note: 'možná' }] },
    },
    weeklySet: true,
  });
});

test('dates that only repeat the usual week get no entry of their own', () => {
  const s = migrateSchedule({ weekly: { '0T08': 'busy' }, slots: { '2026-12-07T08': 'busy' }, notes: {} });
  assert.deepEqual(s.days, {});
  assert.equal(migrateSchedule({ weekly: {}, slots: {}, notes: {} }).weeklySet, false);
});

test('an empty database takes in the old JSON file once, converted, and leaves the file as it was', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'datepicker-'));
  try {
    const json = path.join(dir, 'db.json');
    const db = path.join(dir, 'datepicker.db');
    const before = JSON.stringify({ couples: { ABCD2345: { code: 'ABCD2345', members: [{ id: 'm1', name: 'Anna' }], schedules: { m1: OLD } } } });
    await writeFile(json, before);

    const store = await createStore(db, { importFrom: json });
    assert.deepEqual(store.data.couples.ABCD2345.schedules.m1, migrateSchedule(OLD));
    await store.close();
    assert.equal(await readFile(json, 'utf8'), before, 'the old file stays as a backup');

    // opened again, it reads the database; a changed JSON file no longer matters
    await writeFile(json, JSON.stringify({ couples: {} }));
    const again = await createStore(db, { importFrom: json });
    assert.deepEqual(Object.keys(again.data.couples), ['ABCD2345']);
    assert.deepEqual(again.data.couples.ABCD2345.schedules.m1, migrateSchedule(OLD));
    // a change saved and a space removed are there after a restart
    again.data.couples.ABCD2345.title = 'Nový';
    again.data.couples.WXYZ2345 = { code: 'WXYZ2345', members: [], schedules: {} };
    again.save();
    delete again.data.couples.WXYZ2345;
    again.save();
    await again.close();
    const third = await createStore(db);
    assert.deepEqual(Object.keys(third.data.couples), ['ABCD2345']);
    assert.equal(third.data.couples.ABCD2345.title, 'Nový');
    await third.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
