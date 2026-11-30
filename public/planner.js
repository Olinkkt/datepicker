// Shared planning logic: used by the browser app and by the Node tests.
// No DOM access in this file.

export const FREE = 'free';
export const MAYBE = 'maybe';
export const BUSY = 'busy';

// Hours shown in the planner: slot 8 means 8:00–9:00, the last slot is 23:00–24:00.
export const FIRST_HOUR = 8;
export const LAST_HOUR = 24;
export const HOURS = Array.from({ length: LAST_HOUR - FIRST_HOUR }, (_, i) => FIRST_HOUR + i);

// A window this long counts as "enough for a date"; longer ones don't rank higher.
const ENOUGH_HOURS = 4;

export const pad = (n) => String(n).padStart(2, '0');

export function dateKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 0 = Monday … 6 = Sunday */
export function weekday(date) {
  return (date.getDay() + 6) % 7;
}

export function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function addDays(date, days) {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

export function startOfWeek(date) {
  const d = startOfDay(date);
  return addDays(d, -weekday(d));
}

export const slotKey = (date, hour) => `${dateKey(date)}T${pad(hour)}`;
export const weeklyKey = (wd, hour) => `${wd}T${pad(hour)}`;
export const weeklyNoteKey = (wd) => `w${wd}`;

export function emptySchedule() {
  return { slots: {}, weekly: {}, notes: {} };
}

export function normalizeSchedule(schedule) {
  return {
    slots: { ...(schedule?.slots ?? {}) },
    weekly: { ...(schedule?.weekly ?? {}) },
    notes: { ...(schedule?.notes ?? {}) },
  };
}

/** State from the repeating weekly schedule only. */
export function weeklyStateAt(schedule, wd, hour) {
  return schedule?.weekly?.[weeklyKey(wd, hour)] ?? FREE;
}

/** Effective state for a concrete date: a date-specific entry wins over the weekly one. */
export function stateAt(schedule, date, hour) {
  return schedule?.slots?.[slotKey(date, hour)] ?? weeklyStateAt(schedule, weekday(date), hour);
}

/** True when the state on this date comes from the weekly schedule, not a date-specific entry. */
export function isInherited(schedule, date, hour) {
  return !(slotKey(date, hour) in (schedule?.slots ?? {})) && weeklyStateAt(schedule, weekday(date), hour) !== FREE;
}

/** Set the state for one hour on a concrete date. Stores only what differs from the weekly schedule. */
export function setSlot(schedule, date, hour, state) {
  const key = slotKey(date, hour);
  if (state === weeklyStateAt(schedule, weekday(date), hour)) delete schedule.slots[key];
  else schedule.slots[key] = state;
}

export function setWeekly(schedule, wd, hour, state) {
  const key = weeklyKey(wd, hour);
  if (state === FREE) delete schedule.weekly[key];
  else schedule.weekly[key] = state;
}

/** Note explaining a "depends" for a date, falling back to the weekly note for that weekday. */
export function noteFor(schedule, date) {
  const notes = schedule?.notes ?? {};
  return (notes[dateKey(date)] || notes[weeklyNoteKey(weekday(date))] || '').trim();
}

export function combine(states) {
  if (states.includes(BUSY)) return BUSY;
  if (states.includes(MAYBE)) return MAYBE;
  return FREE;
}

function runs(row, keep) {
  const out = [];
  let start = -1;
  row.forEach((cell, i) => {
    if (keep(cell)) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      out.push(row.slice(start, i));
      start = -1;
    }
  });
  if (start >= 0) out.push(row.slice(start));
  return out;
}

const longest = (list) => list.reduce((best, r) => (r.length > best.length ? r : best));

function bestWindow(row, minHours, peopleCount) {
  const free = runs(row, (c) => c.combined === FREE).filter((r) => r.length >= minHours);
  if (free.length) {
    const r = longest(free);
    return { status: FREE, start: r[0].hour, end: r.at(-1).hour + 1, hours: r.length, dependsOn: [] };
  }
  const open = runs(row, (c) => c.combined !== BUSY).filter((r) => r.length >= minHours);
  if (open.length) {
    const r = longest(open);
    const dependsOn = [];
    for (let p = 0; p < peopleCount; p++) {
      if (r.some((c) => c.states[p] === MAYBE)) dependsOn.push(p);
    }
    return { status: MAYBE, start: r[0].hour, end: r.at(-1).hour + 1, hours: r.length, dependsOn };
  }
  return null;
}

/**
 * Find the best days for everyone in `people` ([{ name, schedule }]).
 * A day's best window is its longest stretch where nobody is busy (at least `minHours`).
 * Days where everyone is surely free rank above days that "depend";
 * then longer windows win (up to ENOUGH_HOURS), then the sooner day.
 */
export function findBestDays(people, { now = new Date(), days = 28, minHours = 2, limit = 5 } = {}) {
  const today = startOfDay(now);
  const found = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(today, i);
    const firstHour = i === 0 ? Math.max(FIRST_HOUR, now.getHours() + 1) : FIRST_HOUR;
    const row = [];
    for (let hour = firstHour; hour < LAST_HOUR; hour++) {
      const states = people.map((p) => stateAt(p.schedule, date, hour));
      row.push({ hour, states, combined: combine(states) });
    }
    const best = bestWindow(row, minHours, people.length);
    if (!best) continue;
    const dependsOn = best.dependsOn.map((p) => ({ name: people[p].name, note: noteFor(people[p].schedule, date) }));
    found.push({ date, ...best, dependsOn });
  }
  const rank = (d) => (d.status === FREE ? 0 : 1);
  found.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      Math.min(b.hours, ENOUGH_HOURS) - Math.min(a.hours, ENOUGH_HOURS) ||
      a.date - b.date,
  );
  return found.slice(0, limit);
}
