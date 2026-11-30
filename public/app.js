import {
  BUSY, FREE, HOURS, MAYBE,
  addDays, combine, dateKey, findBestDays, isInherited, normalizeSchedule, noteFor, setSlot, setWeekly,
  startOfDay, startOfWeek, stateAt, weekday, weeklyNoteKey, weeklyStateAt,
} from './planner.js';

const app = document.getElementById('app');

const DAY_SHORT = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'];
const DAY_LONG = ['pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota', 'neděle'];
const EVERY_DAY = ['každé pondělí', 'každé úterý', 'každou středu', 'každý čtvrtek', 'každý pátek', 'každou sobotu', 'každou neděli'];
const MY_LABEL = { [BUSY]: 'nemůžu', [MAYBE]: 'záleží', [FREE]: 'můžu' };
const THEIR_LABEL = { [BUSY]: 'nemůže', [MAYBE]: 'záleží', [FREE]: 'může' };
const BRUSHES = [
  { state: BUSY, label: 'Nemůžu' },
  { state: MAYBE, label: 'Záleží' },
  { state: FREE, label: 'Můžu' },
];
const POLL_MS = 10_000;
const SAVE_DELAY_MS = 600;
const PLAN_DAYS = 28;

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
  for (const child of children.flat(Infinity)) {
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
  app.replaceChildren(...nodes.flat().filter((n) => n != null && n !== false));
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
const fmtHour = (hour) => (hour === 24 ? 'půlnoc' : `${hour}:00`);
const capitalize = (s) => s.charAt(0).toLocaleUpperCase('cs') + s.slice(1);
const sameDay = (a, b) => dateKey(a) === dateKey(b);

function hoursLabel(n) {
  if (n === 1) return '1 hodina';
  return n < 5 ? `${n} hodiny` : `${n} hodin`;
}

function relativeDay(date) {
  const diff = Math.round((startOfDay(date) - startOfDay(new Date())) / 86_400_000);
  if (diff === 0) return 'dnes';
  if (diff === 1) return 'zítra';
  if (diff === 2) return 'pozítří';
  return `za ${diff} ${diff < 5 ? 'dny' : 'dní'}`;
}

function weekLabel(start) {
  const end = addDays(start, 6);
  if (start.getMonth() === end.getMonth()) return `${start.getDate()}.–${fmtDate(end)} ${end.getFullYear()}`;
  return `${fmtDate(start)} – ${fmtDate(end)} ${end.getFullYear()}`;
}

function namesLabel(members) {
  return members.map((m) => m.name).join(' a ');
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
  if (match) {
    openCouple(match[1].toUpperCase());
  } else {
    renderLanding();
    if (location.hash === '#/kod') document.getElementById('code')?.focus();
  }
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
      h('p', { class: 'lead' }, 'Každý si zakliká, kdy nemůže. My vám ukážeme dny, kdy to vyjde oběma.'),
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
      h('li', null, h('span', null, h('strong', null, 'Zaklikej'), ', kdy nemůžeš – nebo kdy to záleží.')),
      h('li', null, h('span', null, h('strong', null, 'Podívejte se'), ' na dny, kdy můžete oba.')),
    ),
    h('p', { class: 'muted center small' }, h('a', { href: 'index.html' }, 'Jak to funguje')),
  );
}

// ---------------------------------------------------------------- couple page

function openCouple(code) {
  view = {
    code,
    couple: null,
    meId: storage.get(`me:${code}`),
    schedule: null,
    tab: 'mine',
    brush: BUSY,
    mode: 'dates',
    week: startOfWeek(new Date()),
    sharedWeek: startOfWeek(new Date()),
    detail: null,
    painting: null,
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
    const membersChanged = couple.members.length !== v.couple.members.length;
    applyCouple(couple);
    const typing = app.contains(document.activeElement) && document.activeElement.matches('input');
    if (v.painting || typing) return;
    if (membersChanged || v.tab === 'shared' || !v.meId) render();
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
    schedule: m.id === view.meId ? view.schedule : view.couple.schedules[m.id],
  }));
}

function chooseMe(memberId) {
  view.meId = memberId;
  storage.set(`me:${view.code}`, memberId);
  view.schedule = normalizeSchedule(view.couple.schedules[memberId]);
  view.dirty = false;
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
    h('p', { class: 'muted' }, 'Napiš své jméno a pak zaklikej, kdy nemůžeš.'),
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
        )
      : null,
  );
}

