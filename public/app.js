import {
  BUSY, CUSTOM, DAY_END, DAY_START, FREE, MAYBE,
  addDays, curfewOn, dateKey, dayEntry, dayPlan, findBestDays, formatTime, normalizeSchedule, ownRangesOn, parseDateKey,
  parseTime, rangesOn, readRange, startOfDay, startOfWeek, weekday, weeklyRanges,
} from './planner.js';

const app = document.getElementById('app');

const DAY_SHORT = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'];
const DAY_LONG = ['pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota', 'neděle'];
const ON_DAY = ['v pondělí', 'v úterý', 've středu', 've čtvrtek', 'v pátek', 'v sobotu', 'v neděli'];
const MONTHS = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];
const MONTHS_SHORT = ['led', 'úno', 'bře', 'dub', 'kvě', 'čvn', 'čvc', 'srp', 'zář', 'říj', 'lis', 'pro'];
const MY_KIND = { [FREE]: 'můžu', [BUSY]: 'nemůžu', [MAYBE]: 'záleží' };
const THEIR_KIND = { [FREE]: 'může', [BUSY]: 'nemůže', [MAYBE]: 'záleží' };
const DAY_MODES = [
  { mode: null, label: 'Jako obvykle' },
  { mode: FREE, label: 'Můžu' },
  { mode: BUSY, label: 'Nemůžu' },
  { mode: MAYBE, label: 'Záleží' },
  { mode: CUSTOM, label: 'Vlastní časy' },
];
const POLL_MS = 10_000;
const SAVE_DELAY_MS = 700;
const PLAN_DAYS = 28;
const WEEKS = 6; // the calendar shows six weeks from the current one

let view = null; // state of the open couple page, null on the landing page

// ---------------------------------------------------------------- helpers

function h(tag, props, ...children) {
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

function append(el, children) {
  for (const child of [children].flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

function heart(className = 'heart') {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', className);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M12 21s-8.5-5.3-8.5-11.4A4.9 4.9 0 0 1 12 6.6a4.9 4.9 0 0 1 8.5 3c0 6.1-8.5 11.4-8.5 11.4z');
  svg.append(path);
  return svg;
}

/** Replace the page content; skips null/false so optional sections can be written inline. */
function mount(...nodes) {
  app.replaceChildren();
  append(app, nodes);
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || 'Něco se pokazilo. Zkus to prosím znovu.');
    err.status = res.status;
    throw err;
  }
  return data;
}

