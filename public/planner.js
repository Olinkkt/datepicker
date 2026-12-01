// Shared planning logic: used by the browser app, the server (data migration) and the Node tests.
// No DOM access in this file. Times are minutes after midnight: 8:00 is 480, midnight at the end is 1440.

export const FREE = 'free';
export const MAYBE = 'maybe';
export const BUSY = 'busy';
export const CUSTOM = 'custom';

/** The part of the day a date can happen in, and how long a window must be to count. */
export const DAY_START = 8 * 60;
export const DAY_END = 24 * 60;
export const MIN_WINDOW = 2 * 60;
/** A window inside times someone typed as "can" on that date counts from one hour: they asked for it. */
export const MIN_CHOSEN_WINDOW = 60;
// A window this long is "enough for a date"; longer ones don't rank higher.
const ENOUGH = 4 * 60;

export const pad = (n) => String(n).padStart(2, '0');

export function dateKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function parseDateKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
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

/** The Monday that starts the week of `date`. */
export function startOfWeek(date) {
  const d = startOfDay(date);
  return addDays(d, -weekday(d));
}

// ---------------------------------------------------------------- typed times

/**
 * Read a typed time: "8", "8:30", "8.30", "8,30", "8 30", "830", "1430", "24:00".
 * Returns minutes after midnight, null for an empty field, NaN for anything else.
 */
export function parseTime(text) {
  const t = String(text ?? '').trim().replace(/\s*h$/i, '');
  if (!t) return null;
  const m = t.match(/^(\d{1,2})(?:\s*[:.,\s]\s*(\d{2}))?$/) || t.match(/^(\d{1,2})(\d{2})$/);
  if (!m) return NaN;
  const hours = Number(m[1]);
  const minutes = m[2] === undefined ? 0 : Number(m[2]);
  if (hours > 24 || minutes > 59 || (hours === 24 && minutes > 0)) return NaN;
  return hours * 60 + minutes;
}

export function formatTime(minutes) {
  return `${Math.floor(minutes / 60)}:${pad(minutes % 60)}`;
}

/**
 * Read a typed "from – to" pair. Returns { range: { from, to } }, { incomplete: true } while a field is
 * empty, or { error } with a message to show. An end of 0:00 means midnight at the end of the day.
 */
export function readRange(fromText, toText) {
  const from = parseTime(fromText);
  const typedTo = parseTime(toText);
  if (from === null || typedTo === null) return { incomplete: true };
  if (Number.isNaN(from) || Number.isNaN(typedTo)) return { error: 'Napiš čas jako 8:00 nebo 14:30.' };
  const to = typedTo === 0 ? DAY_END : typedTo;
  if (from >= DAY_END) return { error: 'Začátek může být nejpozději 23:59.' };
  if (to <= from) return { error: 'Konec musí být po začátku, nejpozději ve 24:00.' };
  return { range: { from, to } };
}

// ---------------------------------------------------------------- schedules

/**
 * A person's schedule:
 *   weekly     [{ day: 0-6, from, to, kind: 'busy' | 'maybe', note }]  the usual week, repeats every week
 *   days       { 'YYYY-MM-DD': { mode, note?, ranges? } }              one date set by hand:
 *              mode 'free' (all day free), 'busy', 'maybe' (all day), or 'custom' (only its ranges apply)
 *   weeklySet  true once the person has filled in (or skipped) the usual week
 */
export function emptySchedule() {
  return { weekly: [], days: {}, weeklySet: false, curfew: { weekday: null, weekend: null } };
}

/** Friday and Saturday nights use the weekend curfew; every other night the weekday one. */
export const WEEKEND_NIGHTS = [4, 5];

/** The time someone has to be home by on a date (minutes), or null. */
export function curfewOn(schedule, date) {
  const c = schedule?.curfew;
  if (!c) return null;
  const value = WEEKEND_NIGHTS.includes(weekday(date)) ? c.weekend ?? c.weekday : c.weekday;
  return Number.isInteger(value) && value > 0 && value < DAY_END ? value : null;
}