function renderCouple() {
  mount(
    topbar(),
    partner() ? null : inviteCard(),
    tabs(),
    view.tab === 'mine' ? minePanel() : sharedPanel(),
  );
}

function tabs() {
  const tab = (id, label) =>
    h(
      'button',
      {
        type: 'button',
        role: 'tab',
        class: 'tab',
        'aria-selected': String(view.tab === id),
        onclick: () => {
          view.tab = id;
          view.detail = null;
          render();
        },
      },
      label,
    );
  return h('nav', { class: 'tabs', role: 'tablist' }, tab('mine', 'Kdy nemůžu'), tab('shared', 'Společně'));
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
        onclick: () => navigator.share({ title: 'Kebábkův date picker', text: 'Zaklikej, kdy nemůžeš, ať najdeme den na rande.', url: link }).catch(() => {}),
      }, 'Sdílet')
    : null;

  return h(
    'section',
    { class: 'card invite stack' },
    h('h2', null, 'Pozvi svůj protějšek'),
    h('p', { class: 'muted' }, 'Pošli mu nebo jí tenhle odkaz. Mezitím si můžeš zaklikat svůj rozvrh.'),
    h('div', { class: 'copy-row' }, input, copyBtn, shareBtn),
    h('p', { class: 'small muted' }, 'Kód páru: ', h('strong', { class: 'code' }, view.code)),
  );
}

function weekNav(key) {
  const thisWeek = startOfWeek(new Date());
  const go = (week) => {
    view[key] = week;
    view.detail = null;
    render();
  };
  const current = view[key];
  return h(
    'div',
    { class: 'week-nav' },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Předchozí týden', disabled: current <= thisWeek, onclick: () => go(addDays(current, -7)) }, '‹'),
    h(
      'div',
      { class: 'week-label' },
      h('strong', null, weekLabel(current)),
      sameDay(current, thisWeek)
        ? h('span', { class: 'muted small' }, 'tento týden')
        : h('button', { type: 'button', class: 'link small', onclick: () => go(thisWeek) }, 'zpět na tento týden'),
    ),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Další týden', onclick: () => go(addDays(current, 7)) }, '›'),
  );
}

// ---------------------------------------------------------------- my schedule

function myColumns() {
  if (view.mode === 'weekly') return DAY_SHORT.map((title, wd) => ({ wd, title, date: null }));
  const today = new Date();
  return DAY_SHORT.map((title, wd) => {
    const date = addDays(view.week, wd);
    return { wd, title, date, today: sameDay(date, today) };
  });
}

function isPast(col, hour) {
  if (!col.date) return false;
  const end = new Date(col.date);
  end.setHours(hour + 1, 0, 0, 0);
  return end <= new Date();
}

function myState(col, hour) {
  return col.date ? stateAt(view.schedule, col.date, hour) : weeklyStateAt(view.schedule, col.wd, hour);
}

function setMyState(col, hour, state) {
  if (col.date) setSlot(view.schedule, col.date, hour, state);
  else setWeekly(view.schedule, col.wd, hour, state);
}

function minePanel() {
  return h(
    'section',
    { class: 'panel stack' },
    h(
      'div',
      { class: 'panel-head' },
      h('h2', null, 'Kdy nemůžeš?'),
      h('p', { class: 'muted' }, 'Vyber, co chceš označit, a táhni prstem nebo myší přes hodiny. Klepnutím na den nebo hodinu označíš celý sloupec nebo řádek.'),
    ),
    h('div', { class: 'toolbar' }, brushPicker(), modeSwitch()),
    view.mode === 'dates'
      ? weekNav('week')
      : h('p', { class: 'hint' }, 'Tohle se opakuje každý týden – třeba škola, práce nebo trénink. V konkrétním týdnu to pak můžeš kdykoli upravit.'),
    myGrid(),
    h(
      'div',
      { class: 'grid-foot' },
      h(
        'ul',
        { class: 'legend' },
        h('li', null, h('span', { class: 'swatch busy' }), 'Nemůžu'),
        h('li', null, h('span', { class: 'swatch maybe' }), 'Záleží'),
        view.mode === 'dates' ? h('li', null, h('span', { class: 'swatch busy inherited' }), 'Z týdenního rozvrhu') : null,
      ),
      h('span', { id: 'save-status', class: `save-status ${view.saveState}`, 'aria-live': 'polite' }, saveText()),
    ),
    notesSection(),
  );
}