const storage = {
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

const fmtDate = (d) => `${d.getDate()}. ${d.getMonth() + 1}.`;
const fmtEnd = (minutes) => (minutes >= DAY_END ? 'půlnoc' : formatTime(minutes));
const timeRange = (from, to) => `${formatTime(from)} – ${fmtEnd(to)}`;
const capitalize = (s) => s.charAt(0).toLocaleUpperCase('cs') + s.slice(1);
const dayTitle = (date) => `${capitalize(DAY_LONG[weekday(date)])} ${fmtDate(date)}`;
const isWholeDay = (r) => r.from <= 0 && r.to >= DAY_END;

function durationLabel(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (rest) return `${hours} h ${rest} min`;
  if (hours === 1) return '1 hodina';
  return hours < 5 ? `${hours} hodiny` : `${hours} hodin`;
}

function relativeDay(date) {
  const diff = Math.round((startOfDay(date) - startOfDay(new Date())) / 86_400_000);
  if (diff === 0) return 'dnes';
  if (diff === 1) return 'zítra';
  if (diff === 2) return 'pozítří';
  return `za ${diff} ${diff < 5 ? 'dny' : 'dní'}`;
}

function namesLabel(members) {
  return members.map((m) => m.name).join(' a ');
}

/** "nemůžu 8:00 – 15:00 (škola)" from my side, "nemůže …" from someone else's. */
function rangeText(r, words = MY_KIND) {
  if (r.curfew) return `večerka ${formatTime(r.from)}`;
  const when = isWholeDay(r) ? 'celý den' : timeRange(r.from, r.to);
  return `${words[r.kind]} ${when}${r.note ? ` (${r.note})` : ''}`;
}

/** Run an async form action with the button disabled and errors shown in `errorEl`. */
async function submitting(form, errorEl, action) {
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

// ---------------------------------------------------------------- routing

function route() {
  leaveCouple();
  const match = location.hash.match(/^#\/p\/([A-Za-z0-9]+)/);
  if (match) openCouple(match[1].toUpperCase());
  else renderLanding();
}

window.addEventListener('hashchange', route);
route();

// ---------------------------------------------------------------- landing

function renderLanding() {
  document.title = 'Kebábkův date picker';
  const lastCode = storage.get('last');
  const lastNames = storage.get('last-names');

  const createError = h('p', { class: 'error', role: 'alert' });
  const createForm = h(
    'form',
    {
      class: 'card stack',
      onsubmit: (e) => {
        e.preventDefault();
        submitting(createForm, createError, async () => {
          const { couple, memberId } = await api('/couples', { method: 'POST', body: { name: createForm.name.value } });
          storage.set(`me:${couple.code}`, memberId);
          location.hash = `#/p/${couple.code}`;
        });
      },
    },
    h('h2', null, 'Začněte spolu'),
    h('p', { class: 'muted' }, 'Vytvoř pár a pošli odkaz svému protějšku.'),
    h('label', { for: 'name' }, 'Jak ti říkají?'),
    h('input', { id: 'name', name: 'name', maxlength: 40, autocomplete: 'given-name', placeholder: 'Třeba Anna', required: true }),
    h('button', { type: 'submit', class: 'btn primary go' }, 'Vytvořit pár'),
    createError,
  );

  const joinError = h('p', { class: 'error', role: 'alert' });
  const joinForm = h(
    'form',
    {
      class: 'card stack',
      onsubmit: (e) => {
        e.preventDefault();
        const raw = joinForm.code.value.trim();
        const code = (raw.match(/#\/p\/([A-Za-z0-9]+)/)?.[1] ?? raw).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
        if (!code) {
          joinError.textContent = 'Napiš kód nebo vlož odkaz.';
          return;
        }
        location.hash = `#/p/${code}`;
      },
    },
    h('h2', null, 'Máš kód?'),
    h('p', { class: 'muted' }, 'Vlož kód nebo celý odkaz, který ti přišel.'),
    h('label', { for: 'code' }, 'Kód páru'),
    h('input', { id: 'code', name: 'code', autocomplete: 'off', autocapitalize: 'characters', placeholder: 'Např. K7QX2MPA', required: true }),
    h('button', { type: 'submit', class: 'btn go' }, 'Připojit se'),
    joinError,
  );

  mount(
    h(
      'header',
      { class: 'hero' },
      heart('hero-heart'),
      h('h1', null, 'Kebábkův date picker'),
      h('p', { class: 'lead' }, 'Každý napíše, kdy nemůže. Kalendář vám ukáže dny, kdy to vyjde oběma.'),
    ),
    lastCode &&
      h(
        'a',
        { class: 'card continue', href: `#/p/${lastCode}` },
        h('span', null, 'Pokračovat', lastNames ? h('strong', null, ` · ${lastNames}`) : null),
        h('span', { 'aria-hidden': 'true' }, '→'),
      ),
    h('div', { class: 'two-up' }, createForm, joinForm),
    h(
      'ol',
      { class: 'steps' },
      h('li', null, h('span', null, h('strong', null, 'Vytvoř pár'), ' a pošli odkaz.')),
      h('li', null, h('span', null, h('strong', null, 'Napiš'), ', kdy obvykle nemůžeš.')),
      h('li', null, h('span', null, h('strong', null, 'V kalendáři'), ' uvidíte dny, kdy můžete oba.')),
    ),
  );
}

// ---------------------------------------------------------------- couple page

function openCouple(code) {
  const today = new Date();
  view = {
    code,
    couple: null,
    meId: storage.get(`me:${code}`),
    schedule: null,
    start: startOfWeek(today), // the Monday the calendar starts on
    selected: dateKey(today),
    weeklyOpen: null, // the usual-week dropdown; null = open only until the week is first set
    weeklyRows: null, // rows being typed in the weekly card
    dayRows: null, // { key, rows } being typed for one date's own times
    dirty: false,
    saving: false,
    saveAgain: false,
    saveState: 'saved',
    saveTimer: null,
    pollTimer: null,
  };
  mount(h('p', { class: 'loading' }, 'Načítám…'));
  loadCouple(view);
}

function leaveCouple() {
  if (!view) return;
  flushOnLeave();
  clearInterval(view.pollTimer);
  clearTimeout(view.saveTimer);
  view = null;
}

async function loadCouple(v) {
  try {
    const { couple } = await api(`/couples/${v.code}`);
    if (view !== v) return;
    applyCouple(couple);
    render();
    v.pollTimer = setInterval(() => poll(v), POLL_MS);
  } catch (err) {
    if (view !== v) return;
    renderProblem(err.status === 404 ? 'Tenhle pár jsme nenašli' : 'Nepodařilo se načíst data', err.message);
  }
}

function applyCouple(couple) {
  view.couple = couple;
  if (!couple.members.some((m) => m.id === view.meId)) view.meId = null;
  // Only this page edits my schedule, so keep local edits that are not saved yet.
  if (view.meId && (!view.schedule || (!view.dirty && !view.saving))) {
    view.schedule = normalizeSchedule(couple.schedules[view.meId]);
  }
  storage.set('last', couple.code);
  storage.set('last-names', namesLabel(couple.members));
}

async function poll(v) {
  if (document.hidden || view !== v) return;
  try {
    const { couple } = await api(`/couples/${v.code}`);
    if (view !== v) return;
    if (couple.members.length !== v.couple.members.length) v.needsRender = true;
    applyCouple(couple);
    const typing = app.contains(document.activeElement) && document.activeElement.matches('input, select');
    if (v.needsRender && !typing) {
      v.needsRender = false;
      render();
    } else if (v.meId) {
      refreshCalendar(); // the partner's changes; leaves every field as it is
    }
  } catch {
    /* try again on the next tick */
  }
}

function renderProblem(title, message) {
  mount(
    h(
      'section',
      { class: 'card stack center' },
      h('h1', null, title),
      h('p', { class: 'muted' }, message),
      h('a', { class: 'btn primary', href: '#/' }, 'Zpět na začátek'),
    ),
  );
}

function render() {
  if (!view?.couple) return;
  document.title = `${namesLabel(view.couple.members)} · Kebábkův date picker`;
  if (!view.meId) renderWho();
  else renderCouple();
}

function me() {
  return view.couple.members.find((m) => m.id === view.meId);
}

function partner() {
  return view.couple.members.find((m) => m.id !== view.meId);
}

function people() {
  return view.couple.members.map((m) => ({
    name: m.name,
    isMe: m.id === view.meId,
    schedule: m.id === view.meId ? view.schedule : view.couple.schedules[m.id],
  }));
}

function chooseMe(memberId) {
  view.meId = memberId;
  storage.set(`me:${view.code}`, memberId);
  view.schedule = normalizeSchedule(view.couple.schedules[memberId]);
  view.dirty = false;
  view.weeklyOpen = null;
  view.weeklyRows = null;
  view.dayRows = null;
  render();
}

// ---------------------------------------------------------------- who are you?

function renderWho() {
  const { members } = view.couple;

  if (members.length >= 2) {
    mount(
      topbar(),
      h(
        'section',
        { class: 'card stack center' },
        h('h1', null, 'Kdo jsi?'),
        h('p', { class: 'muted' }, 'Vyber se, ať víme, čí rozvrh upravuješ.'),
        h('div', { class: 'who-buttons' }, members.map((m) => h('button', { class: 'btn big', type: 'button', onclick: () => chooseMe(m.id) }, m.name))),
      ),
    );
    return;
  }

  const error = h('p', { class: 'error', role: 'alert' });
  const form = h(
    'form',
    {
      class: 'card stack',
      onsubmit: (e) => {
        e.preventDefault();
        submitting(form, error, async () => {
          const { couple, memberId } = await api(`/couples/${view.code}/members`, { method: 'POST', body: { name: form.name.value } });
          applyCouple(couple);
          chooseMe(memberId);
        });
      },
    },
    h('h1', null, members.length ? `${members[0].name} tě zve na plánování rande` : 'Připoj se'),
    h('p', { class: 'muted' }, 'Napiš své jméno a pak, kdy obvykle nemůžeš.'),
    h('label', { for: 'name' }, 'Jak ti říkají?'),
    h('input', { id: 'name', name: 'name', maxlength: 40, autocomplete: 'given-name', required: true }),
    h('button', { type: 'submit', class: 'btn primary go' }, 'Připojit se'),
    error,
  );

  mount(
    topbar(),
    form,
    members.length
      ? h(
          'p',
          { class: 'muted center' },
          `Jsi ${members[0].name}? `,
          h('button', { class: 'link', type: 'button', onclick: () => chooseMe(members[0].id) }, 'Pokračovat jako ' + members[0].name),
        )
      : null,
  );
}

// ---------------------------------------------------------------- main page

function topbar() {
  const mine = view.meId ? me() : null;
  return h(
    'header',
    { class: 'topbar' },
    h('a', { href: '#/', class: 'brand' }, heart(), 'Kebábkův date picker'),
    mine
      ? h(
          'div',
          { class: 'whoami' },
          h('span', null, 'Jsi ', h('strong', null, mine.name)),
          h('button', { class: 'link', type: 'button', onclick: () => { storage.set(`me:${view.code}`, null); view.meId = null; render(); } }, 'Přepnout'),
          h('span', { id: 'save-status', class: `save-status ${view.saveState}`, 'aria-live': 'polite' }, saveText()),
        )
      : null,
  );
}

function renderCouple() {
  // a date that has passed since the page was opened is not shown as the chosen day
  if (parseDateKey(view.selected) < startOfDay(new Date())) view.selected = dateKey(new Date());
  mount(topbar(), partner() ? null : inviteCard(), weeklyCard(), calendarCard());
}

function inviteCard() {
  const link = `${location.origin}${location.pathname}#/p/${view.code}`;
  const input = h('input', { class: 'link-input', readonly: true, value: link, 'aria-label': 'Odkaz pro pozvání', onfocus: (e) => e.target.select() });
  const copyBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn primary',
      onclick: async () => {
        try {
          await navigator.clipboard.writeText(link);
        } catch {
          input.select();
          document.execCommand('copy');
        }
        copyBtn.textContent = 'Zkopírováno';
        setTimeout(() => (copyBtn.textContent = 'Kopírovat'), 2000);
      },
    },
    'Kopírovat',
  );
  const shareBtn = navigator.share
    ? h('button', {
        type: 'button',
        class: 'btn',
        onclick: () => navigator.share({ title: 'Kebábkův date picker', text: 'Napiš, kdy nemůžeš, ať najdeme den na rande.', url: link }).catch(() => {}),
      }, 'Sdílet')
    : null;

  return h(
    'section',
    { class: 'card invite stack' },
    h('h2', null, 'Pozvi svůj protějšek'),
    h('p', { class: 'muted' }, 'Pošli mu nebo jí tenhle odkaz. Mezitím si můžeš vyplnit svůj týden.'),
    h('div', { class: 'copy-row' }, input, copyBtn, shareBtn),
    h('p', { class: 'small muted' }, 'Kód páru: ', h('strong', { class: 'code' }, view.code)),
  );
}

// ---------------------------------------------------------------- typed time rows

let rowSeq = 0;

function newRow(day, kind = BUSY) {
  return { uid: ++rowSeq, day, from: '', to: '', kind, note: '', error: '' };
}

function rowFromRange(r) {
  return { uid: ++rowSeq, day: r.day, from: formatTime(r.from), to: formatTime(r.to), kind: r.kind, note: r.note ?? '', error: '' };
}

/** The rows that read as a valid time range, as ranges; rows still being typed are left out. */
function rangesFromRows(rows) {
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

function focusRow(uid) {
  app.querySelector(`[data-row="${uid}"] input`)?.focus();
}

/**
 * One "from – to, can't / depends, note" row; a date's own rows (`can`) can also say "I can then".
 * onChange runs on every keystroke; nothing re-renders.
 */
function rangeRow(row, { onChange, onRemove, can = false }) {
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
function weeklyCard() {
  const first = !view.schedule.weeklySet;
  const open = view.weeklyOpen ?? first;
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

function openWeekly() {
  startWeeklyEdit();
  view.weeklyOpen = true;
  render();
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
  view.weeklyOpen = false;
  view.weeklyRows = null;
  view.curfewDraft = null;
  scheduleSave();
  render();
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
      for (const row of before.filter((r) => r.from.trim() || r.to.trim())) rows.push({ ...row, uid: ++rowSeq, day: wd, error: '' });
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

// ---------------------------------------------------------------- the calendar

function calendarCard() {
  return h(
    'section',
    { class: 'card calendar', id: 'calendar', 'aria-labelledby': 'calendar-h' },
    h('div', { class: 'card-head' }, h('h2', { id: 'calendar-h' }, 'Kalendář'), periodNav()),
    h(
      'div',
      { class: 'cal-layout' },
      h('div', { class: 'cal-main' }, legend(), h('div', { id: 'cal-grid' }, calendarGrid())),
      h('div', { class: 'cal-side' }, dayPanel(), h('div', { id: 'best-days', class: 'best-days' }, bestDays())),
    ),
  );
}

/** Redraw what the schedules decide (the month, the best days, the chosen day's summary), never a field. */
function refreshCalendar() {
  const parts = [['cal-grid', calendarGrid], ['best-days', bestDays], ['day-summary', daySummary]];
  for (const [id, draw] of parts) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.replaceChildren();
    append(el, draw());
  }
}

const together = () => view.couple.members.length > 1;

function periodLabel(first, last) {
  const [a, b] = [MONTHS[first.getMonth()], MONTHS[last.getMonth()]];
  if (first.getFullYear() !== last.getFullYear()) return `${capitalize(a)} ${first.getFullYear()} – ${b} ${last.getFullYear()}`;
  if (a === b) return `${capitalize(a)} ${first.getFullYear()}`;
  return `${capitalize(a)} – ${b} ${first.getFullYear()}`;
}

function periodNav() {
  const thisWeek = startOfWeek(new Date());
  const go = (start) => {
    view.start = start;
    render();
  };
  return h(
    'div',
    { class: 'month-nav' },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Předchozí týdny', disabled: view.start <= thisWeek, onclick: () => go(addDays(view.start, -7 * WEEKS)) }, '‹'),
    h('span', { class: 'month-nav__label', 'aria-live': 'polite' }, periodLabel(view.start, addDays(view.start, 7 * WEEKS - 1))),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Další týdny', onclick: () => go(addDays(view.start, 7 * WEEKS)) }, '›'),
  );
}

function legend() {
  return h(
    'ul',
    { class: 'legend' },
    h('li', null, h('span', { class: 'swatch free' }), together() ? 'Oba můžete' : 'Můžeš'),
    h('li', null, h('span', { class: 'swatch maybe' }), 'Záleží'),
    h('li', null, h('span', { class: 'swatch busy' }), 'Nevyjde'),
    h('li', null, heart('legend-heart'), 'Nejlepší dny'),
  );
}

function statusText(plan) {
  if (plan.past) return 'už proběhlo';
  if (!plan.best) return 'nevyjde';
  if (plan.best.status === FREE) return `${together() ? 'oba můžete' : 'můžeš'} ${timeRange(plan.best.from, plan.best.to)}`;
  return `záleží, ${timeRange(plan.best.from, plan.best.to)}`;
}

function calendarGrid() {
  const everyone = people();
  const now = new Date();
  const best = new Set(findBestDays(everyone, { now, days: PLAN_DAYS, limit: 3 }).map((d) => dateKey(d.date)));

  const cells = DAY_SHORT.map((name) => h('span', { class: 'cal-wd', 'aria-hidden': 'true' }, name));
  for (let i = 0; i < 7 * WEEKS; i++) {
    const date = addDays(view.start, i);
    const key = dateKey(date);
    const plan = dayPlan(everyone, date, now);
    const status = plan.past ? 'past' : plan.best ? plan.best.status : BUSY;
    const classes = ['cal-day'];
    if (key === dateKey(now)) classes.push('is-today');
    if (dayEntry(view.schedule, date)) classes.push('is-edited');
    cells.push(
      h(
        'button',
        {
          type: 'button',
          class: classes.join(' '),
          dataset: { status },
          disabled: plan.past,
          'aria-pressed': String(view.selected === key),
          'aria-label': `${dayTitle(date)}: ${statusText(plan)}${best.has(key) ? ', jeden z nejlepších dnů' : ''}${dayEntry(view.schedule, date) ? ', upravený den' : ''}`,
          onclick: () => selectDay(key),
        },
        i === 0 || date.getDate() === 1 ? h('span', { class: 'cal-mon', 'aria-hidden': 'true' }, MONTHS_SHORT[date.getMonth()]) : null,
        h('span', { class: 'cal-num' }, date.getDate()),
        best.has(key) ? heart('cal-heart') : null,
      ),
    );
  }
  return h('div', { class: 'cal-grid' }, cells);
}

function selectDay(key) {
  view.selected = key;
  view.dayRows = null;
  const date = parseDateKey(key);
  const end = addDays(view.start, 7 * WEEKS);
  if (date < view.start || date >= end) view.start = startOfWeek(date);
  render();
  document.getElementById('day')?.scrollIntoView({ block: 'nearest' });
}

function bestDays() {
  const list = findBestDays(people(), { days: PLAN_DAYS, limit: 3 });
  return [
    h('h3', null, together() ? 'Nejlepší dny' : 'Kdy máš volno'),
    list.length
      ? h(
          'ol',
          { class: 'best' },
          list.map((d) =>
            h(
              'li',
              null,
              h(
                'button',
                { type: 'button', class: `best__item ${d.status}`, onclick: () => selectDay(dateKey(d.date)) },
                h('span', { class: 'best__date' }, dayTitle(d.date)),
                h('span', { class: 'best__time' }, `${timeRange(d.from, d.to)} · ${durationLabel(d.to - d.from)}`),
                h(
                  'span',
                  { class: `badge ${d.status}` },
                  d.status === FREE ? (together() ? 'Oba můžete' : 'Volno') : `Záleží na: ${d.dependsOn.map((x) => x.name).join(', ')}`,
                ),
              ),
            ),
          ),
        )
      : h('p', { class: 'muted' }, 'V příštích 4 týdnech nevychází ani 2 hodiny v kuse.'),
  ];
}

// ---------------------------------------------------------------- the chosen day

function dayPanel() {
  const date = parseDateKey(view.selected);
  return h(
    'div',
    { class: 'day', id: 'day' },
    h('h3', null, dayTitle(date), h('span', { class: 'chip' }, relativeDay(date))),
    h('div', { id: 'day-summary', class: 'day__summary' }, daySummary()),
    dayEditor(date),
  );
}

function daySummary() {
  const date = parseDateKey(view.selected);
  const everyone = people();
  const plan = dayPlan(everyone, date);
  const out = [];
  if (!plan.best) {
    out.push(h('p', { class: 'result busy' }, together() ? 'Tenhle den to nevyjde: nemáte spolu volné ani 2 hodiny v kuse.' : 'Tenhle den nemáš volné ani 2 hodiny v kuse.'));
  } else if (plan.best.status === FREE) {
    out.push(h('p', { class: 'result free' }, heart('result-heart'), `${together() ? 'Oba můžete' : 'Můžeš'} ${timeRange(plan.best.from, plan.best.to)}`));
  } else {
    out.push(h('p', { class: 'result maybe' }, `Záleží na: ${plan.best.dependsOn.map((x) => x.name).join(', ')} · ${timeRange(plan.best.from, plan.best.to)}`));
    for (const d of plan.best.dependsOn.filter((x) => x.note)) out.push(h('p', { class: 'note' }, `${d.name}: „${d.note}“`));
  }
  out.push(
    h(
      'ul',
      { class: 'people' },
      everyone.map((p) => {
        const ranges = rangesOn(p.schedule, date);
        const words = p.isMe ? MY_KIND : THEIR_KIND;
        const text = ranges.length ? ranges.map((r) => rangeText(r, words)).join(', ') : p.isMe ? 'můžu celý den' : 'může celý den';
        return h('li', null, h('b', null, p.isMe ? `${p.name} (ty)` : p.name), `: ${text}`);
      }),
    ),
  );
  return out;
}

function dayEditor(date) {
  const key = dateKey(date);
  const entry = view.schedule.days[key] ?? null;
  const mode = entry?.mode ?? null;
  const usual = weeklyRanges(view.schedule, weekday(date));

  const body = [];
  if (mode === null) {
    body.push(h('p', { class: 'muted small' }, usual.length ? `Podle běžného týdne: ${usual.map((r) => rangeText(r)).join(', ')}.` : 'Podle běžného týdne máš celý den volno.'));
  } else if (mode === BUSY || mode === MAYBE) {
    body.push(
      h(
        'label',
        { class: 'field' },
        h('span', null, mode === MAYBE ? 'Na čem to záleží?' : 'Poznámka (nepovinné)'),
        h('input', {
          value: entry.note ?? '',
          maxlength: 140,
          placeholder: mode === MAYBE ? 'Třeba podle směny' : 'Třeba návštěva u babičky',
          oninput: (e) => {
            const current = view.schedule.days[key];
            if (!current) return;
            current.note = e.target.value;
            scheduleSave();
            refreshCalendar();
          },
        }),
      ),
    );
  } else if (mode === CUSTOM) {
    if (view.dayRows?.key !== key) view.dayRows = { key, rows: entry.ranges.map(rowFromRange) };
    const rows = view.dayRows.rows;
    const changed = () => {
      const current = view.schedule.days[key];
      if (!current || current.mode !== CUSTOM) return;
      current.ranges = rangesFromRows(rows);
      scheduleSave();
      refreshCalendar();
    };
    body.push(
      rows.map((row) =>
        rangeRow(row, {
          can: true,
          onChange: changed,
          onRemove: () => {
            rows.splice(rows.indexOf(row), 1);
            changed();
            render();
          },
        }),
      ),
      h('button', {
        type: 'button',
        class: 'link',
        onclick: () => {
          const row = newRow(undefined, FREE); // a time typed for one date is usually when you can
          rows.push(row);
          render();
          focusRow(row.uid);
        },
      }, rows.length ? '+ Další čas' : '+ Přidat čas'),
      h('p', { class: 'muted small' }, rows.length
        ? '„Můžu“ znamená, že ten den můžeš jen v tyhle časy.'
        : 'Bez časů to znamená, že máš celý den volno.'),
    );
  }

  return h(
    'div',
    { class: 'day__editor' },
    h('p', { class: 'label', id: 'day-mode-label' }, 'Tvůj den'),
    h(
      'div',
      { class: 'segmented', role: 'group', 'aria-labelledby': 'day-mode-label' },
      DAY_MODES.map((m) => h('button', { type: 'button', 'aria-pressed': String(mode === m.mode), onclick: () => setDayMode(key, m.mode) }, m.label)),
    ),
    body,
  );
}

function setDayMode(key, mode) {
  const days = view.schedule.days;
  const before = days[key] ?? null;
  if (mode === null) {
    delete days[key];
  } else if (mode === CUSTOM) {
    // start from what applies today, so only the difference needs typing
    const date = parseDateKey(key);
    let ranges = ownRangesOn(view.schedule, date);
    if (ranges.length === 1 && isWholeDay(ranges[0])) ranges = [{ ...ranges[0], from: DAY_START, to: DAY_END }];
    days[key] = { mode: CUSTOM, ranges: ranges.map((r) => ({ from: r.from, to: r.to, kind: r.kind, note: r.note ?? '' })) };
    view.dayRows = { key, rows: days[key].ranges.length ? days[key].ranges.map(rowFromRange) : [newRow(undefined, FREE)] };
  } else {
    days[key] = { mode, ...(before?.note && mode !== FREE ? { note: before.note } : {}) };
  }
  scheduleSave();
  render();
  if (mode === CUSTOM) {
    const empty = view.dayRows.rows.find((row) => !row.from);
    if (empty) focusRow(empty.uid);
  }
}

// ---------------------------------------------------------------- saving

function saveText() {
  return {
    pending: 'Ukládám…',
    saving: 'Ukládám…',
    saved: 'Uloženo',
    error: 'Nepodařilo se uložit – zkouším to znovu…',
  }[view.saveState];
}

function setSaveState(v, state) {
  v.saveState = state;
  if (view !== v) return;
  const el = document.getElementById('save-status');
  if (el) {
    el.className = `save-status ${state}`;
    el.textContent = saveText();
  }
}

function scheduleSave() {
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
function flushOnLeave() {
  const v = view;
  if (!v?.meId || !v.dirty) return;
  clearTimeout(v.saveTimer);
  fetch(`api/couples/${v.code}/members/${v.meId}/schedule`, {
    method: 'PUT',
    keepalive: true,
    headers: { 'Content-Type': 'application/json' },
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