export function normalizeSchedule(schedule) {
  const weekly = Array.isArray(schedule?.weekly) ? schedule.weekly.map((r) => ({ ...r })) : [];
  const days = {};
  const source = schedule?.days;
  if (source && typeof source === 'object' && !Array.isArray(source)) {
    for (const [key, entry] of Object.entries(source)) {
      days[key] = { ...entry, ...(Array.isArray(entry.ranges) ? { ranges: entry.ranges.map((r) => ({ ...r })) } : {}) };
    }
  }
  const curfew = { weekday: schedule?.curfew?.weekday ?? null, weekend: schedule?.curfew?.weekend ?? null };
  return { weekly, days, weeklySet: Boolean(schedule?.weeklySet), curfew };
}

const byStart = (a, b) => a.from - b.from || a.to - b.to;

export function weeklyRanges(schedule, wd) {
  return (schedule?.weekly ?? []).filter((r) => r.day === wd).sort(byStart);
}

export function dayEntry(schedule, date) {
  return schedule?.days?.[dateKey(date)] ?? null;
}

/** The ranges someone set for a date: the date's own entry when it has one, else the usual week. */
export function ownRangesOn(schedule, date) {
  const entry = dayEntry(schedule, date);
  if (!entry) return weeklyRanges(schedule, weekday(date));
  if (entry.mode === FREE) return [];
  if (entry.mode === BUSY || entry.mode === MAYBE) return [{ from: 0, to: DAY_END, kind: entry.mode, note: entry.note ?? '' }];
  return [...(entry.ranges ?? [])].sort(byStart);
}

/** Everything that applies on a date: the own ranges plus the curfew (busy from it until midnight). */
export function rangesOn(schedule, date) {
  const ranges = ownRangesOn(schedule, date);
  const curfew = curfewOn(schedule, date);
  if (curfew === null) return ranges;
  return [...ranges, { from: curfew, to: DAY_END, kind: BUSY, note: 'večerka', curfew: true }].sort(byStart);
}

export function combine(states) {
  if (states.includes(BUSY)) return BUSY;
  if (states.includes(MAYBE)) return MAYBE;
  return FREE;
}

function stateIn(ranges, from, to) {
  // "can" ranges on a date (kind FREE) mean only then: everything outside them is busy
  const can = ranges.filter((r) => r.kind === FREE);
  if (can.length && !can.some((r) => r.from <= from && r.to >= to)) return BUSY;
  let state = FREE;
  for (const r of ranges) {
    if (r.kind !== FREE && r.from < to && r.to > from) {
      if (r.kind === BUSY) return BUSY;
      state = MAYBE;
    }
  }
  return state;
}

/** Cut [start, end) at every range edge, so each piece has one state per person. */
export function segments(people, date, start = DAY_START, end = DAY_END) {
  const ranges = people.map((p) => rangesOn(p.schedule, date));
  const cuts = new Set([start, end]);
  for (const list of ranges) {
    for (const r of list) {
      if (r.from > start && r.from < end) cuts.add(r.from);
      if (r.to > start && r.to < end) cuts.add(r.to);
    }
  }
  const points = [...cuts].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < points.length - 1; i++) {
    const states = ranges.map((list) => stateIn(list, points[i], points[i + 1]));
    out.push({ from: points[i], to: points[i + 1], states, combined: combine(states) });
  }
  return out;
}

function runs(segs, keep) {
  const out = [];
  let current = null;
  for (const s of segs) {
    if (!keep(s)) {
      current = null;
    } else if (current) {
      current.to = s.to;
      current.segs.push(s);
    } else {
      current = { from: s.from, to: s.to, segs: [s] };
      out.push(current);
    }
  }
  return out;
}

const longest = (list) => list.reduce((best, w) => (w.to - w.from > best.to - best.from ? w : best));

/** Whether someone said on this very date that they can: the whole day ("Můžu") or typed "can" times. */
function chosenBy(person, date) {
  const entry = dayEntry(person.schedule, date);
  if (!entry) return false;
  return entry.mode === FREE || (entry.mode === CUSTOM && (entry.ranges ?? []).some((r) => r.kind === FREE));
}

function notesIn(ranges, from, to) {
  const notes = ranges.filter((r) => r.kind === MAYBE && r.from < to && r.to > from).map((r) => (r.note ?? '').trim());
  return [...new Set(notes.filter(Boolean))].join(', ');
}