function brushPicker() {
  return h(
    'div',
    { class: 'segmented brushes', role: 'group', 'aria-label': 'Co označuješ' },
    BRUSHES.map((b) =>
      h(
        'button',
        {
          type: 'button',
          class: `brush ${b.state}`,
          'aria-pressed': String(view.brush === b.state),
          onclick: () => {
            view.brush = b.state;
            render();
          },
        },
        h('span', { class: `swatch ${b.state}` }),
        b.label,
      ),
    ),
  );
}

function modeSwitch() {
  const option = (mode, label) =>
    h(
      'button',
      {
        type: 'button',
        'aria-pressed': String(view.mode === mode),
        onclick: () => {
          view.mode = mode;
          render();
        },
      },
      label,
    );
  return h('div', { class: 'segmented modes', role: 'group', 'aria-label': 'Co upravuješ' }, option('dates', 'Konkrétní týden'), option('weekly', 'Každý týden'));
}

function gridSkeleton(cols, { onDay, onHour } = {}) {
  const grid = h('div', { class: 'grid' });
  grid.append(h('div', { class: 'corner' }));
  cols.forEach((col, c) => {
    const content = [h('span', { class: 'dname' }, col.title), col.date ? h('span', { class: 'ddate' }, fmtDate(col.date)) : null];
    grid.append(
      onDay
        ? h('button', { type: 'button', class: `day-head${col.today ? ' today' : ''}`, onclick: () => onDay(c), title: 'Označit celý den' }, content)
        : h('div', { class: `day-head${col.today ? ' today' : ''}` }, content),
    );
  });
  return grid;
}

function hourHead(hour, onHour) {
  return onHour
    ? h('button', { type: 'button', class: 'hour-head', onclick: () => onHour(hour), title: 'Označit tuhle hodinu celý týden' }, `${hour}:00`)
    : h('div', { class: 'hour-head' }, `${hour}:00`);
}

function myGrid() {
  const cols = myColumns();
  const fill = (cells) => {
    const open = cells.filter(([col, hour]) => !isPast(col, hour));
    if (!open.length) return;
    const target = open.every(([col, hour]) => myState(col, hour) === view.brush) ? FREE : view.brush;
    for (const [col, hour] of open) setMyState(col, hour, target);
    afterEdit();
  };
  const grid = gridSkeleton(cols, {
    onDay: (c) => fill(HOURS.map((hour) => [cols[c], hour])),
  });
  grid.classList.add('paint');
  grid.setAttribute('aria-label', 'Tvůj rozvrh');
  const onHour = (hour) => fill(cols.map((col) => [col, hour]));

  for (const hour of HOURS) {
    grid.append(hourHead(hour, onHour));
    cols.forEach((col, c) => {
      const cell = h('button', { type: 'button', class: 'cell', dataset: { col: c, hour } });
      if (isPast(col, hour)) cell.classList.add('past');
      decorateMyCell(cell, col, hour);
      grid.append(cell);
    });
  }

  attachPainting(grid, cols);
  return grid;
}

function decorateMyCell(cell, col, hour) {
  const state = myState(col, hour);
  cell.dataset.state = state;
  cell.classList.toggle('inherited', Boolean(col.date) && isInherited(view.schedule, col.date, hour));
  const day = col.date ? `${DAY_LONG[col.wd]} ${fmtDate(col.date)}` : EVERY_DAY[col.wd];
  cell.setAttribute('aria-label', `${day}, ${hour}:00–${hour + 1}:00: ${MY_LABEL[state]}`);
}

