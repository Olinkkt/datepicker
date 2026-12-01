// Your week: typed time rows, the usual week, the curfew, and saving it to the server.
import { BUSY, DAY_END, DAY_START, FREE, MAYBE, formatTime, parseTime, readRange, weeklyRanges } from '../planner.js';
import { DAY_LONG, DAY_SHORT, ON_DAY, SAVE_DELAY_MS, api, capitalize, h, toast, view } from './core.js';
import { render } from './pages.js';
import { refreshCalendar } from './calendar.js';
import { reducedMotion } from './ideas.js';

let rowSeq = 0;
export const nextRowId = () => ++rowSeq;

export function newRow(day, kind = BUSY) {
  return { uid: nextRowId(), day, from: '', to: '', kind, note: '', error: '' };
}

export function rowFromRange(r) {
  return { uid: nextRowId(), day: r.day, from: formatTime(r.from), to: formatTime(r.to), kind: r.kind, note: r.note ?? '', error: '' };
}

/** The rows that read as a valid time range, as ranges; rows still being typed are left out. */
export function rangesFromRows(rows) {
  return rows.flatMap((row) => {
    const { range } = readRange(row.from, row.to);
    if (!range) return [];
    return [{ ...(row.day === undefined ? {} : { day: row.day }), ...range, kind: row.kind, note: row.note.trim() }];
  });
}

/** Mark rows that cannot be saved; returns true when every row is fine (empty rows are dropped). */
function checkRows(rows) {
  let ok = true;
  for (const row of rows) {
    const result = readRange(row.from, row.to);
    row.error = '';
    if (result.error) row.error = result.error;
    else if (result.incomplete && (row.from.trim() || row.to.trim() || row.note.trim())) row.error = 'Doplň začátek i konec, třeba 8:00 – 15:00.';
    if (row.error) ok = false;
  }
  return ok;
}

export function focusRow(uid) {
  document.querySelector(`[data-row="${uid}"] input`)?.focus();
}

/**
 * One "from – to, can't / depends, note" row; a date's own rows (`can`) can also say "I can then".
 * onChange runs on every keystroke; nothing re-renders.
 */
export function rangeRow(row, { onChange, onRemove, can = false }) {
  const error = h('p', { class: 'range__error', role: 'alert' }, row.error);
  const showCheck = () => {
    const result = readRange(row.from, row.to);
    row.error = result.error ?? '';
    error.textContent = row.error;
    wrap.classList.toggle('has-error', Boolean(row.error));
  };
  const time = (key, label, placeholder) =>
    h('input', {
      class: 'time',
      value: row[key],
      placeholder,
      inputmode: 'decimal',
      autocomplete: 'off',
      maxlength: 5,
      'aria-label': label,
      oninput: (e) => {
        row[key] = e.target.value;
        if (row.error) showCheck();
        onChange();
      },
      onblur: (e) => {
        // tidy what was typed ("1330", "8.30") into the usual form once the field is left
        const minutes = parseTime(row[key]);
        if (Number.isFinite(minutes)) {
          row[key] = formatTime(key === 'to' && minutes === 0 ? DAY_END : minutes);
          e.target.value = row[key];
        }
        if (row.from.trim() && row.to.trim()) showCheck();
      },
    });
  const note = h('input', {
    class: 'note',
    value: row.note,
    maxlength: 140,
    placeholder: notePlaceholder(row.kind),
    'aria-label': 'Poznámka',
    oninput: (e) => { row.note = e.target.value; onChange(); },
  });
  const wrap = h(
    'div',
    { class: `range${row.error ? ' has-error' : ''}`, dataset: { row: row.uid } },
    h('div', { class: 'range__times' }, time('from', 'Od', '8:00'), h('span', { 'aria-hidden': 'true' }, '–'), time('to', 'Do', '15:00')),
    h(
      'select',
      {
        class: 'kind',
        'aria-label': 'Co v tu dobu',
        onchange: (e) => {
          row.kind = e.target.value;
          note.placeholder = notePlaceholder(row.kind);
          onChange();
        },
      },
      can ? h('option', { value: FREE, selected: row.kind === FREE }, 'Můžu') : null,
      h('option', { value: BUSY, selected: row.kind === BUSY }, 'Nemůžu'),
      h('option', { value: MAYBE, selected: row.kind === MAYBE }, 'Záleží'),
    ),
    note,
    h('button', { type: 'button', class: 'icon-btn remove', 'aria-label': 'Smazat tento čas', onclick: onRemove }, '×'),
    error,
  );
  return wrap;
}