/**
 * The plan for one day and everyone in `people` ([{ name, schedule }]): its best window, or null.
 * The best window is the longest stretch where everyone is surely free (2 hours or more, 1 hour when
 * someone typed "can" times for the date); without one, the longest stretch where nobody is busy but
 * someone's answer is "depends". `chosen` says someone marked this very date as one they can.
 */
export function dayPlan(people, date, now = new Date()) {
  const day = startOfDay(date);
  const today = startOfDay(now);
  if (day < today) return { date: day, past: true, best: null };
  let start = DAY_START;
  if (day.getTime() === today.getTime()) {
    start = Math.max(DAY_START, Math.ceil((now.getHours() * 60 + now.getMinutes()) / 30) * 30);
  }
  if (DAY_END - start < MIN_WINDOW) return { date: day, past: false, best: null };

  const chosen = people.some((p) => chosenBy(p, day));
  const typedCan = people.some((p) => ownRangesOn(p.schedule, day).some((r) => r.kind === FREE));
  const minimum = typedCan ? MIN_CHOSEN_WINDOW : MIN_WINDOW;
  const segs = segments(people, day, start, DAY_END);
  const free = runs(segs, (s) => s.combined === FREE).filter((w) => w.to - w.from >= minimum);
  if (free.length) {
    const w = longest(free);
    return { date: day, past: false, best: { status: FREE, from: w.from, to: w.to, dependsOn: [], chosen } };
  }
  const open = runs(segs, (s) => s.combined !== BUSY).filter((w) => w.to - w.from >= minimum);
  if (open.length) {
    const w = longest(open);
    const dependsOn = people.flatMap((p, i) =>
      w.segs.some((s) => s.states[i] === MAYBE) ? [{ name: p.name, note: notesIn(rangesOn(p.schedule, day), w.from, w.to) }] : [],
    );
    return { date: day, past: false, best: { status: MAYBE, from: w.from, to: w.to, dependsOn, chosen } };
  }
  return { date: day, past: false, best: null };
}

/**
 * The best days in the next `days` days: days when everyone is surely free first, then days someone
 * marked as ones they can, then longer windows (up to 4 hours), then the sooner day.
 * Each item: { date, status, from, to, dependsOn, chosen }.
 */
export function findBestDays(people, { now = new Date(), days = 28, limit = 5 } = {}) {
  const today = startOfDay(now);
  const found = [];
  for (let i = 0; i < days; i++) {
    const plan = dayPlan(people, addDays(today, i), now);
    if (plan.best) found.push({ date: plan.date, ...plan.best });
  }
  const rank = (d) => (d.status === FREE ? 0 : 1);
  const chosen = (d) => (d.chosen ? 0 : 1);
  const length = (d) => Math.min(d.to - d.from, ENOUGH);
  found.sort((a, b) => rank(a) - rank(b) || chosen(a) - chosen(b) || length(b) - length(a) || a.date - b.date);
  return found.slice(0, limit);
}

// ---------------------------------------------------------------- a time to suggest for a match

/** When a date usually starts: after work on weekdays, after lunch at the weekend. */
export const PREFERRED_START = { weekday: 17 * 60, weekend: 14 * 60 };
export const SUGGESTED_LENGTH = 2 * 60;

/**
 * The start to suggest inside a free window: the preferred start of that day when the window has room
 * for a date after it, else as late as still leaves a whole date, but never before the window opens.
 */
export function suggestedStart(date, from, to) {
  const preferred = weekday(date) >= 5 ? PREFERRED_START.weekend : PREFERRED_START.weekday;
  const latest = Math.max(from, to - SUGGESTED_LENGTH);
  return Math.min(Math.max(from, preferred), latest);
}

/**
 * Times to suggest for a match, soonest first: days when everyone is surely free, then the "depends" ones.
 * Days in `taken` (date keys that already have a date) are skipped. Each item: { date, status, from, to, start, dependsOn }.
 */
export function suggestSlots(people, { now = new Date(), days = 28, limit = 5, taken = new Set() } = {}) {
  const found = findBestDays(people, { now, days, limit: days }).filter((d) => !taken.has(dateKey(d.date)));
  const rank = (d) => (d.status === FREE ? 0 : 1);
  found.sort((a, b) => rank(a) - rank(b) || a.date - b.date);
  return found.slice(0, limit).map((d) => ({ ...d, start: suggestedStart(d.date, d.from, d.to) }));
}