/** Drag across cells to paint them. Starting on a cell that already has the brush erases instead. */
function attachPainting(grid, cols) {
  const cellAt = (x, y) => {
    const el = document.elementFromPoint(x, y)?.closest?.('.cell');
    return el && grid.contains(el) ? el : null;
  };
  const paint = (cell) => {
    if (!cell || cell.classList.contains('past')) return;
    const p = view.painting;
    const c = Number(cell.dataset.col);
    const hour = Number(cell.dataset.hour);
    const key = `${c}:${hour}`;
    if (p.done.has(key)) return;
    p.done.add(key);
    setMyState(cols[c], hour, p.target);
    decorateMyCell(cell, cols[c], hour);
    view.dirty = true;
  };
  // Fast drags skip cells; fill the straight line between the previous and current cell.
  const paintLine = (from, to) => {
    const [c1, h1, c2, h2] = [from.dataset.col, from.dataset.hour, to.dataset.col, to.dataset.hour].map(Number);
    if (c1 === c2) {
      for (let hour = Math.min(h1, h2); hour <= Math.max(h1, h2); hour++) paint(grid.querySelector(`.cell[data-col="${c1}"][data-hour="${hour}"]`));
    } else if (h1 === h2) {
      for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) paint(grid.querySelector(`.cell[data-col="${c}"][data-hour="${h1}"]`));
    } else {
      paint(to);
    }
  };
  const finish = () => {
    if (!view?.painting) return;
    view.painting = null;
    afterEdit();
  };

  grid.addEventListener('pointerdown', (e) => {
    const cell = e.target.closest('.cell');
    if (!cell || cell.classList.contains('past') || e.button !== 0) return;
    e.preventDefault();
    const col = cols[Number(cell.dataset.col)];
    const current = myState(col, Number(cell.dataset.hour));
    view.painting = { target: current === view.brush ? FREE : view.brush, done: new Set(), last: cell };
    paint(cell);
    grid.setPointerCapture(e.pointerId);
  });
  grid.addEventListener('pointermove', (e) => {
    if (!view?.painting) return;
    const cell = cellAt(e.clientX, e.clientY);
    if (!cell || cell === view.painting.last) return;
    paintLine(view.painting.last, cell);
    view.painting.last = cell;
  });
  grid.addEventListener('pointerup', finish);
  grid.addEventListener('pointercancel', finish);
  grid.addEventListener('lostpointercapture', finish);

  // Keyboard: Enter / Space toggles the focused cell.
  grid.addEventListener('keydown', (e) => {
    const cell = e.target.closest('.cell');
    if (!cell || cell.classList.contains('past') || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    const col = cols[Number(cell.dataset.col)];
    const hour = Number(cell.dataset.hour);
    setMyState(col, hour, myState(col, hour) === view.brush ? FREE : view.brush);
    afterEdit();
    app.querySelector(`.paint .cell[data-col="${cell.dataset.col}"][data-hour="${hour}"]`)?.focus();
  });
}

function afterEdit() {
  scheduleSave();
  render();
}