function notePlaceholder(kind) {
  if (kind === MAYBE) return 'Na čem to záleží?';
  if (kind === FREE) return 'Poznámka, třeba kino';
  return 'Poznámka, třeba škola';
}

// ---------------------------------------------------------------- the usual week

/** The usual week as a dropdown: one line when closed, the typed times when open. */
export function weeklyCard() {
  const first = !view.schedule.weeklySet;
  const open = view.weeklyOpen ?? false; // the first match asks for the usual week in a tap; this is the detailed form
  if (open && !view.weeklyRows) startWeeklyEdit();
  return h(
    'section',
    { class: `card weekly${open ? ' is-open' : ''}`, id: 'weekly' },
    h(
      'button',
      { type: 'button', class: 'wk-toggle', 'aria-expanded': String(open), 'aria-controls': 'weekly-body', onclick: () => (open ? finishWeekly() : openWeekly()) },
      h('span', { class: 'wk-toggle__title' }, first ? 'Jaký máš běžný týden?' : 'Tvůj běžný týden'),
      h('span', { class: 'wk-toggle__sum' }, open ? '' : weeklyShort()),
      h('span', { class: 'wk-toggle__chev', 'aria-hidden': 'true' }, '▾'),
    ),
    open ? weeklyEditor() : null,
  );
}

export function openWeekly() {
  if (view.weeklyClosing) return;
  startWeeklyEdit();
  view.weeklyOpen = true;
  render();
  animateWeekly('open');
}

const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
const WEEKLY_MS = 220;

/**
 * The usual week folding open or shut. The section is redrawn on every toggle, so a CSS transition never
 * sees a change; WAAPI animates the measured height instead (an accordion: height is the one layout
 * property worth animating here, kept short). Closing plays first and calls `done` to redraw it shut.
 */
function animateWeekly(direction, done = () => {}) {
  const body = document.getElementById('weekly-body');
  const chevron = document.querySelector('.wk-toggle__chev');
  if (!body) return done();
  const opening = direction === 'open';
  const fade = [{ opacity: 0 }, { opacity: 1 }];
  let frames = fade;
  if (!reducedMotion()) {
    const { marginTop } = getComputedStyle(body);
    const shut = { height: '0px', marginTop: '0px', opacity: 0 };
    const open = { height: `${body.offsetHeight}px`, marginTop, opacity: 1 };
    frames = [shut, open];
    chevron?.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(180deg)' }], {
      duration: WEEKLY_MS,
      easing: EASE_OUT,
      direction: opening ? 'normal' : 'reverse',
      fill: opening ? 'none' : 'forwards',
    });
  }
  body.style.overflow = 'hidden';
  if (!opening) view.weeklyClosing = true;
  const animation = body.animate(opening ? frames : [...frames].reverse(), {
    duration: reducedMotion() ? 150 : WEEKLY_MS,
    easing: reducedMotion() ? 'ease' : EASE_OUT,
    fill: opening ? 'none' : 'forwards', // a closing body stays shut until it is redrawn
  });
  animation.onfinish = () => {
    body.style.overflow = '';
    if (!opening) view.weeklyClosing = false;
    done();
  };
}

/** "Po, Út, St · večerka 22:00" */
function weeklyShort() {
  const days = DAY_SHORT.filter((_, wd) => weeklyRanges(view.schedule, wd).length);
  const parts = [days.length ? days.join(', ') : 'žádné pravidelné časy'];
  if (curfewText()) parts.push(`večerka ${curfewText()}`);
  return parts.join(' · ');
}

function startWeeklyEdit() {
  const c = view.schedule.curfew;
  view.curfewDraft = {
    weekday: c.weekday === null ? '' : formatTime(c.weekday),
    weekend: c.weekend === null ? '' : formatTime(c.weekend),
    error: '',
  };
  view.weeklyRows = [...view.schedule.weekly].sort((a, b) => a.day - b.day || a.from - b.from).map(rowFromRange);
}

function weeklyChanged() {
  view.schedule.weekly = rangesFromRows(view.weeklyRows);
  scheduleSave();
  refreshCalendar();
}

