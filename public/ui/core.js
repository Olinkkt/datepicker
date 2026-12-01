// Shared by every part of the app: the open page's state, building elements, talking to the server, toasts, words and dates.
import { BUSY, DAY_END, FREE, MAYBE, formatTime, startOfDay, weekday } from '../planner.js';
import { DOUBLE, kindOf } from '../spaces.js';

const app = document.getElementById('app');

export const DAY_SHORT = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'];
export const DAY_LONG = ['pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota', 'neděle'];
export const ON_DAY = ['v pondělí', 'v úterý', 've středu', 've čtvrtek', 'v pátek', 'v sobotu', 'v neděli'];
export const MONTHS = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];
export const MONTHS_SHORT = ['led', 'úno', 'bře', 'dub', 'kvě', 'čvn', 'čvc', 'srp', 'zář', 'říj', 'lis', 'pro'];
export const MY_KIND = { [FREE]: 'můžu', [BUSY]: 'nemůžu', [MAYBE]: 'záleží' };
export const THEIR_KIND = { [FREE]: 'může', [BUSY]: 'nemůže', [MAYBE]: 'záleží' };
// tapping the pressed one again goes back to the usual week; custom times live behind a link
export const DAY_MODES = [
  { mode: FREE, label: 'Můžu' },
  { mode: BUSY, label: 'Nemůžu' },
  { mode: MAYBE, label: 'Záleží' },
];
export const POLL_MS = 10_000;
export const SAVE_DELAY_MS = 700;
export const PLAN_DAYS = 28;
export const WEEKS = 6; // the calendar shows six weeks from the current one

export let view = null; // state of the open couple page, null on the landing page
export const setView = (v) => {
  view = v;
};
export let account = { user: null, spaces: [] }; // who is signed in, and their spaces: [{ code, memberId, kind }]

// ---------------------------------------------------------------- helpers

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2).toLowerCase(), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const child of [children].flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

export function heart(className = 'heart') {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  // the drawn heart spans y 5–21, so the box starts at 1 to put it in the middle (centered next to text)
  svg.setAttribute('viewBox', '0 1 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', className);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M12 21s-8.5-5.3-8.5-11.4A4.9 4.9 0 0 1 12 6.6a4.9 4.9 0 0 1 8.5 3c0 6.1-8.5 11.4-8.5 11.4z');
  svg.append(path);
  return svg;
}

/** Replace the page content; skips null/false so optional sections can be written inline. */
export function mount(...nodes) {
  app.replaceChildren();
  append(app, nodes);
}

let enterTimer = null;

/** Read a one-shot flag on the view (an animation that should play once) and clear it. */
export function takeFlag(name) {
  const on = Boolean(view?.[name]);
  if (view) view[name] = false;
  return on;
}

/** The first draw of a page: the cards rise in one after another (later redraws stay still). */
export function enterOnce() {
  app.classList.remove('is-entering');
  void app.offsetWidth; // restart the animation if a page follows another quickly
  app.classList.add('is-entering');
  clearTimeout(enterTimer);
  enterTimer = setTimeout(() => app.classList.remove('is-entering'), 800);
}

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    // signed out (logged out elsewhere, or the session ran out): the login page takes over
    location.reload();
    return new Promise(() => {});
  }
  if (!res.ok) {
    const err = new Error(data.error || 'Něco se pokazilo. Zkus to prosím znovu.');
    err.status = res.status;
    throw err;
  }
  return data;
}

/** Reads who is signed in and their spaces again. */
export async function loadAccount() {
  account = await api('/me');
  return account;
}

export const storage = {
  get(key) {
    try { return localStorage.getItem(`kdy-na-rande:${key}`); } catch { return null; }
  },
  set(key, value) {
    try {
      if (value == null) localStorage.removeItem(`kdy-na-rande:${key}`);
      else localStorage.setItem(`kdy-na-rande:${key}`, value);
    } catch { /* private mode etc. – the app still works for this visit */ }
  },
};

// One small message at the bottom of the screen: "saved", a failed save, a new match.
const toastEl = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' });
document.body.append(toastEl);
let toastTimer = null;

/** Show `text` for `ms` milliseconds (0 = until the next message); `toast(null)` hides it. */
export function toast(text, kind = '', ms = 2000) {
  clearTimeout(toastTimer);
  if (text === null) {
    toastEl.classList.remove('is-shown');
    return;
  }
  toastEl.textContent = text;
  toastEl.className = `toast ${kind} is-shown`;
  if (ms) toastTimer = setTimeout(() => toastEl.classList.remove('is-shown'), ms);
}

export const fmtDate = (d) => `${d.getDate()}. ${d.getMonth() + 1}.`;
const fmtEnd = (minutes) => (minutes >= DAY_END ? 'půlnoc' : formatTime(minutes));
export const timeRange = (from, to) => `${formatTime(from)} – ${fmtEnd(to)}`;
export const capitalize = (s) => s.charAt(0).toLocaleUpperCase('cs') + s.slice(1);
export const dayTitle = (date) => `${capitalize(DAY_LONG[weekday(date)])} ${fmtDate(date)}`;
export const isWholeDay = (r) => r.from <= 0 && r.to >= DAY_END;

export function durationLabel(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (rest) return `${hours} h ${rest} min`;
  if (hours === 1) return '1 hodina';
  return hours < 5 ? `${hours} hodiny` : `${hours} hodin`;
}

export function relativeDay(date) {
  const diff = Math.round((startOfDay(date) - startOfDay(new Date())) / 86_400_000);
  if (diff === 0) return 'dnes';
  if (diff === 1) return 'zítra';
  if (diff === 2) return 'pozítří';
  return `za ${diff} ${diff < 5 ? 'dny' : 'dní'}`;
}

/** "Anna", "Anna a Tomáš", "Anna, Eva a Petr" */
export function joinNames(names) {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} a ${names.at(-1)}`;
}

export function namesLabel(members) {
  return joinNames(members.map((m) => m.name));
}

/** What a space is called: its own name, "Anna a Tomáš + Eva a Petr", or the names. */
export function spaceTitle(c) {
  if (c.title) return c.title;
  if (kindOf(c) === DOUBLE) {
    return [0, 1].map((pair) => namesLabel(c.members.filter((m) => m.pair === pair))).filter(Boolean).join(' + ');
  }
  return namesLabel(c.members);
}

export const others = () => view.couple.members.filter((m) => m.id !== view.meId);
/** "oba" for two people, "všichni" for more */
export const everyone = () => (view.couple.members.length > 2 ? 'všichni' : 'oba');
export const Everyone = () => capitalize(everyone());
/** "Tomáš" when there is one other person, "ostatní" when there are more */
export const theOthers = () => (others().length === 1 ? others()[0].name : 'ostatní');

/** "nemůžu 8:00 – 15:00 (škola)" from my side, "nemůže …" from someone else's. */
export function rangeText(r, words = MY_KIND) {
  if (r.curfew) return `večerka ${formatTime(r.from)}`;
  const when = isWholeDay(r) ? 'celý den' : timeRange(r.from, r.to);
  return `${words[r.kind]} ${when}${r.note ? ` (${r.note})` : ''}`;
}

/** Run an async form action with the button disabled and errors shown in `errorEl`. */
export async function submitting(form, errorEl, action) {
  const button = form.querySelector('button[type=submit]');
  button.disabled = true;
  errorEl.textContent = '';
  try {
    await action();
  } catch (err) {
    errorEl.textContent = err.message;
  } finally {
    button.disabled = false;
  }
}