function notesSection() {
  const { schedule } = view;
  const items = [];
  if (view.mode === 'weekly') {
    for (let wd = 0; wd < 7; wd++) {
      if (HOURS.some((hour) => weeklyStateAt(schedule, wd, hour) === MAYBE)) {
        items.push({ key: weeklyNoteKey(wd), label: capitalize(EVERY_DAY[wd]), fallback: '' });
      }
    }
  } else {
    for (let i = 0; i < 7; i++) {
      const date = addDays(view.week, i);
      if (HOURS.some((hour) => stateAt(schedule, date, hour) === MAYBE)) {
        items.push({ key: dateKey(date), label: `${DAY_SHORT[i]} ${fmtDate(date)}`, fallback: schedule.notes[weeklyNoteKey(i)] ?? '' });
      }
    }
  }

  if (!items.length) {
    return h('p', { class: 'hint' }, 'Tip: Když to ještě nevíš jistě, označ to jako „Záleží“ a připiš, na čem to záleží.');
  }

  return h(
    'div',
    { class: 'notes stack' },
    h('h3', null, 'Na čem to záleží?'),
    h('p', { class: 'muted small' }, 'Tvůj protějšek to uvidí u společných termínů.'),
    items.map((item) =>
      h(
        'label',
        { class: 'note-row' },
        h('span', { class: 'note-day' }, h('span', { class: 'swatch maybe' }), item.label),
        h('input', {
          value: schedule.notes[item.key] ?? '',
          maxlength: 140,
          placeholder: item.fallback || 'Např. podle toho, kdy skončím v práci',
          oninput: (e) => {
            if (e.target.value.trim()) schedule.notes[item.key] = e.target.value;
            else delete schedule.notes[item.key];
            scheduleSave();
          },
        }),
      ),
    ),
  );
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

// ---------------------------------------------------------------- together

function sharedPanel() {
  const other = partner();
  if (!other) {
    return h(
      'section',
      { class: 'panel stack' },
      h('h2', null, 'Společné termíny'),
      h('p', { class: 'muted' }, 'Jakmile se tvůj protějšek připojí a zaklikne, kdy nemůže, ukážeme vám tady nejlepší dny.'),
    );
  }

  const everyone = people();
  const best = findBestDays(everyone, { days: PLAN_DAYS, limit: 5 });

  return h(
    'section',
    { class: 'panel stack' },
    h('div', { class: 'panel-head' }, h('h2', null, 'Nejlepší termíny'), h('p', { class: 'muted' }, 'Na příští 4 týdny. Nejdřív dny, kdy můžete oba určitě.')),
    best.length
      ? h('ol', { class: 'best-list' }, best.map(bestCard))
      : h('p', { class: 'empty' }, 'V příštích 4 týdnech nemáte spolu volné ani 2 hodiny v kuse. Zkuste si něco uvolnit.'),
    h('h3', null, 'Týden po hodinách'),
    weekNav('sharedWeek'),
    sharedGrid(everyone),
    h(
      'ul',
      { class: 'legend' },
      h('li', null, h('span', { class: 'swatch both' }), 'Oba můžete'),
      h('li', null, h('span', { class: 'swatch maybe' }), 'Záleží'),
      h('li', null, h('span', { class: 'swatch blocked' }), 'Někdo nemůže'),
    ),
    h('p', { class: 'detail', 'aria-live': 'polite' }, view.detail ?? 'Klepni na hodinu a uvidíš, kdo může.'),
  );
}

function bestCard(day) {
  const wd = weekday(day.date);
  return h(
    'li',
    { class: `best ${day.status}` },
    h(
      'div',
      { class: 'best-date' },
      h('span', { class: 'best-wd' }, capitalize(DAY_LONG[wd])),
      h('span', { class: 'best-num' }, fmtDate(day.date)),
      h('span', { class: 'chip' }, relativeDay(day.date)),
    ),
    h(
      'div',
      { class: 'best-body' },
      h('p', { class: 'best-time' }, `${fmtHour(day.start)} – ${fmtHour(day.end)}`, h('span', { class: 'best-length' }, hoursLabel(day.hours))),
      day.status === FREE
        ? h('span', { class: 'badge free' }, heart('badge-heart'), 'Oba můžete')
        : h('span', { class: 'badge maybe' }, `Záleží na: ${day.dependsOn.map((d) => d.name).join(', ')}`),
      day.dependsOn.filter((d) => d.note).map((d) => h('p', { class: 'note' }, `${d.name}: „${d.note}“`)),
    ),
  );
}

function sharedGrid(everyone) {
  const today = new Date();
  const cols = DAY_SHORT.map((title, wd) => {
    const date = addDays(view.sharedWeek, wd);
    return { wd, title, date, today: sameDay(date, today) };
  });
  const grid = gridSkeleton(cols);
  grid.classList.add('shared');
  grid.setAttribute('aria-label', 'Společný týden');

  for (const hour of HOURS) {
    grid.append(hourHead(hour));
    for (const col of cols) {
      const states = everyone.map((p) => stateAt(p.schedule, col.date, hour));
      const parts = everyone.map((p, i) => {
        const note = states[i] === MAYBE ? noteFor(p.schedule, col.date) : '';
        return `${p.name}: ${THEIR_LABEL[states[i]]}${note ? ` („${note}“)` : ''}`;
      });
      const text = `${capitalize(DAY_LONG[col.wd])} ${fmtDate(col.date)}, ${hour}:00–${hour + 1}:00 · ${parts.join(' · ')}`;
      grid.append(
        h('button', {
          type: 'button',
          class: `cell${isPast(col, hour) ? ' past' : ''}`,
          dataset: { state: combine(states) },
          'aria-label': text,
          title: text,
          onclick: () => {
            view.detail = text;
            const el = app.querySelector('.detail');
            if (el) el.textContent = text;
          },
        }),
      );
    }
  }
  return grid;
}