function finishWeekly() {
  view.weeklyRows = view.weeklyRows.filter((row) => row.from.trim() || row.to.trim() || row.note.trim());
  const curfewOk = checkCurfew();
  if (!checkRows(view.weeklyRows) || !curfewOk) {
    render();
    const bad = view.weeklyRows.find((row) => row.error);
    if (bad) focusRow(bad.uid);
    return;
  }
  view.schedule.weekly = rangesFromRows(view.weeklyRows);
  view.schedule.weeklySet = true;
  scheduleSave();
  refreshCalendar();
  if (view.weeklyClosing) return;
  const v = view;
  animateWeekly('close', () => {
    if (view !== v) return;
    v.weeklyOpen = false;
    v.weeklyRows = null;
    v.curfewDraft = null;
    render();
  });
}

function weeklyEditor() {
  if (!view.weeklyRows) startWeeklyEdit();
  const first = !view.schedule.weeklySet;
  const rows = view.weeklyRows;

  const days = DAY_LONG.map((name, wd) => {
    const mine = rows.filter((row) => row.day === wd);
    // the previous day's rows (read again on click, so what was typed since the last redraw counts)
    const before = wd > 0 ? rows.filter((row) => row.day === wd - 1) : [];
    const addRow = () => {
      const row = newRow(wd);
      rows.push(row);
      render();
      focusRow(row.uid);
    };
    const copyPrevious = () => {
      for (const row of before.filter((r) => r.from.trim() || r.to.trim())) rows.push({ ...row, uid: nextRowId(), day: wd, error: '' });
      weeklyChanged();
      render();
    };
    return h(
      'div',
      { class: 'wk-day' },
      h('p', { class: 'wk-day__name' }, capitalize(name)),
      h(
        'div',
        { class: 'wk-day__body' },
        mine.map((row) =>
          rangeRow(row, {
            onChange: weeklyChanged,
            onRemove: () => {
              rows.splice(rows.indexOf(row), 1);
              weeklyChanged();
              render();
            },
          }),
        ),
        h(
          'div',
          { class: 'wk-day__actions' },
          h('button', { type: 'button', class: 'link', onclick: addRow }, mine.length ? '+ Další čas' : '+ Přidat čas'),
          !mine.length && before.length ? h('button', { type: 'button', class: 'link', onclick: copyPrevious }, `Stejně jako ${ON_DAY[wd - 1]}`) : null,
        ),
      ),
    );
  });

  return h(
    'div',
    { class: 'wk-body', id: 'weekly-body' },
    h(
      'p',
      { class: 'muted' },
      'Napiš časy, kdy obvykle nemůžeš, třeba školu, práci nebo trénink. Platí to každý týden a jednotlivé dny pak změníš v kalendáři.',
    ),
    h('div', { class: 'wk-days' }, days),
    curfewEditor(),
    h(
      'div',
      { class: 'actions' },
      h('button', { type: 'button', class: 'btn primary go', onclick: finishWeekly }, 'Hotovo'),
      first && !rows.length ? h('button', { type: 'button', class: 'link', onclick: finishWeekly }, 'Nemám pravidelný rozvrh') : null,
    ),
  );
}

/** A modal enters from slightly below and smaller, centered (no trigger to grow from); the backdrop fades. */
export function animateDialog(dialog, opening) {
  const reduce = reducedMotion();
  const card = reduce ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'translateY(12px) scale(0.96)' }, { opacity: 1, transform: 'none' }];
  const options = { duration: opening ? 280 : 200, easing: reduce ? 'ease' : EASE_OUT, fill: opening ? 'none' : 'forwards' };
  const animation = dialog.animate(opening ? card : [...card].reverse(), options);
  try {
    dialog.animate(opening ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }], { ...options, pseudoElement: '::backdrop' });
  } catch {
    /* a browser without backdrop animation just shows it */
  }
  return animation.finished.catch(() => {});
}

function curfewText() {
  const { weekday: wd, weekend: we } = view.schedule.curfew;
  if (wd === null && we === null) return '';
  // an empty weekend field means the same as the other nights (planner.js curfewOn)
  if (we === null || we === wd) return `každý den ${formatTime(wd)}`;
  if (wd === null) return `pá a so ${formatTime(we)}`;
  return `ne–čt ${formatTime(wd)}, pá a so ${formatTime(we)}`;
}

