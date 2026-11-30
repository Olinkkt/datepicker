// One-time conversion of schedules saved by the first version, which stored hour slots:
//   weekly { '0T08': 'busy' }, slots { '2026-12-03T18': 'maybe' }, notes { '2026-12-03': '…', w0: '…' }
// into the current shape: weekly time ranges and per-date entries (see public/planner.js).
import { pad, parseDateKey, weekday } from '../public/planner.js';

const FIRST_HOUR = 8; // the old planner showed 8:00 to midnight
const LAST_HOUR = 24;
const MAX_NOTE = 140;

export function isOldSchedule(s) {
  return Boolean(s) && (s.slots !== undefined || s.notes !== undefined || (s.weekly != null && !Array.isArray(s.weekly)));
}

/** Join consecutive hours with the same state into ranges; free hours are left out. */
function toRanges(stateAtHour, note) {
  const out = [];
  let current = null;
  for (let h = FIRST_HOUR; h < LAST_HOUR; h++) {
    const kind = stateAtHour(h);
    if (kind !== 'busy' && kind !== 'maybe') {
      current = null;
    } else if (current && current.kind === kind) {
      current.to = (h + 1) * 60;
    } else {
      current = { from: h * 60, to: (h + 1) * 60, kind, note: kind === 'maybe' ? note : '' };
      out.push(current);
    }
  }
  return out;
}

const cleanNote = (text) => String(text ?? '').trim().slice(0, MAX_NOTE);

export function migrateSchedule(old) {
  const oldWeekly = old.weekly && !Array.isArray(old.weekly) ? old.weekly : {};
  const slots = old.slots ?? {};
  const notes = old.notes ?? {};

  const weekly = [];
  for (let d = 0; d < 7; d++) {
    const note = cleanNote(notes[`w${d}`]);
    for (const r of toRanges((h) => oldWeekly[`${d}T${pad(h)}`], note)) weekly.push({ day: d, ...r });
  }

  const dates = new Set(Object.keys(slots).map((k) => k.slice(0, 10)));
  for (const key of Object.keys(notes)) if (/^\d{4}-\d{2}-\d{2}$/.test(key)) dates.add(key);

  const days = {};
  for (const key of [...dates].sort()) {
    const d = weekday(parseDateKey(key));
    const state = (h) => slots[`${key}T${pad(h)}`] ?? oldWeekly[`${d}T${pad(h)}`] ?? 'free';
    const note = cleanNote(notes[key] || notes[`w${d}`]);
    const ranges = toRanges(state, note);
    const usual = weekly.filter((r) => r.day === d).map(({ day, ...r }) => r);
    if (JSON.stringify(ranges) === JSON.stringify(usual)) continue; // the date was just the usual week

    const hours = Array.from({ length: LAST_HOUR - FIRST_HOUR }, (_, i) => state(FIRST_HOUR + i));
    const all = (kind) => hours.every((s) => s === kind);
    if (all('busy')) days[key] = { mode: 'busy' };
    else if (all('maybe')) days[key] = note ? { mode: 'maybe', note } : { mode: 'maybe' };
    else if (!ranges.length) days[key] = { mode: 'free' };
    else days[key] = { mode: 'custom', ranges };
  }

  return { weekly, days, weeklySet: weekly.length > 0 };
}

/** Convert every old schedule in the store's data in place. Returns how many were converted. */
export function migrateData(data) {
  let converted = 0;
  for (const couple of Object.values(data?.couples ?? {})) {
    for (const [id, schedule] of Object.entries(couple.schedules ?? {})) {
      if (isOldSchedule(schedule)) {
        couple.schedules[id] = migrateSchedule(schedule);
        converted++;
      }
    }
  }
  return converted;
}