/** Read one curfew field: minutes, null when empty (or 24:00), or NaN when it cannot be used. */
function readCurfew(text) {
  const minutes = parseTime(text);
  if (minutes === null || minutes === 0 || minutes === DAY_END) return null;
  if (Number.isNaN(minutes) || minutes <= DAY_START) return NaN;
  return minutes;
}

function checkCurfew() {
  const d = view.curfewDraft;
  if (!d) return true;
  const bad = [d.weekday, d.weekend].some((text) => Number.isNaN(readCurfew(text)));
  d.error = bad ? 'Napiš čas po 8:00, třeba 22:00. Prázdné pole znamená bez večerky.' : '';
  return !bad;
}

function curfewEditor() {
  const d = view.curfewDraft;
  const error = h('p', { class: 'range__error', role: 'alert' }, d.error);
  const field = (key, label, placeholder) =>
    h(
      'label',
      { class: 'curfew__field' },
      h('span', null, label),
      h('input', {
        class: 'time',
        value: d[key],
        placeholder,
        inputmode: 'decimal',
        autocomplete: 'off',
        maxlength: 5,
        oninput: (e) => {
          d[key] = e.target.value;
          const minutes = readCurfew(d[key]);
          if (!Number.isNaN(minutes)) {
            view.schedule.curfew[key] = minutes;
            scheduleSave();
            refreshCalendar();
          }
          if (d.error) { checkCurfew(); error.textContent = d.error; }
        },
        onblur: (e) => {
          const minutes = readCurfew(d[key]);
          if (Number.isFinite(minutes)) e.target.value = d[key] = formatTime(minutes);
          checkCurfew();
          error.textContent = d.error;
        },
      }),
    );
  return h(
    'div',
    { class: 'curfew' },
    h('h3', null, 'Večerka'),
    h('p', { class: 'muted' }, 'Do kolika musíš být doma? Po večerce tě kalendář nepočítá. Když to neřešíš, nech pole prázdná.'),
    h('div', { class: 'curfew__row' }, field('weekday', 'Neděle až čtvrtek', 'např. 22:00'), field('weekend', 'Pátek a sobota', 'stejně')),
    error,
  );
}

// ---------------------------------------------------------------- saving

function setSaveState(v, state) {
  const before = v.saveState;
  v.saveState = state;
  if (view !== v) return;
  // typing shows nothing; a finished save says so briefly, a failed one stays until it works
  if (state === 'saved' && before !== 'saved') toast('Změny uloženy', 'saved', 1600);
  else if (state === 'error') toast('Nepodařilo se uložit – zkouším to znovu…', 'error', 0);
}

export function scheduleSave() {
  const v = view;
  v.dirty = true;
  setSaveState(v, 'pending');
  clearTimeout(v.saveTimer);
  v.saveTimer = setTimeout(() => saveNow(v), SAVE_DELAY_MS);
}

async function saveNow(v) {
  if (v.saving) {
    v.saveAgain = true;
    return;
  }
  v.saving = true;
  v.dirty = false;
  setSaveState(v, 'saving');
  try {
    await api(`/couples/${v.code}/members/${v.meId}/schedule`, { method: 'PUT', body: v.schedule });
    setSaveState(v, v.dirty ? 'pending' : 'saved');
  } catch {
    v.dirty = true;
    setSaveState(v, 'error');
    clearTimeout(v.saveTimer);
    if (view === v) v.saveTimer = setTimeout(() => saveNow(v), 4000);
  } finally {
    v.saving = false;
    if (v.saveAgain) {
      v.saveAgain = false;
      saveNow(v);
    }
  }
}

/** When the page is hidden or left, send unsaved changes even if the page goes away. */
export function flushOnLeave() {
  const v = view;
  if (!v?.meId || !v.dirty) return;
  clearTimeout(v.saveTimer);
  fetch(`/api/couples/${v.code}/members/${v.meId}/schedule`, {
    method: 'PUT',
    keepalive: true,
    headers: { 'Content-Type': 'application/json' }, // the session cookie says who it is
    body: JSON.stringify(v.schedule),
  }).then((res) => {
    if (res.ok && !v.saving) {
      v.dirty = false;
      setSaveState(v, 'saved');
    }
  }, () => {});
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) flushOnLeave();
});
window.addEventListener('pagehide', flushOnLeave);
