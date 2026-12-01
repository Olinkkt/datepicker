import {
  BUSY, CUSTOM, DAY_END, DAY_START, FREE, MAYBE,
  addDays, curfewOn, dateKey, dayEntry, dayPlan, findBestDays, formatTime, normalizeSchedule, ownRangesOn, parseDateKey,
  pad, parseTime, rangesOn, readRange, startOfDay, startOfWeek, suggestSlots, weekday, weeklyRanges,
} from './planner.js';
import {
  ACCEPTED, DECLINED, MAX_IDEA, NO, PROPOSED, YES, activePlanFor, allIdeas, answersOf, deckFor, matchesOf, needed, plansOf, plansOn,
  voteOf, waitingOn, wantedBy,
} from './ideas.js';

const app = document.getElementById('app');

const DAY_SHORT = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'];
const DAY_LONG = ['pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota', 'neděle'];
const ON_DAY = ['v pondělí', 'v úterý', 've středu', 've čtvrtek', 'v pátek', 'v sobotu', 'v neděli'];
const MONTHS = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];
const MONTHS_SHORT = ['led', 'úno', 'bře', 'dub', 'kvě', 'čvn', 'čvc', 'srp', 'zář', 'říj', 'lis', 'pro'];
const MY_KIND = { [FREE]: 'můžu', [BUSY]: 'nemůžu', [MAYBE]: 'záleží' };
const THEIR_KIND = { [FREE]: 'může', [BUSY]: 'nemůže', [MAYBE]: 'záleží' };
// tapping the pressed one again goes back to the usual week; custom times live behind a link
const DAY_MODES = [
  { mode: FREE, label: 'Můžu' },
  { mode: BUSY, label: 'Nemůžu' },
  { mode: MAYBE, label: 'Záleží' },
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
function mount(...nodes) {
  app.replaceChildren();
  append(app, nodes);
}

let enterTimer = null;

/** Read a one-shot flag on the view (an animation that should play once) and clear it. */
function takeFlag(name) {
  const on = Boolean(view?.[name]);
  if (view) view[name] = false;
  return on;
}

/** The first draw of a page: the cards rise in one after another (later redraws stay still). */
function enterOnce() {
  app.classList.remove('is-entering');
  void app.offsetWidth; // restart the animation if a page follows another quickly
  app.classList.add('is-entering');
  clearTimeout(enterTimer);
  enterTimer = setTimeout(() => app.classList.remove('is-entering'), 800);
}

/** Headers for a request made as someone: their secret key proves it's them (see "member keys" in src/app.js). */
function memberHeaders(memberId, json) {
  const headers = json ? { 'Content-Type': 'application/json' } : {};
  const key = memberId ? storage.get(`key:${memberId}`) : null;
  if (key) headers['X-Member-Key'] = key;
  return headers;
}

async function api(path, { method = 'GET', body, as } = {}) {
  // who the request acts or reads as: `as`, the memberId it sends, or the one in /members/:id/
  const who = as ?? body?.memberId ?? path.match(/\/members\/([^/]+)\//)?.[1];
  const res = await fetch(`api${path}`, {
    method,
    headers: memberHeaders(who, Boolean(body)),
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    // signed out (the password changed or the cookie ran out): the login page takes over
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

// One small message at the bottom of the screen: "saved", a failed save, a new match.
const toastEl = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' });
document.body.append(toastEl);
let toastTimer = null;

/** Show `text` for `ms` milliseconds (0 = until the next message); `toast(null)` hides it. */
function toast(text, kind = '', ms = 2000) {
  clearTimeout(toastTimer);
  if (text === null) {
    toastEl.classList.remove('is-shown');
    return;
  }
  toastEl.textContent = text;
  toastEl.className = `toast ${kind} is-shown`;
  if (ms) toastTimer = setTimeout(() => toastEl.classList.remove('is-shown'), ms);
}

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

/** "Anna", "Anna a Tomáš", "Anna, Eva a Petr" */
function joinNames(names) {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} a ${names.at(-1)}`;
}

function namesLabel(members) {
  return joinNames(members.map((m) => m.name));
}

// a couple (2), a friend group (up to 8) or a double date (two couples)
const COUPLE = 'couple';
const GROUP = 'group';
const DOUBLE = 'double';
const MAX_MEMBERS = { [COUPLE]: 2, [GROUP]: 8 };
const kindOf = (c) => c?.kind ?? COUPLE;

/** What a space is called: its own name, "Anna a Tomáš + Eva a Petr", or the names. */
function spaceTitle(c) {
  if (c.title) return c.title;
  if (kindOf(c) === DOUBLE) {
    return [0, 1].map((pair) => namesLabel(c.members.filter((m) => m.pair === pair))).filter(Boolean).join(' + ');
  }
  return namesLabel(c.members);
}

const others = () => view.couple.members.filter((m) => m.id !== view.meId);
/** "oba" for two people, "všichni" for more */
const everyone = () => (view.couple.members.length > 2 ? 'všichni' : 'oba');
const Everyone = () => capitalize(everyone());
/** "Tomáš" when there is one other person, "ostatní" when there are more */
const theOthers = () => (others().length === 1 ? others()[0].name : 'ostatní');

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
  const match = location.hash.match(/^#\/p\/([A-Za-z0-9]+)(?:\/klic\/([\w-]+)\/([\w-]+))?/);
  if (match?.[2]) {
    // a personal link from another device: remember who this is, then drop the key from the address bar
    const code = match[1].toUpperCase();
    storage.set(`me:${code}`, match[2]);
    storage.set(`key:${match[2]}`, match[3]);
    history.replaceState(null, '', `${location.pathname}${location.search}#/p/${code}`);
  }
  if (match) openCouple(match[1].toUpperCase());
  else renderLanding();
}

window.addEventListener('hashchange', route);
route();

// ---------------------------------------------------------------- landing

function renderLanding() {
  document.title = 'Kebábkův date picker';
  const spaces = h('div', { class: 'my-spaces', 'aria-live': 'polite' });

  const createError = h('p', { class: 'error', role: 'alert' });
  const createLead = h('p', { class: 'muted' }, 'Vytvoř pár a pošli odkaz svému protějšku.');
  const createButton = h('button', { type: 'submit', class: 'btn primary go' }, 'Vytvořit pár');
  const titleField = h(
    'label',
    { class: 'field', hidden: true },
    h('span', null, 'Název skupiny (nepovinné)'),
    h('input', { name: 'title', maxlength: 60, placeholder: 'Třeba Holky z gymplu', autocomplete: 'off' }),
  );
  const pickKind = (group) => {
    titleField.hidden = !group;
    createLead.textContent = group ? 'Skupina pro až 8 lidí: kalendář ukáže dny, kdy můžete všichni.' : 'Vytvoř pár a pošli odkaz svému protějšku.';
    createButton.textContent = group ? 'Vytvořit skupinu' : 'Vytvořit pár';
  };
  const kindOption = (value, label, checked) =>
    h('label', { class: 'kind-option' }, h('input', { type: 'radio', name: 'kind', value, checked, onchange: () => pickKind(value === GROUP) }), h('span', null, label));
  const kindChoice = h('div', { class: 'kind-choice', role: 'radiogroup', 'aria-label': 'Pro koho' }, kindOption(COUPLE, 'Pár', true), kindOption(GROUP, 'Skupina přátel', false));
  const createForm = h(
    'form',
    {
      class: 'card stack',
      onsubmit: (e) => {
        e.preventDefault();
        submitting(createForm, createError, async () => {
          const group = createForm.kind.value === GROUP;
          const body = { name: createForm.name.value, ...(group ? { kind: GROUP, title: createForm.title.value } : {}) };
          const { couple, memberId, key } = await api('/couples', { method: 'POST', body });
          storage.set(`key:${memberId}`, key);
          storage.set(`me:${couple.code}`, memberId);
          location.hash = `#/p/${couple.code}`;
        });
      },
    },
    h('h2', null, 'Začněte spolu'),
    kindChoice,
    createLead,
    titleField,
    h('label', { for: 'name' }, 'Jak ti říkají?'),
    h('input', { id: 'name', name: 'name', maxlength: 40, autocomplete: 'given-name', placeholder: 'Třeba Anna', required: true }),
    createButton,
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

  const logoutLink = h('p', { class: 'landing-foot' });
  mount(
    h(
      'header',
      { class: 'hero' },
      heart('hero-heart'),
      h('h1', null, 'Kebábkův date picker'),
      h('p', { class: 'lead' }, 'Každý napíše, kdy nemůže. Kalendář vám ukáže dny, kdy to vyjde oběma.'),
    ),
    spaces,
    h('div', { class: 'two-up' }, createForm, joinForm),
    h(
      'ol',
      { class: 'steps' },
      h('li', null, h('span', null, h('strong', null, 'Vytvoř pár'), ' a pošli odkaz.')),
      h('li', null, h('span', null, h('strong', null, 'Napiš'), ', kdy obvykle nemůžeš.')),
      h('li', null, h('span', null, h('strong', null, 'V kalendáři'), ' uvidíte dny, kdy můžete oba.')),
    ),
    logoutLink,
  );
  enterOnce();
  showLogout(logoutLink);
  showMySpaces(spaces);
}

// ---------------------------------------------------------------- your pair and groups (on the landing)

/** Every couple, group and double date this browser has joined: the "who am I" keys it keeps. */
function joinedSpaces() {
  const found = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      const match = key?.match(/^kdy-na-rande:me:([A-Z0-9]+)$/);
      if (match) found.push({ code: match[1], memberId: localStorage.getItem(key) });
    }
  } catch {
    /* private mode: nothing remembered */
  }
  return found;
}

async function showMySpaces(holder) {
  const joined = joinedSpaces();
  if (!joined.length) return;
  holder.append(h('p', { class: 'muted small' }, 'Načítám tvoje páry a skupiny…'));
  const results = await Promise.all(
    joined.map(async ({ code, memberId }) => {
      try {
        const { couple } = await api(`/couples/${code}`, { as: memberId });
        const me = couple.members.find((m) => m.id === memberId);
        return me ? { couple, me } : null;
      } catch (err) {
        if (err.status === 404) storage.set(`me:${code}`, null); // a space that no longer exists
        return null;
      }
    }),
  );
  if (!holder.isConnected) return; // the page moved on meanwhile
  const found = results.filter(Boolean).sort((a, b) => spaceTitle(a.couple).localeCompare(spaceTitle(b.couple), 'cs'));
  const pairs = found.filter((x) => kindOf(x.couple) === COUPLE);
  const groups = found.filter((x) => kindOf(x.couple) !== COUPLE);
  holder.replaceChildren();
  if (!found.length) return;
  if (pairs.length) holder.append(spaceSection(pairs.length > 1 ? 'Tvoje páry' : 'Tvůj pár', pairs));
  if (groups.length) holder.append(spaceSection('Tvoje skupiny', groups));
  holder.classList.add('is-in');
}

function spaceSection(title, items) {
  return h('section', { class: 'space-section' }, h('h2', null, title), h('ul', { class: 'space-list' }, items.map(spaceItem)));
}

const SPACE_KIND = { [GROUP]: 'Skupina', [DOUBLE]: 'Dvojité rande' };

function peopleCount(n) {
  if (n === 1) return '1 člověk';
  return n < 5 ? `${n} lidi` : `${n} lidí`;
}

function spaceItem({ couple, me: mine }) {
  const kind = kindOf(couple);
  const today = dateKey(new Date());
  const next = plansOf(couple).find((p) => p.status === ACCEPTED && p.date >= today);
  const waiting = plansOf(couple).filter((p) => p.status === PROPOSED && p.date >= today && p.by !== mine.id && !answersOf(p)[mine.id]).length;
  const alone = kind === COUPLE ? couple.members.length < 2 : kind === DOUBLE ? (couple.pairs ?? 0) < 2 : couple.members.length < 2;
  const title = spaceTitle(couple) || (kind === GROUP ? 'Nová skupina' : 'Nový pár');
  const details = [];
  if (kind !== COUPLE) details.push(peopleCount(couple.members.length));
  if (alone) details.push(kind === COUPLE ? 'čeká na protějšek' : kind === DOUBLE ? 'čeká na druhý pár' : 'čeká na ostatní');
  if (next) details.push(`rande ${DAY_SHORT[weekday(parseDateKey(next.date))]} ${fmtDate(parseDateKey(next.date))}: ${next.text}`);
  return h(
    'li',
    null,
    h(
      'a',
      { class: 'card space-link', href: `#/p/${couple.code}` },
      h(
        'span',
        { class: 'space-link__main' },
        h('span', { class: 'space-link__title' }, kind === COUPLE ? null : h('span', { class: 'chip' }, SPACE_KIND[kind]), h('strong', null, title)),
        h('span', { class: 'muted small' }, [`jako ${mine.name}`, ...details].join(' · ')),
      ),
      waiting ? h('span', { class: 'badge maybe' }, waiting === 1 ? 'Návrh pro tebe' : `${waiting} návrhy pro tebe`) : null,
      h('span', { class: 'space-link__go', 'aria-hidden': 'true' }, '→'),
    ),
  );
}

/** "Odhlásit se", only when the app is behind a password. */
async function showLogout(holder) {
  try {
    const res = await fetch('api/auth');
    const auth = await res.json();
    if (!auth.protected || !holder.isConnected) return;
    holder.append(
      h('button', {
        type: 'button',
        class: 'link muted-link',
        onclick: async () => {
          await fetch('logout', { method: 'POST' }).catch(() => {});
          location.reload();
        },
      }, 'Odhlásit se'),
    );
  } catch {
    /* no button then */
  }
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
    tab: 'ideas', // the open tab at the bottom: the swipe deck first, every time the page opens
    tabScroll: {}, // each tab's scroll position, kept while another tab is open
    pendingVotes: {}, // swipes not confirmed by the server yet, so a poll does not undo them
    lastSwipe: null, // the idea id the undo button takes back
    deckTop: null, // the card on top of the deck stays there even when new ideas arrive
    knownMatches: null, // matches already seen, to announce new ones
    planStatus: null, // plan id -> status as last seen, to announce proposals and answers
    counter: null, // the proposal being answered with another date
    planning: null, // the match whose "put it on the calendar" form is open
    dayPlanning: null, // the date whose "plan a match here" form is open
    confirmRemove: null, // the plan whose remove button asks once more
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
  toast(null);
}

async function loadCouple(v) {
  try {
    let { couple } = await api(`/couples/${v.code}`, { as: v.meId });
    if (view !== v) return;
    await ensureKey(v, couple);
    if (view !== v) return;
    if (couple.preview) {
      // without a key only a preview comes. Read again as the person this device has a key for: the one it just
      // took (an old member), or in a double date the device's person from their couple
      const keyed = (m) => storage.get(`key:${m.id}`);
      const known = v.meId && storage.get(`key:${v.meId}`) ? v.meId : kindOf(couple) === DOUBLE ? couple.members.find(keyed)?.id : null;
      if (known) {
        ({ couple } = await api(`/couples/${v.code}`, { as: known }));
        if (view !== v) return;
        if (!couple.preview) v.meId = known;
      }
    }
    applyCouple(couple);
    render();
    enterOnce();
    v.pollTimer = setInterval(() => poll(v), POLL_MS);
  } catch (err) {
    if (view !== v) return;
    renderProblem(err.status === 404 ? 'Tenhle pár jsme nenašli' : 'Nepodařilo se načíst data', err.message);
  }
}

/**
 * This browser remembers who it is, but acts as them only with their key. Someone who joined before keys existed
 * takes theirs now; if another device already took it, this one has to be told who it is again (a personal link).
 */
async function ensureKey(v, couple) {
  const id = v.meId;
  if (!id || storage.get(`key:${id}`)) return;
  const mine = couple.members.find((m) => m.id === id);
  if (mine && !mine.claimed) {
    try {
      const { key } = await api(`/couples/${v.code}/members/${id}/key`, { method: 'POST', body: {} });
      storage.set(`key:${id}`, key);
      return;
    } catch {
      /* someone else took it first */
    }
  }
  v.meId = null;
}

function applyCouple(couple) {
  view.couple = couple;
  for (const [ideaId, vote] of Object.entries(view.pendingVotes ?? {})) setLocalVote(ideaId, vote);
  if (couple.preview || !couple.members.some((m) => m.id === view.meId) || !storage.get(`key:${view.meId}`)) view.meId = null;
  // Only this page edits my schedule, so keep local edits that are not saved yet.
  if (view.meId && (!view.schedule || (!view.dirty && !view.saving))) {
    view.schedule = normalizeSchedule(couple.schedules[view.meId]);
  }
  storage.set('last', couple.code);
  storage.set('last-names', spaceTitle(couple));
  if (kindOf(couple) === COUPLE) storage.set('last-couple', couple.code);
  // a double date doesn't say which couple you came from, so this device remembers it for "Zpět na váš pár"
  if (kindOf(couple) === COUPLE && view.meId) storage.set(`home:${view.meId}`, couple.code);
  // a double date knows its people from their couples: who this browser is there, it is here too
  if (!view.meId && kindOf(couple) === DOUBLE && !couple.preview) {
    const known = couple.members.find((m) => storage.get(`key:${m.id}`));
    if (known) {
      view.meId = known.id;
      storage.set(`me:${couple.code}`, known.id);
      view.schedule = normalizeSchedule(couple.schedules[known.id]);
    }
  }
}

async function poll(v) {
  if (document.hidden || view !== v) return;
  try {
    const { couple } = await api(`/couples/${v.code}`, { as: v.meId });
    if (view !== v || (couple.preview && v.meId)) return;
    if (couple.members.length !== v.couple.members.length) v.needsRender = true;
    applyCouple(couple);
    const typing = Boolean(document.activeElement?.matches('input, select, textarea'));
    if (v.needsRender && !typing) {
      v.needsRender = false;
      render();
    } else if (v.meId) {
      refreshCalendar(); // the partner's changes; leaves every field as it is
      refreshIdeas();
      refreshPlans();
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

function people() {
  return view.couple.members.map((m) => ({
    name: m.name,
    isMe: m.id === view.meId,
    schedule: m.id === view.meId ? view.schedule : view.couple.schedules[m.id],
  }));
}

async function chooseMe(memberId) {
  const v = view;
  let couple;
  try {
    if (!storage.get(`key:${memberId}`)) {
      // nobody has this person's key yet (they joined before keys existed): this device takes it
      const { key } = await api(`/couples/${v.code}/members/${memberId}/key`, { method: 'POST', body: {} });
      storage.set(`key:${memberId}`, key);
    }
    // what was shown so far was only a preview: now read everything as this person
    ({ couple } = await api(`/couples/${v.code}`, { as: memberId }));
  } catch (err) {
    toast(err.status === 409 ? 'Tohle jméno už používá jiné zařízení. Otevři tu svůj osobní odkaz (najdeš ho tam pod „Další zařízení“).' : err.message, 'error', 7000);
    return;
  }
  if (view !== v) return;
  if (couple.preview) {
    storage.set(`key:${memberId}`, null); // the key here no longer works
    toast('Klíč na tomhle zařízení neplatí. Otevři tu svůj osobní odkaz (najdeš ho pod „Další zařízení“).', 'error', 7000);
    return;
  }
  view.couple = couple;
  view.meId = memberId;
  storage.set(`me:${view.code}`, memberId);
  if (kindOf(view.couple) === COUPLE) storage.set(`home:${memberId}`, view.code);
  view.schedule = normalizeSchedule(view.couple.schedules[memberId]);
  view.dirty = false;
  view.weeklyOpen = null;
  view.weeklyRows = null;
  view.dayRows = null;
  render();
  enterOnce();
}

// ---------------------------------------------------------------- who are you?

function renderWho() {
  const { members } = view.couple;
  if (kindOf(view.couple) === DOUBLE) {
    renderDoubleWho();
    return;
  }

  if (members.length >= MAX_MEMBERS[kindOf(view.couple)]) {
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
          const { couple, memberId, key } = await api(`/couples/${view.code}/members`, { method: 'POST', body: { name: form.name.value } });
          storage.set(`key:${memberId}`, key);
          applyCouple(couple);
          chooseMe(memberId);
        });
      },
    },
    h('h1', null, joinHeading(members)),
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
          { class: 'muted center who-already' },
          'Už jsi tu? ',
          members.map((m) => h('button', { class: 'link', type: 'button', onclick: () => chooseMe(m.id) }, `Jsem ${m.name}`)),
        )
      : null,
  );
}

function joinHeading(members) {
  if (kindOf(view.couple) === GROUP) return view.couple.title ? `Připoj se do skupiny ${view.couple.title}` : 'Připoj se do skupiny';
  return members.length ? `${members[0].name} tě zve na plánování rande` : 'Připoj se';
}

/** A double date: the second couple joins with their couple's code; then everyone picks who they are. */
function renderDoubleWho() {
  const c = view.couple;
  const parts = [topbar()];
  if ((c.pairs ?? 0) < 2) {
    const error = h('p', { class: 'error', role: 'alert' });
    const suggested = storage.get('last-couple');
    const form = h(
      'form',
      {
        class: 'card stack',
        onsubmit: (e) => {
          e.preventDefault();
          submitting(form, error, async () => {
            // the couple joins as one of its people who uses this device
            const code = form.code.value.trim().toUpperCase();
            const { couple: own } = await api(`/couples/${encodeURIComponent(code)}`);
            const mine = own.members.find((m) => storage.get(`key:${m.id}`));
            if (!mine) throw new Error('Na tomhle zařízení ve vašem páru nejsi. Otevři tenhle odkaz tam, kde máte svůj pár.');
            const { couple } = await api(`/couples/${view.code}/couples`, { method: 'POST', body: { code, memberId: mine.id } });
            applyCouple(couple);
            render();
          });
        },
      },
      h('h1', null, `${spaceTitle(c)} vás zvou na dvojité rande`),
      h('p', { class: 'muted' }, 'Připojte se jako pár: napiš kód vašeho páru (najdeš ho na stránce páru). Vaše týdny se vezmou odtamtud.'),
      h('label', { for: 'code' }, 'Kód vašeho páru'),
      h('input', {
        id: 'code', name: 'code', autocomplete: 'off', autocapitalize: 'characters', placeholder: 'Např. K7QX2MPA', required: true,
        // this device's couple, unless it is already in (then someone here is one of the people)
        value: suggested && !c.members.some((m) => storage.get(`key:${m.id}`)) ? suggested : '',
      }),
      h('button', { type: 'submit', class: 'btn primary go' }, 'Připojit náš pár'),
      error,
    );
    parts.push(form);
  }
  if (c.members.length) {
    parts.push(
      h(
        'section',
        { class: 'card stack center' },
        h('h2', null, (c.pairs ?? 0) < 2 ? 'Nebo jsi už tady?' : 'Kdo jsi?'),
        h('div', { class: 'who-buttons' }, c.members.map((m) => h('button', { class: 'btn big', type: 'button', onclick: () => chooseMe(m.id) }, m.name))),
      ),
    );
  }
  mount(...parts);
}

// ---------------------------------------------------------------- double dates (on a couple's page)

/** A couple's double dates, and starting or joining one. */
function doubleCard() {
  const codes = view.couple.doubles ?? [];
  const error = h('p', { class: 'error', role: 'alert' });
  const joinForm = h(
    'form',
    {
      class: 'double-join',
      onsubmit: (e) => {
        e.preventDefault();
        submitting(joinForm, error, async () => {
          const raw = joinForm.code.value.trim();
          const target = (raw.match(/#\/p\/([A-Za-z0-9]+)/)?.[1] ?? raw).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
          await api(`/couples/${target}/couples`, { method: 'POST', body: { code: view.code, memberId: view.meId } });
          storage.set(`me:${target}`, view.meId);
          location.hash = `#/p/${target}`;
        });
      },
    },
    h('label', { for: 'double-code' }, 'Máte odkaz nebo kód od jiného páru?'),
    h('div', { class: 'idea-form__row' },
      h('input', { id: 'double-code', name: 'code', autocomplete: 'off', placeholder: 'Kód nebo odkaz dvojitého rande', required: true }),
      h('button', { type: 'submit', class: 'btn' }, 'Připojit')),
    error,
  );
  const list = codes.length
    ? h('ul', { class: 'double-list' }, codes.map((code) => {
        const label = h('span', null, `Dvojité rande · ${code}`);
        api(`/couples/${code}`, { as: view.meId }).then(({ couple }) => { label.textContent = spaceTitle(couple) || label.textContent; }).catch(() => {});
        return h('li', null, h('a', { class: 'best__item double-link', href: `#/p/${code}` }, label, h('span', { 'aria-hidden': 'true' }, '→')));
      }))
    : null;
  return h(
    'section',
    { class: 'card double stack', 'aria-labelledby': 'double-h' },
    h('h2', { id: 'double-h' }, 'Dvojité rande'),
    h('p', { class: 'muted' }, 'Naplánujte něco s jiným párem: kalendář ukáže dny, kdy můžete všichni čtyři, a nápady i rande si odhlasujete společně.'),
    list,
    // one double date at a time: while there is one, it can only be ended
    codes.length
      ? h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onclick: (e) => leaveDouble(e, codes[0]) }, 'Ukončit dvojité rande'))
      : [h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn primary', onclick: startDouble }, 'Vytvořit dvojité rande')), joinForm],
  );
}

/** Ending takes two taps: the first asks, the second leaves. */
async function leaveDouble(e, code) {
  const button = e.currentTarget;
  if (!button.dataset.sure) {
    button.dataset.sure = '1';
    button.textContent = 'Opravdu ukončit? Klepni znovu';
    setTimeout(() => {
      if (!button.isConnected) return;
      delete button.dataset.sure;
      button.textContent = 'Ukončit dvojité rande';
    }, 4000);
    return;
  }
  button.disabled = true;
  try {
    await api(`/couples/${code}/couples`, { method: 'DELETE', body: { memberId: view.meId } });
    view.couple.doubles = (view.couple.doubles ?? []).filter((c) => c !== code);
    if (view.doubleInvite === code) view.doubleInvite = null;
    render();
    toast('Dvojité rande je ukončené', 'saved', 2000);
  } catch (err) {
    toast(err.message, 'error', 3500);
    button.disabled = false;
  }
}

async function startDouble(e) {
  const button = e.currentTarget;
  button.disabled = true;
  try {
    const { couple } = await api('/couples', { method: 'POST', body: { kind: DOUBLE, from: view.code, memberId: view.meId } });
    storage.set(`me:${couple.code}`, view.meId);
    view.couple.doubles = [...new Set([...(view.couple.doubles ?? []), couple.code])];
    view.doubleInvite = couple.code;
    render();
    window.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
  } catch (err) {
    toast(err.message, 'error', 3500);
    button.disabled = false;
  }
}

// ---------------------------------------------------------------- main page

function topbar() {
  const mine = view.meId ? me() : null;
  return h(
    'header',
    { class: 'topbar' },
    h('a', { href: '#/', class: 'brand' }, heart(), 'Kebábkův date picker'),
    kindOf(view.couple) === COUPLE ? null : spaceHeading(),
    mine ? whoMenu(mine) : null,
  );
}

/** Who this device is: a small initial in the corner; tapping it shows your name and the link for your other devices. */
function whoMenu(mine) {
  const menu = h(
    'div',
    { id: 'who-menu', class: 'who-menu', popover: 'auto', 'aria-label': mine.name },
    h('div', { class: 'who-menu__head' }, h('span', { class: 'who-avatar is-big', 'aria-hidden': 'true' }, initial(mine.name)), h('strong', null, mine.name)),
    h('button', { type: 'button', class: 'who-menu__item', onclick: () => { menu.hidePopover(); copyPersonalLink(); } },
      h('span', null, 'Další zařízení'), h('span', { class: 'small muted' }, 'Jen pro tebe, neposílej ho dál')),
    h('button', {
      type: 'button',
      role: 'switch',
      class: 'who-menu__item who-menu__switch',
      'aria-checked': String(isDark()),
      onclick: (e) => {
        setTheme(!isDark());
        e.currentTarget.setAttribute('aria-checked', String(isDark()));
      },
    }, h('span', null, 'Tmavý režim'), h('span', { class: 'switch', 'aria-hidden': 'true' })),
  );
  return [
    h('button', { type: 'button', class: 'who-avatar', popovertarget: 'who-menu', 'aria-label': `${mine.name}: možnosti` }, initial(mine.name)),
    menu,
  ];
}

const isDark = () => document.documentElement.dataset.theme === 'dark';

/** Light (the valentine colours) is the default; dark is this device's own choice. See theme.js. */
function setTheme(dark) {
  if (dark) document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
  storage.set('theme', dark ? 'dark' : null);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#1b1517' : '#faf6f3');
}

/** Forget who this device is, to pick someone else (only from the dev menu: in real use you are always yourself). */
function switchMe() {
  if (!view) return;
  storage.set(`me:${view.code}`, null);
  view.meId = null;
  render();
}

const initial = (name) => [...name.trim()][0]?.toLocaleUpperCase('cs') ?? '?';

/** A link that makes another device of yours act as you: it carries your key, so it is only for you. */
async function copyPersonalLink() {
  const key = storage.get(`key:${view.meId}`);
  if (!key) return;
  const link = `${location.origin}${location.pathname}#/p/${view.code}/klic/${view.meId}/${key}`;
  try {
    await navigator.clipboard.writeText(link);
  } catch {
    // no clipboard API (plain http): the old way, through a hidden field
    const field = h('textarea', { readonly: true });
    field.value = link;
    Object.assign(field.style, { position: 'fixed', opacity: '0', pointerEvents: 'none' });
    document.body.append(field);
    field.select();
    document.execCommand('copy');
    field.remove();
  }
  toast('Odkaz zkopírovaný', 'saved', 2000);
}

function spaceHeading() {
  const c = view.couple;
  const mine = c.members.find((m) => m.id === view.meId);
  return h(
    'p',
    { class: 'space-title' },
    h('span', { class: 'chip' }, kindOf(c) === DOUBLE ? 'Dvojité rande' : 'Skupina'),
    h('strong', null, spaceTitle(c) || 'Nová skupina'),
    kindOf(c) === DOUBLE && mine && storage.get(`home:${mine.id}`) ? h('a', { class: 'link small', href: `#/p/${storage.get(`home:${mine.id}`)}` }, 'Zpět na váš pár') : null,
  );
}

function renderCouple() {
  // a date that has passed since the page was opened is not shown as the chosen day
  if (parseDateKey(view.selected) < startOfDay(new Date())) view.selected = dateKey(new Date());
  announcePlanChanges(); // the first time only notes what is there
  const tabs = tabsOf();
  if (!tabs.some((t) => t.id === view.tab)) view.tab = tabs[0].id;
  const panels = {
    ideas: [inviteOpen() ? inviteCard() : null, ideasCard(), ideaCards()],
    calendar: calendarCards(),
    // a double date just created: its invite stays here, so the link can be sent right away
    double: [view.doubleInvite ? inviteCard(DOUBLE, view.doubleInvite) : null, doubleCard()],
  };
  mount(
    topbar(),
    // a proposal waits for an answer whichever tab is open
    h('div', { id: 'prompts', class: 'prompts' }, promptCards()),
    ...tabs.map((t) => h('div', { class: 'tab-panel', id: `tab-${t.id}`, 'data-tab': t.id, hidden: t.id !== view.tab }, panels[t.id])),
    tabBar(tabs),
  );
}

// ---------------------------------------------------------------- tabs (the bar at the bottom, like an app)

const TAB_ICONS = {
  // a stack of cards with a heart: the swipe deck
  ideas: '<rect x="6" y="3.5" width="12" height="16" rx="2.5"/><path d="M4 7.5v10a3 3 0 0 0 3 3h8"/><path d="M12 14.2s-2.6-1.6-2.6-3.3a1.5 1.5 0 0 1 2.6-1 1.5 1.5 0 0 1 2.6 1c0 1.7-2.6 3.3-2.6 3.3z"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 17h.01M12 17h.01"/>',
  // two hearts side by side: two couples
  double: '<path d="M8.5 18s-5-3-5-6.6a2.8 2.8 0 0 1 5-1.7 2.8 2.8 0 0 1 5 1.7"/><path d="M15.5 20s-5-3-5-6.6a2.8 2.8 0 0 1 5-1.7 2.8 2.8 0 0 1 5 1.7c0 3.6-5 6.6-5 6.6z"/>',
};

function tabsOf() {
  return [
    { id: 'ideas', label: 'Nápady' },
    { id: 'calendar', label: 'Kalendář' },
    kindOf(view.couple) === COUPLE ? { id: 'double', label: 'Dvojité rande' } : null,
  ].filter(Boolean);
}

function tabIcon(id) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'tabbar__icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = TAB_ICONS[id];
  return svg;
}

function tabBar(tabs) {
  return h(
    'nav',
    { class: 'tabbar', 'aria-label': 'Sekce' },
    h(
      'div',
      { class: 'tabbar__inner' },
      tabs.map((t) =>
        h('button', {
          type: 'button',
          class: 'tabbar__tab',
          'data-tab': t.id,
          'aria-controls': `tab-${t.id}`,
          'aria-current': t.id === view.tab ? 'page' : null,
          onclick: () => showTab(t.id),
        }, tabIcon(t.id), h('span', null, t.label)),
      ),
    ),
  );
}

/** Switch to a tab. Each tab keeps its own scroll position; tapping the open tab again goes back to its top. */
function showTab(id, { scroll = true } = {}) {
  if (!view) return;
  view.tabScroll ??= {};
  if (id === view.tab) {
    if (scroll) window.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
    return;
  }
  view.tabScroll[view.tab] = window.scrollY;
  view.tab = id;
  for (const panel of document.querySelectorAll('.tab-panel')) panel.hidden = panel.dataset.tab !== id;
  for (const tab of document.querySelectorAll('.tabbar__tab')) {
    if (tab.dataset.tab === id) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  if (scroll) window.scrollTo(0, view.tabScroll[id] ?? 0);
}

/** The invite stays while there is room: a couple until two, a group until eight, a double date until two couples. */
function inviteOpen() {
  const c = view.couple;
  if (kindOf(c) === DOUBLE) return (c.pairs ?? 0) < 2;
  return c.members.length < MAX_MEMBERS[kindOf(c)];
}

const INVITES = {
  [COUPLE]: { title: 'Pozvi svůj protějšek', text: 'Pošli mu nebo jí tenhle odkaz. Mezitím si můžeš vyplnit svůj týden.', code: 'Kód páru' },
  [GROUP]: { title: 'Pozvi kamarády', text: 'Pošli jim tenhle odkaz (skupina má místo pro 8 lidí). Každý si vyplní svůj týden.', code: 'Kód skupiny' },
  [DOUBLE]: { title: 'Pozvi druhý pár', text: 'Pošli jim tenhle odkaz. Připojí se kódem svého páru a jejich týdny se vezmou odtamtud.', code: 'Kód dvojitého rande' },
};

function inviteCard(kind = kindOf(view.couple), code = view.code) {
  const invite = INVITES[kind];
  const link = `${location.origin}${location.pathname}#/p/${code}`;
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
    h('h2', null, invite.title),
    h('p', { class: 'muted' }, invite.text),
    h('div', { class: 'copy-row' }, input, copyBtn, shareBtn),
    h('p', { class: 'small muted' }, `${invite.code}: `, h('strong', { class: 'code' }, code)),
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
  document.querySelector(`[data-row="${uid}"] input`)?.focus();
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

function openWeekly() {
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

/** A modal enters from slightly below and smaller, centered (no trigger to grow from); the backdrop fades. */
function animateDialog(dialog, opening) {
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

// ---------------------------------------------------------------- the calendar

/** The month and its legend; the chosen day, the planned dates and the best days are cards of their own below. */
function calendarCard() {
  return h(
    'section',
    { class: 'card calendar', id: 'calendar', 'aria-label': 'Kalendář' },
    periodNav(),
    h('div', { id: 'cal-grid' }, calendarGrid()),
    legend(),
    h('div', { id: 'cal-export', class: 'cal-export' }, calendarExport()),
  );
}

/** The Kalendář tab, one card per thing: the month, the chosen day, planned dates, best days, then the usual week. */
function calendarCards() {
  return [
    calendarCard(),
    dayPanel(),
    h('section', { id: 'plans', class: 'card plans' }, plansList()),
    h('section', { id: 'best-days', class: 'card best-days' }, bestDays()),
    weeklyCard(),
  ];
}

/** Redraw what the schedules decide (the month, the best days, the chosen day's summary), never a field. */
function refreshCalendar() {
  const parts = [['cal-grid', calendarGrid], ['cal-export', calendarExport], ['best-days', bestDays], ['day-summary', daySummary]];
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
  // the year once, at the end, so it fits one line on a phone ("Listopad – leden 2027"): the weeks shown never go
  // back before this one, so the first month's year is plain from the grid
  if (a === b) return `${capitalize(a)} ${first.getFullYear()}`;
  return `${capitalize(a)} – ${b} ${last.getFullYear()}`;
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
    h('li', null, h('span', { class: 'swatch free' }), together() ? `${Everyone()} můžete` : 'Můžeš'),
    h('li', null, h('span', { class: 'swatch maybe' }), 'Záleží'),
    h('li', null, h('span', { class: 'swatch busy' }), 'Nevyjde'),
    h('li', null, heart('legend-heart'), 'Nejlepší dny'),
    h('li', null, h('span', { class: 'cal-plan is-set legend-plan' }), 'Rande'),
  );
}

function statusText(plan) {
  if (plan.past) return 'už proběhlo';
  if (!plan.best) return 'nevyjde';
  if (plan.best.status === FREE) return `${together() ? `${everyone()} můžete` : 'můžeš'} ${timeRange(plan.best.from, plan.best.to)}`;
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
    const plans = plansOn(view.couple, key);
    // a day with an agreed date no longer needs the best-day heart
    const accepted = plans.some((p) => p.status === ACCEPTED);
    const showBest = best.has(key) && !accepted;
    const planLabel = plans.map((p) => `, rande: ${p.text} (${p.status === ACCEPTED ? 'domluveno' : 'návrh'})`).join('');
    cells.push(
      h(
        'button',
        {
          type: 'button',
          class: classes.join(' '),
          dataset: { status },
          disabled: plan.past,
          'aria-pressed': String(view.selected === key),
          'aria-label': `${dayTitle(date)}: ${statusText(plan)}${showBest ? ', jeden z nejlepších dnů' : ''}${dayEntry(view.schedule, date) ? ', upravený den' : ''}${planLabel}`,
          onclick: () => selectDay(key),
        },
        i === 0 || date.getDate() === 1 ? h('span', { class: 'cal-mon', 'aria-hidden': 'true' }, MONTHS_SHORT[date.getMonth()]) : null,
        h('span', { class: 'cal-num' }, date.getDate()),
        showBest ? heart('cal-heart') : null,
        plans.length ? h('span', { class: `cal-plan${accepted ? ' is-set' : ''}`, 'aria-hidden': 'true' }) : null,
      ),
    );
  }
  return h('div', { class: 'cal-grid' }, cells);
}

function selectDay(key) {
  view.dayFresh = view.selected !== key;
  view.selected = key;
  view.dayPlanning = null;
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
    h('h2', null, together() ? 'Nejlepší dny' : 'Kdy máš volno'),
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
                // every day here is free unless it says otherwise, so only "depends" gets a label
                d.status === FREE ? null : h('span', { class: `badge ${d.status}` }, `Záleží na: ${d.dependsOn.map((x) => x.name).join(', ')}`),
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
    'section',
    { class: `card day${takeFlag('dayFresh') ? ' is-fresh' : ''}`, id: 'day' },
    h('h2', null, dayTitle(date), h('span', { class: 'chip' }, relativeDay(date))),
    h('div', { id: 'day-summary', class: 'day__summary' }, daySummary()),
    dayEditor(date),
    dayPlanner(date),
  );
}

function daySummary() {
  const date = parseDateKey(view.selected);
  const everyone = people();
  const plan = dayPlan(everyone, date);
  const out = [dayPlansSummary(view.selected)];
  if (!plan.best) {
    out.push(h('p', { class: 'result busy' }, together() ? 'Tenhle den to nevyjde: nemáte spolu volné ani 2 hodiny v kuse.' : 'Tenhle den nemáš volné ani 2 hodiny v kuse.'));
  } else if (plan.best.status === FREE) {
    out.push(h('p', { class: 'result free' }, heart('result-heart'), `${together() ? `${Everyone()} můžete` : 'Můžeš'} ${timeRange(plan.best.from, plan.best.to)}`));
  } else {
    out.push(h('p', { class: 'result maybe' }, `Záleží na: ${plan.best.dependsOn.map((x) => x.name).join(', ')} · ${timeRange(plan.best.from, plan.best.to)}`));
    for (const d of plan.best.dependsOn.filter((x) => x.note)) out.push(h('p', { class: 'note' }, `${d.name}: „${d.note}“`));
  }
  // the per-person lines only add something when someone is not simply free
  const ranges = everyone.map((p) => rangesOn(p.schedule, date));
  if (plan.best?.status === FREE && ranges.every((rs) => rs.every((r) => r.kind === FREE))) return out;
  out.push(
    h(
      'ul',
      { class: 'people' },
      everyone.map((p, i) => {
        const words = p.isMe ? MY_KIND : THEIR_KIND;
        const text = ranges[i].length ? ranges[i].map((r) => rangeText(r, words)).join(', ') : p.isMe ? 'můžu celý den' : 'může celý den';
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

  const body = [];
  if (mode === null) {
    body.push(h('button', { type: 'button', class: 'link', onclick: () => setDayMode(key, CUSTOM) }, '+ Nastavit časy'));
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
      h('button', { type: 'button', class: 'link', onclick: () => setDayMode(key, null) }, 'Zrušit vlastní časy'),
    );
  }

  return h(
    'div',
    { class: 'day__editor' },
    h('p', { class: 'label', id: 'day-mode-label' }, 'Tvůj den'),
    h(
      'div',
      { class: 'segmented', role: 'group', 'aria-labelledby': 'day-mode-label' },
      DAY_MODES.map((m) => h('button', { type: 'button', 'aria-pressed': String(mode === m.mode), onclick: () => setDayMode(key, mode === m.mode ? null : m.mode) }, m.label)),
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

// ---------------------------------------------------------------- date ideas

const DECK_SHOWN = 3; // cards drawn in the stack
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function ideaCount(n) {
  if (n === 1) return '1 nápad';
  return n > 1 && n < 5 ? `${n} nápady` : `${n} nápadů`;
}

function ideaSource(idea) {
  if (!idea.by) return null; // a built-in idea needs no label
  if (idea.by === view.meId) return 'Tvůj nápad';
  const author = view.couple.members.find((m) => m.id === idea.by);
  return author ? `Navrhuje ${author.name}` : 'Nápad';
}

function setLocalVote(ideaId, vote) {
  if (!view.meId) return;
  const votes = ((view.couple.votes ??= {})[view.meId] ??= {});
  if (vote === null) delete votes[ideaId];
  else votes[ideaId] = vote;
}

/** My deck, with the card already on top kept there (a partner's new idea must not swap it away). */
function myDeck() {
  const deck = deckFor(view.couple, view.meId);
  const i = deck.findIndex((idea) => idea.id === view.deckTop);
  if (i > 0) deck.unshift(deck.splice(i, 1)[0]);
  view.deckTop = deck[0]?.id ?? null;
  return deck;
}

function ideasCard() {
  view.knownMatches ??= new Set(matchesOf(view.couple).map((i) => i.id));
  return h(
    'section',
    { class: 'card ideas', id: 'ideas', 'aria-labelledby': 'ideas-h' },
    h(
      'div',
      { class: 'ideas-hero' },
      h('p', { class: 'ideas-hero__kicker' }, heart(), 'Nápady na rande'),
      h('h2', { id: 'ideas-h' }, 'Na co máš chuť?'),
      h('p', { class: 'muted' }, others().length > 1 ? 'Doprava chci, doleva nechci. Co chce většina, je shoda.' : others().length ? `Doprava chci, doleva nechci. Když to chce i ${theOthers()}, máte shodu.` : 'Doprava chci, doleva nechci. Shody uvidíte, až se připojí protějšek.'),
      h('span', { id: 'deck-count', class: 'deck-count' }, deckCountText()),
    ),
    h('div', { id: 'deck', class: 'deck-wrap' }, deckView()),
  );
}

/** Under the deck: adding your own idea (with the ones you added), then the matches. */
function ideaCards() {
  return [
    h(
      'section',
      { class: 'card stack idea-add', 'aria-labelledby': 'idea-add-h' },
      h('h2', { id: 'idea-add-h' }, 'Máš nápad?'),
      ideaForm(),
      h('div', { id: 'my-ideas', class: 'idea-lists' }, myIdeas()),
    ),
    h('section', { class: 'card stack', 'aria-labelledby': 'matches-h' }, h('div', { id: 'idea-lists', class: 'idea-lists' }, ideaLists())),
  ];
}

function deckCountText() {
  const n = deckFor(view.couple, view.meId).length;
  return n ? `Zbývá ${ideaCount(n)}` : '';
}

function deckView() {
  const deck = myDeck();
  const undo = view.lastSwipe
    ? h('button', { type: 'button', class: 'link undo', onclick: undoSwipe }, 'Vrátit poslední')
    : null;

  if (!deck.length) {
    const rejected = allIdeas(view.couple).filter((i) => voteOf(view.couple, view.meId, i.id) === NO);
    return [
      h(
        'div',
        { class: 'deck-empty' },
        heart('deck-empty__heart'),
        h('p', null, h('strong', null, 'Všechno máš projeté.')),
        h('p', { class: 'muted small' }, others().length ? `Přidej vlastní nápad, nebo počkej, co vymyslí ${theOthers()}.` : 'Přidej vlastní nápad.'),
        rejected.length
          ? h('button', { type: 'button', class: 'link', onclick: reviewRejected }, `Projít znovu odmítnuté (${rejected.length})`)
          : null,
      ),
      undo,
    ];
  }

  const shown = deck.slice(0, DECK_SHOWN);
  const before = view.deckDepths ?? {};
  view.deckDepths = Object.fromEntries(shown.map((idea, depth) => [idea.id, depth]));
  const cards = shown.map((idea, depth) => ideaCardEl(idea, depth, before[idea.id])).reverse(); // top card last, so it paints on top
  return [
    h('div', { class: 'deck', role: 'group', 'aria-label': 'Nápady k výběru. Šipka doprava chci, doleva nechci.' }, cards),
    h(
      'div',
      { class: 'deck-actions' },
      h('button', { type: 'button', class: 'swipe-btn no', 'aria-label': 'Nechci', onclick: () => swipeTop(NO) }, crossIcon()),
      h('button', { type: 'button', class: 'swipe-btn yes', 'aria-label': 'Chci', onclick: () => swipeTop(YES) }, heart()),
    ),
    undo,
  ];
}

function ideaCardEl(idea, depth, depthBefore) {
  const top = depth === 0;
  const card = h(
    'article',
    {
      class: `idea-card tone-${toneOf(idea)}`,
      dataset: { depth: depthBefore ?? depth, id: idea.id },
      tabindex: top ? 0 : null,
      'aria-hidden': top ? null : 'true',
      'aria-label': top ? [idea.text, ideaSource(idea)].filter(Boolean).join('. ') + '.' : null,
    },
    h('span', { class: 'idea-card__glow', 'aria-hidden': 'true' }),
    h('span', { class: 'idea-card__deco', 'aria-hidden': 'true' }, heart('deco a'), heart('deco b'), heart('deco c')),
    h('span', { class: 'stamp yes', 'aria-hidden': 'true' }, heart(), 'Chci'),
    h('span', { class: 'stamp no', 'aria-hidden': 'true' }, 'Nechci'),
    ideaSource(idea) ? h('p', { class: 'idea-card__from' }, ideaSource(idea)) : null,
    h('span', { class: 'idea-card__emoji', 'aria-hidden': 'true' }, emojiOf(idea)),
    h('p', { class: 'idea-card__text' }, idea.text),
  );
  // cards that moved up the stack slide into place instead of jumping
  if (depthBefore !== undefined && depthBefore !== depth) requestAnimationFrame(() => requestAnimationFrame(() => (card.dataset.depth = depth)));
  if (top) makeSwipeable(card, idea);
  return card;
}

/** Drag the top card: far enough (or flicked) to a side is a vote, otherwise it springs back. */
function makeSwipeable(card, idea) {
  let start = null;
  let dx = 0;
  let dy = 0;
  const place = () => {
    card.style.transform = `translate(${dx}px, ${dy * 0.25}px) rotate(${dx / 16}deg)`;
    card.style.setProperty('--yes', String(Math.max(0, Math.min(1, dx / 90))));
    card.style.setProperty('--no', String(Math.max(0, Math.min(1, -dx / 90))));
  };
  const reset = () => {
    card.classList.remove('is-dragging');
    card.style.transform = '';
    card.style.setProperty('--yes', '0');
    card.style.setProperty('--no', '0');
  };
  card.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || view.swiping) return;
    start = { x: e.clientX, y: e.clientY, t: performance.now() };
    dx = dy = 0;
    card.setPointerCapture(e.pointerId);
    card.classList.add('is-dragging');
    view.dragging = true;
  });
  card.addEventListener('pointermove', (e) => {
    if (!start) return;
    dx = e.clientX - start.x;
    dy = e.clientY - start.y;
    place();
  });
  card.addEventListener('pointerup', () => {
    if (!start) return;
    const speed = Math.abs(dx) / Math.max(1, performance.now() - start.t);
    start = null;
    view.dragging = false;
    if (Math.abs(dx) > card.offsetWidth * 0.3 || (speed > 0.6 && Math.abs(dx) > 40)) swipe(idea, dx > 0 ? YES : NO, card, dy);
    else reset();
  });
  card.addEventListener('pointercancel', () => {
    start = null;
    view.dragging = false;
    reset();
  });
  card.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') swipe(idea, YES, card);
    else if (e.key === 'ArrowLeft') swipe(idea, NO, card);
    else return;
    e.preventDefault();
  });
}

function swipeTop(vote) {
  const card = document.querySelector('.idea-card[tabindex="0"]'); // the top card, even mid-slide
  const idea = myDeck()[0];
  if (idea) swipe(idea, vote, card);
}

/** Throw the card off to the side, then record the vote. */
function swipe(idea, vote, card, dy = 0) {
  if (view.swiping) return;
  view.swiping = true;
  if (vote === YES) heartBurst();
  const v = view;
  const keepFocus = card && card.contains(document.activeElement);
  if (card) {
    const dir = vote === YES ? 1 : -1;
    card.classList.remove('is-dragging');
    card.classList.add('is-leaving');
    card.style.setProperty(vote === YES ? '--yes' : '--no', '1');
    if (!reducedMotion()) card.style.transform = `translate(${dir * card.offsetWidth * 1.5}px, ${dy * 0.25 + 30}px) rotate(${dir * 28}deg)`;
    card.style.opacity = '0';
  }
  setTimeout(() => {
    if (view !== v) return;
    view.swiping = false;
    castVote(idea, vote);
    if (keepFocus) document.querySelector('.idea-card[tabindex="0"]')?.focus();
  }, reducedMotion() ? 120 : 260);
}

async function castVote(idea, vote) {
  const v = view;
  const before = voteOf(v.couple, v.meId, idea.id);
  setLocalVote(idea.id, vote);
  v.pendingVotes[idea.id] = vote;
  v.lastSwipe = vote === null ? null : idea.id;
  if (vote === null) v.deckTop = idea.id; // an undone card comes back on top
  refreshIdeas(true);
  try {
    await api(`/couples/${v.code}/members/${v.meId}/votes/${encodeURIComponent(idea.id)}`, { method: 'PUT', body: { vote } });
  } catch (err) {
    if (view !== v) return;
    setLocalVote(idea.id, before);
    if (v.lastSwipe === idea.id) v.lastSwipe = null;
    toast(err.status === 404 ? 'Tenhle nápad mezitím někdo smazal.' : 'Nepodařilo se uložit. Zkus to znovu.', 'error', 3000);
    refreshIdeas(true);
  } finally {
    if (v.pendingVotes[idea.id] === vote) delete v.pendingVotes[idea.id];
  }
}

function undoSwipe() {
  const idea = allIdeas(view.couple).find((i) => i.id === view.lastSwipe);
  if (idea) castVote(idea, null);
}

/** Put every idea I said no to back into the deck. */
async function reviewRejected() {
  const v = view;
  const rejected = allIdeas(v.couple).filter((i) => voteOf(v.couple, v.meId, i.id) === NO);
  for (const idea of rejected) setLocalVote(idea.id, null);
  v.lastSwipe = null;
  refreshIdeas(true);
  const results = await Promise.allSettled(
    rejected.map((idea) => api(`/couples/${v.code}/members/${v.meId}/votes/${encodeURIComponent(idea.id)}`, { method: 'PUT', body: { vote: null } })),
  );
  if (view === v && results.some((r) => r.status === 'rejected')) toast('Některé nápady se nepodařilo vrátit.', 'error', 3000);
}

function ideaForm() {
  const error = h('p', { class: 'error', role: 'alert' });
  const input = h('input', { id: 'idea-text', name: 'idea', maxlength: MAX_IDEA, autocomplete: 'off', placeholder: 'Třeba večeře na lodi', required: true });
  const form = h(
    'form',
    {
      class: 'idea-form',
      onsubmit: (e) => {
        e.preventDefault();
        submitting(form, error, async () => {
          const { couple } = await api(`/couples/${view.code}/ideas`, { method: 'POST', body: { memberId: view.meId, text: input.value } });
          applyCouple(couple);
          input.value = '';
          refreshIdeas();
          toast('Přidáno', 'saved', 2000);
        });
      },
    },
    h('label', { for: 'idea-text', class: 'muted small' }, 'Přidej ho do balíčku, objeví se i ostatním.'),
    h('div', { class: 'idea-form__row' }, input, h('button', { type: 'submit', class: 'btn primary' }, 'Přidat')),
    error,
  );
  return form;
}

function ideaLists() {
  const matches = matchesOf(view.couple);
  const matchIds = new Set(matches.map((i) => i.id));
  const fresh = new Set(matches.filter((i) => !view.knownMatches.has(i.id)).map((i) => i.id));
  view.knownMatches = matchIds;

  const out = [h('h2', { id: 'matches-h' }, 'Shody')];
  if (!others().length) {
    out.push(h('p', { class: 'muted small' }, kindOf(view.couple) === COUPLE ? 'Shody uvidíš, až se připojí tvůj protějšek a začne swipovat.' : 'Shody uvidíš, až se připojí ostatní a začnou swipovat.'));
  } else if (!matches.length) {
    out.push(h('p', { class: 'muted small' }, view.couple.members.length > 2 ? 'Zatím žádná. Když bude většina chtít stejný nápad, objeví se tady.' : 'Zatím žádná. Když budete oba chtít stejný nápad, objeví se tady.'));
  } else {
    out.push(
      h(
        'ul',
        { class: 'idea-list matches' },
        matches.map((i) => {
          const plan = activePlanFor(view.couple, i.id, todayKey());
          const when = plan && parseDateKey(plan.date);
          const item = h(
            'li',
            { class: fresh.has(i.id) ? 'is-new' : null },
            heart('match-heart'),
            h('span', { class: 'idea-list__text' }, i.text),
            plan
              ? h('button', {
                  type: 'button',
                  class: `plan-chip ${plan.status}`,
                  'aria-label': `${plan.status === ACCEPTED ? 'Domluveno' : 'Navrženo'}: ${planWhenInline(plan)}`,
                  onclick: () => selectDay(plan.date),
                }, `${DAY_SHORT[weekday(when)]} ${fmtDate(when)}`)
              : h('button', {
                  type: 'button',
                  class: 'btn plan-btn',
                  'aria-expanded': String(view.planning === i.id),
                  onclick: () => {
                    view.planning = view.planning === i.id ? null : i.id;
                    refreshIdeas(true);
                    focusIn('#idea-lists .plan-form');
                  },
                }, 'Do kalendáře'),
          );
          if (view.planning !== i.id) return item;
          const form = planForm({ idea: i, onCancel: () => { view.planning = null; refreshIdeas(true); } });
          return [item, h('li', { class: 'plan-form-item' }, form)];
        }),
      ),
    );
  }

  // a new match: announce it once (the partner's swipe arrives with the poll)
  const newest = matches.find((i) => fresh.has(i.id));
  if (newest) queueMatch(newest);
  return out;
}

/** The ideas you added yourself, each with a way to delete it. */
function myIdeas() {
  const mine = allIdeas(view.couple).filter((i) => i.by === view.meId);
  if (!mine.length) return [];
  const matchIds = new Set(matchesOf(view.couple).map((i) => i.id));
  return [
    h('h3', null, 'Tvoje nápady'),
    h(
      'ul',
      { class: 'idea-list mine' },
      mine.map((i) =>
        h(
          'li',
          null,
          h('span', { class: 'idea-list__text' }, i.text),
          matchIds.has(i.id) ? h('span', { class: 'chip' }, 'shoda') : null,
          h('button', { type: 'button', class: 'icon-btn remove', 'aria-label': `Smazat nápad ${i.text}`, onclick: () => deleteIdea(i) }, '×'),
        ),
      ),
    ),
  ];
}

async function deleteIdea(idea) {
  const v = view;
  try {
    const { couple } = await api(`/couples/${v.code}/ideas/${encodeURIComponent(idea.id)}`, { method: 'DELETE', body: { memberId: v.meId } });
    if (view !== v) return;
    if (v.lastSwipe === idea.id) v.lastSwipe = null;
    applyCouple(couple);
    refreshIdeas(true);
  } catch (err) {
    if (view === v) toast(err.message, 'error', 3000);
  }
}

/** Redraw the deck and the lists from the data; the deck is left alone while a card is held. */
function refreshIdeas(force = false) {
  if (!document.getElementById('ideas')) return;
  const count = document.getElementById('deck-count');
  if (count) count.textContent = deckCountText();
  const lists = document.getElementById('idea-lists');
  // an open "Do kalendáře" form is not redrawn under the fingers
  const listsBusy = lists && (view.planning || (lists.contains(document.activeElement) && document.activeElement.matches('input, select')));
  if (lists && (force || !listsBusy)) {
    lists.replaceChildren();
    append(lists, ideaLists());
  }
  const myList = document.getElementById('my-ideas');
  if (myList && (force || !myList.contains(document.activeElement))) {
    myList.replaceChildren();
    append(myList, myIdeas());
  }
  const deckEl = document.getElementById('deck');
  if (!deckEl || view.dragging || view.swiping) return;
  const shown = myDeck().slice(0, DECK_SHOWN).map((i) => i.id).join();
  const drawn = [...deckEl.querySelectorAll('.idea-card')].map((c) => c.dataset.id).reverse().join();
  if (!force && shown === drawn && Boolean(view.lastSwipe) === Boolean(deckEl.querySelector('.undo'))) return;
  deckEl.replaceChildren();
  append(deckEl, deckView());
}

/** A few small hearts float up from the deck after a "Chci". */
function heartBurst() {
  const deck = document.querySelector('#deck .deck');
  if (!deck || reducedMotion()) return;
  const burst = h('div', { class: 'heart-burst', 'aria-hidden': 'true' });
  for (let i = 0; i < 7; i++) {
    const el = heart('burst-heart');
    el.style.setProperty('--x', `${Math.round((Math.random() - 0.5) * 220)}px`);
    el.style.setProperty('--r', `${Math.round((Math.random() - 0.5) * 50)}deg`);
    el.style.setProperty('--s', String(0.6 + Math.random() * 0.7));
    el.style.animationDelay = `${i * 35}ms`;
    burst.append(el);
  }
  deck.append(burst);
  setTimeout(() => burst.remove(), 1100);
}

function crossIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'cross');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M7 7l10 10M17 7L7 17');
  svg.append(path);
  return svg;
}

// One picture per starter idea; your own ideas get one from a word in them, or a love letter.
const STARTER_EMOJI = {
  s01: '🧺', s02: '🍦', s03: '🍿', s04: '🍝', s05: '🎳', s06: '🎲', s07: '🏞️', s08: '⛸️',
  s09: '🔐', s10: '🎭', s11: '🥐', s12: '🌅', s13: '🖼️', s14: '⛳', s15: '🧗', s16: '🎬',
};
const WORD_EMOJI = [
  [/večeř|restaura|jídl|vař|pizz|sushi|burger|kebab|kebáb/i, '🍽️'],
  [/kafe|káv|kavár|čaj/i, '☕'],
  [/víno|vín|bar|drink|koktej|pivo/i, '🍷'],
  [/kino|film|seriál/i, '🎬'],
  [/procházk|výlet|hory|les|túr|příro/i, '🌿'],
  [/moře|pláž|koupa|bazén|jezer|loď|lodi/i, '🌊'],
  [/koncert|hudb|festival|tanec|tanč/i, '🎶'],
  [/hra|hry|deskov|playstation|xbox/i, '🎮'],
  [/kol[aoe]|bike/i, '🚲'],
  [/hvězd|noc|měsíc/i, '✨'],
  [/zmrzl|dort|sladk|čokol/i, '🍰'],
  [/sport|běh|posilov|fitness|tenis|lyž/i, '🏅'],
];

function emojiOf(idea) {
  return STARTER_EMOJI[idea.id] ?? WORD_EMOJI.find(([re]) => re.test(idea.text))?.[1] ?? '💌';
}

/** Each idea keeps one of four warm card tones, picked from its id. */
function toneOf(idea) {
  let n = 0;
  for (const ch of String(idea.id)) n = (n * 31 + ch.charCodeAt(0)) | 0;
  return Math.abs(n) % 4;
}

// ---------------------------------------------------------------- the match screen

/** A new match gets its own moment, with the soonest time you can all make; a toast when that would get in the way. */
function queueMatch(idea) {
  const v = view;
  const text = v.couple.members.length > 2 ? `Shoda! Většina chce: ${idea.text}` : `Shoda! Oba chcete: ${idea.text}`;
  if (v.matchDialog || activePlanFor(v.couple, idea.id, todayKey())) {
    toast(text, 'match', 3500);
    return;
  }
  v.matchDialog = 'pending';
  // let the swiped card fly off first
  setTimeout(() => {
    if (view !== v) return;
    if (document.querySelector('dialog[open]')) {
      v.matchDialog = null;
      toast(text, 'match', 3500);
      return;
    }
    showMatch(idea);
  }, reducedMotion() ? 50 : 380);
}

function showMatch(idea) {
  const v = view;
  const state = { idea, slots: matchSlots(), index: 0, busy: false, setup: !view.schedule?.weeklySet, curfew: null };
  const dialog = h('dialog', { class: 'match-dialog', 'aria-labelledby': 'match-h' });
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    closeMatch();
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) closeMatch(); // a click on the backdrop
  });
  v.matchDialog = { dialog, state };
  document.body.append(dialog);
  drawMatch();
  dialog.showModal();
  animateDialog(dialog, true);
}

function matchHearts() {
  if (reducedMotion()) return null;
  return h(
    'div',
    { class: 'match-hearts', 'aria-hidden': 'true' },
    Array.from({ length: 12 }, (_, i) => {
      const el = heart('match-float');
      el.style.setProperty('--x', `${4 + ((i * 37) % 92)}%`);
      el.style.setProperty('--s', String(0.5 + ((i * 7) % 6) / 8));
      el.style.setProperty('--d', `${(i * 130) % 1400}ms`);
      el.style.setProperty('--r', `${((i * 23) % 40) - 20}deg`);
      return el;
    }),
  );
}

const matchSlots = () => suggestSlots(people(), { days: PLAN_DAYS, limit: 5, taken: takenDays() });

// The first match asks for the usual week in one tap, so the suggested time fits.
const SETUPS = [
  { id: 'school', label: 'Po škole', hint: 've všední dny od 15:00', busy: { from: 8 * 60, to: 15 * 60, note: 'škola' } },
  { id: 'weekends', label: 'Víkendy', hint: 'jen sobota a neděle', busy: { from: 0, to: DAY_END, note: 'všední den' } },
  { id: 'any', label: 'Kdykoliv', hint: 'nic pravidelného', busy: null },
];
const CURFEWS = [null, 21 * 60, 22 * 60, 23 * 60];

function setupView(state) {
  return [
    h('div', { class: 'match-setup' },
      h('p', { class: 'match-slot__label' }, 'Než najdu termín'),
      h('p', { class: 'match-setup__q' }, 'Kdy obvykle můžeš?'),
      h('div', { class: 'match-setup__chips' },
        SETUPS.map((o) => h('button', { type: 'button', class: 'setup-chip', onclick: () => applySetup(o) }, h('strong', null, o.label), h('span', null, o.hint))),
        h('button', { type: 'button', class: 'setup-chip is-quiet', onclick: setupExactly }, h('strong', null, 'Nastavit přesně'), h('span', null, 'časy po dnech')),
      ),
      h('div', { class: 'match-setup__curfew', role: 'group', 'aria-label': 'Večerka' },
        h('span', { class: 'muted small' }, 'Doma musím být do'),
        CURFEWS.map((c) =>
          h('button', {
            type: 'button',
            class: 'curfew-chip',
            'aria-pressed': String(state.curfew === c),
            onclick: () => { state.curfew = c; drawMatch(); },
          }, c === null ? 'Bez večerky' : formatTime(c)),
        ),
      ),
    ),
    h('div', { class: 'match-actions' }, h('button', { type: 'button', class: 'link', onclick: () => closeMatch() }, 'Později')),
  ];
}

/** Save the tapped usual week, then show the suggestion it gives. */
function applySetup(option) {
  const m = view.matchDialog;
  const weekly = option.busy ? [0, 1, 2, 3, 4].map((day) => ({ day, ...option.busy, kind: BUSY })) : [];
  view.schedule.weekly = weekly;
  view.schedule.curfew = { weekday: m.state.curfew, weekend: null };
  view.schedule.weeklySet = true;
  view.weeklyRows = null;
  scheduleSave();
  Object.assign(m.state, { setup: false, slots: matchSlots(), index: 0 });
  refreshCalendar();
  drawMatch();
}

/** The detailed weekly form; the match waits in "Shody". */
async function setupExactly() {
  await closeMatch();
  showTab('calendar', { scroll: false });
  openWeekly();
  document.getElementById('weekly')?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
}

function drawMatch() {
  const m = view?.matchDialog;
  if (!m?.dialog) return;
  const { idea, slots, index, busy } = m.state;
  const slot = slots[index];
  const fans = wantedBy(view.couple, idea.id).map((x) => x.name);
  const who = view.couple.members.length > 2 ? `Chce to ${joinNames(fans)}.` : `${Everyone()} to chcete.`;

  let body;
  if (m.state.setup) {
    body = setupView(m.state);
  } else if (!slot) {
    body = [
      h('div', { class: 'match-slot is-empty' },
        h('p', { class: 'match-slot__label' }, 'Kdy na to?'),
        h('p', null, `V příštích 4 týdnech nemáte ${everyone()} volné ani 2 hodiny v kuse.`),
      ),
      h('div', { class: 'match-actions' },
        h('button', { type: 'button', class: 'btn primary', onclick: pickOwnDay }, 'Vybrat den ručně'),
        h('button', { type: 'button', class: 'link', onclick: () => closeMatch() }, 'Později'),
      ),
    ];
  } else {
    const last = index === slots.length - 1;
    body = [
      h('div', { class: `match-slot ${slot.status}`, 'aria-live': 'polite' },
        h('p', { class: 'match-slot__label' }, index === 0 ? 'Nejbližší společné volno' : `Další možnost · ${index + 1} z ${slots.length}`),
        h('p', { class: 'match-slot__day' }, dayTitle(slot.date), h('span', { class: 'chip' }, relativeDay(slot.date))),
        h('p', { class: 'match-slot__time' }, h('strong', null, `v ${formatTime(slot.start)}`), h('span', { class: 'muted' }, ` · volno ${timeRange(slot.from, slot.to)}`)),
        slot.status === MAYBE
          ? h('p', { class: 'match-slot__note' }, `Záleží na: ${slot.dependsOn.map((d) => (d.note ? `${d.name} (${d.note})` : d.name)).join(', ')}`)
          : null,
      ),
      h('div', { class: 'match-actions' },
        h('button', { type: 'button', class: 'btn primary match-propose', disabled: busy, onclick: proposeMatch },
          busy ? 'Posílám…' : `Navrhnout: ${proposeDay(slot.date)} ${formatTime(slot.start)}`),
        h('button', { type: 'button', class: 'btn', disabled: busy, onclick: last ? pickOwnDay : nextSlot }, last ? 'Vybrat jiný den' : 'Jiný termín'),
        h('button', { type: 'button', class: 'link', disabled: busy, onclick: () => closeMatch() }, 'Později'),
      ),
    ];
  }

  const hearts = m.drawn ? m.dialog.querySelector('.match-hearts') : matchHearts(); // they play once, not on every redraw
  m.dialog.replaceChildren();
  append(m.dialog, [
    hearts,
    h('div', { class: 'match-content' },
      h('p', { class: 'match-kicker' }, heart(), 'Je to shoda'),
      h('span', { class: `match-emoji tone-${toneOf(idea)}`, 'aria-hidden': 'true' }, emojiOf(idea)),
      h('h2', { id: 'match-h', tabindex: -1 }, idea.text),
      h('p', { class: 'muted' }, who),
      body,
    ),
  ]);
  if (!m.drawn || !m.dialog.contains(document.activeElement)) m.dialog.querySelector('.match-propose, .btn.primary, .setup-chip')?.focus();
  m.drawn = true;
}

/** "dnes", "zítra", else the day's name: "středa". */
function proposeDay(date) {
  const near = relativeDay(date);
  return near === 'dnes' || near === 'zítra' ? near : DAY_LONG[weekday(date)];
}

function nextSlot() {
  const m = view.matchDialog;
  m.state.index += 1;
  drawMatch();
}

async function proposeMatch() {
  const v = view;
  const m = v.matchDialog;
  const { idea, slots, index } = m.state;
  const slot = slots[index];
  m.state.busy = true;
  drawMatch();
  try {
    const body = { memberId: v.meId, ideaId: idea.id, date: dateKey(slot.date), time: slot.start };
    const { couple } = await api(`/couples/${v.code}/plans`, { method: 'POST', body });
    if (view !== v) return;
    applyCouple(couple);
    await closeMatch();
    refreshAll(true);
    toast(`Návrh poslán. ${capitalize(theOthers())} ho uvidí a odpoví.`, 'saved', 3000);
  } catch (err) {
    if (view !== v) return;
    await closeMatch();
    toast(err.message, 'error', 3500);
    refreshAll(true);
  }
}

/** The usual "Do kalendáře" form under the match, for a day of your own choosing. */
async function pickOwnDay() {
  const idea = view.matchDialog.state.idea;
  await closeMatch();
  view.planning = idea.id;
  refreshIdeas(true);
  const form = document.querySelector('#idea-lists .plan-form');
  form?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
  focusIn('#idea-lists .plan-form');
}

function closeMatch() {
  const v = view;
  const m = v?.matchDialog;
  if (!m?.dialog || m.closing) return Promise.resolve();
  m.closing = true;
  return animateDialog(m.dialog, false).then(() => {
    m.dialog.close();
    m.dialog.remove();
    if (v.matchDialog === m) v.matchDialog = null;
  });
}

// ---------------------------------------------------------------- plans: matched ideas on the calendar

const todayKey = () => dateKey(new Date());
const nameOf = (id) => view.couple.members.find((m) => m.id === id)?.name ?? 'Někdo';
const planWhen = (plan) => `${dayTitle(parseDateKey(plan.date))}${plan.time == null ? '' : ` v ${formatTime(plan.time)}`}`;
/** The same inside a sentence: "…, středa 2. 12. v 17:00". */
const planWhenInline = (plan) => planWhen(plan).toLocaleLowerCase('cs');

/** Upcoming plans worth listing: not past, and a declined one only for whoever proposed it (not one another date replaced). */
function upcomingPlans() {
  const today = todayKey();
  return plansOf(view.couple).filter((p) => p.date >= today && (p.status !== DECLINED || (p.by === view.meId && !p.clash)));
}

/** Days from today that already have a date, proposed or agreed: one date a day. */
function takenDays() {
  const today = todayKey();
  return new Set(plansOf(view.couple).filter((p) => p.date >= today && p.status !== DECLINED).map((p) => p.date));
}

/** What the calendar says about a proposed date, for whoever is asked. */
function calendarFit(plan) {
  const { best } = dayPlan(people(), parseDateKey(plan.date));
  if (!best) return 'Podle kalendáře to ten den nevychází.';
  const range = timeRange(best.from, best.to);
  if (plan.time != null && (plan.time < best.from || plan.time >= best.to)) return `Podle kalendáře máte ten den volno ${range}, ne v ${formatTime(plan.time)}.`;
  if (best.status === FREE) return `Podle kalendáře tehdy ${everyone()} můžete (${range}).`;
  return `Podle kalendáře záleží na: ${best.dependsOn.map((d) => d.name).join(', ')} (${range}).`;
}

// ---- the prompt for the one a date was proposed to

function promptCards() {
  const today = todayKey();
  return plansOf(view.couple)
    .filter((p) => p.status === PROPOSED && p.by !== view.meId && !answersOf(p)[view.meId] && p.date >= today)
    .map(proposalCard);
}

/** True the first time a proposal is drawn, so only a proposal that just arrived slides in. */
function isNewProposal(id) {
  view.seenProposals ??= new Set();
  if (view.seenProposals.has(id)) return false;
  view.seenProposals.add(id);
  return true;
}

function proposalCard(plan) {
  const date = parseDateKey(plan.date);
  const titleId = `proposal-${plan.id}`;
  return h(
    'section',
    { class: `card proposal${isNewProposal(plan.id) ? ' is-new' : ''}`, 'aria-labelledby': titleId },
    h('p', { class: 'proposal__from' }, heart(), `${nameOf(plan.by)} navrhuje rande`),
    h('h2', { id: titleId }, plan.text),
    h('p', { class: 'proposal__when' }, planWhen(plan), h('span', { class: 'chip' }, relativeDay(date))),
    h('p', { class: 'muted small' }, calendarFit(plan)),
    view.couple.members.length > 2 ? h('p', { class: 'small' }, tally(plan)) : null,
    view.counter === plan.id
      ? planForm({
          idea: { id: plan.ideaId, text: plan.text },
          replaces: plan.id,
          heading: 'Kdy by se ti to hodilo?',
          onCancel: () => { view.counter = null; refreshPlans(true); },
        })
      : h(
          'div',
          { class: 'proposal__actions' },
          h('button', { type: 'button', class: 'btn primary', onclick: () => answerPlan(plan, ACCEPTED) }, 'Jdu do toho'),
          h('button', { type: 'button', class: 'btn', onclick: () => { view.counter = plan.id; refreshPlans(true); focusIn('#prompts .plan-form'); } }, 'Jiný den'),
          h('button', { type: 'button', class: 'link', onclick: () => answerPlan(plan, DECLINED) }, 'Ne, díky'),
        ),
  );
}

function focusIn(selector) {
  document.querySelector(`${selector} input, ${selector} select, ${selector} button`)?.focus();
}

async function answerPlan(plan, answer) {
  const v = view;
  try {
    const { couple } = await api(`/couples/${v.code}/plans/${encodeURIComponent(plan.id)}`, { method: 'PUT', body: { memberId: v.meId, answer } });
    if (view !== v) return;
    applyCouple(couple);
    refreshAll();
    // in a group one yes may not settle it yet: say what the answer did
    const now = plansOf(couple).find((p) => p.id === plan.id) ?? plan;
    if (now.status === ACCEPTED) toast(`Domluveno: ${plan.text}, ${planWhenInline(plan)}`, 'match', 3500);
    else if (now.status === DECLINED) toast(couple.members.length > 2 ? `Většina nemůže: ${plan.text}` : `${nameOf(plan.by)} uvidí, že ten den ne.`, 'saved', 2800);
    else toast(answer === ACCEPTED ? `Díky! ${tally(now)}` : 'Díky, ostatní uvidí, že ten den ne.', 'saved', 3200);
  } catch (err) {
    if (view !== v) return;
    toast(err.message, 'error', 3500);
    refreshAll();
  }
}

// ---- proposing a date: from a match (pick the day) or from a day (pick the match)

/**
 * The form that proposes a matched idea for a date. Give `idea` to choose the day, or `date` to choose
 * the idea; `replaces` answers the partner's proposal with this one instead.
 */
function planForm({ idea = null, date = null, replaces, heading, onCancel }) {
  const error = h('p', { class: 'error', role: 'alert' });
  const uid = ++rowSeq;

  let ideaSelect = null;
  if (!idea) {
    ideaSelect = h(
      'select',
      { id: `plan-idea-${uid}`, 'aria-label': 'Který nápad' },
      matchesOf(view.couple).map((i) => h('option', { value: i.id }, i.text)),
    );
  }

  const time = h('input', {
    id: `plan-time-${uid}`,
    class: 'time',
    inputmode: 'decimal',
    autocomplete: 'off',
    maxlength: 5,
    placeholder: '18:00',
    onblur: () => {
      const m = parseTime(time.value);
      if (Number.isFinite(m) && m < DAY_END) time.value = formatTime(m);
    },
  });

  let dateInput = null;
  let quick = null;
  if (!date) {
    dateInput = h('input', { id: `plan-date-${uid}`, type: 'date', min: todayKey(), required: true });
    const taken = takenDays();
    const best = findBestDays(people(), { days: PLAN_DAYS, limit: PLAN_DAYS }).filter((d) => !taken.has(dateKey(d.date))).slice(0, 3);
    const chips = best.map((d) =>
      h(
        'button',
        {
          type: 'button',
          class: 'pick',
          'aria-pressed': 'false',
          onclick: (e) => {
            dateInput.value = dateKey(d.date);
            if (!time.value) time.value = formatTime(d.from);
            for (const b of quick.querySelectorAll('.pick')) b.setAttribute('aria-pressed', String(b === e.currentTarget));
          },
        },
        h('strong', null, `${DAY_SHORT[weekday(d.date)]} ${fmtDate(d.date)}`),
        ` ${timeRange(d.from, d.to)}`,
      ),
    );
    quick = chips.length ? h('div', { class: 'picks', role: 'group', 'aria-label': 'Nejlepší dny' }, chips) : null;
    dateInput.addEventListener('input', () => {
      for (const b of quick?.querySelectorAll('.pick') ?? []) b.setAttribute('aria-pressed', 'false');
    });
  }

  const form = h(
    'form',
    {
      class: 'plan-form',
      onsubmit: (e) => {
        e.preventDefault();
        submitting(form, error, async () => {
          const key = date ?? dateInput.value;
          if (!key) throw new Error('Vyber den.');
          let minutes = null;
          if (time.value.trim()) {
            minutes = parseTime(time.value);
            if (!Number.isFinite(minutes) || minutes >= DAY_END) throw new Error('Napiš čas třeba jako 18:00, nebo ho nech prázdný.');
          }
          const ideaId = idea?.id ?? ideaSelect.value;
          const body = { memberId: view.meId, ideaId, date: key, time: minutes, ...(replaces ? { replaces } : {}) };
          const { couple } = await api(`/couples/${view.code}/plans`, { method: 'POST', body });
          applyCouple(couple);
          view.counter = null;
          view.planning = null;
          const fromDay = view.dayPlanning !== null;
          view.dayPlanning = null;
          if (fromDay) render(); // the day panel closes its form
          else refreshAll(true);
          toast(`Návrh poslán. ${capitalize(theOthers())} ho uvidí a odpoví.`, 'saved', 2800);
        });
      },
    },
    heading ? h('p', { class: 'label' }, heading) : null,
    ideaSelect ? h('label', { for: ideaSelect.id }, 'Který nápad') : null,
    ideaSelect,
    quick ? h('p', { class: 'muted small' }, 'Nejlepší dny podle kalendáře:') : null,
    quick,
    h(
      'div',
      { class: 'plan-form__row' },
      dateInput ? h('label', { class: 'field' }, h('span', null, 'Den'), dateInput) : null,
      h('label', { class: 'field plan-form__time' }, h('span', null, 'Čas (nepovinné)'), time),
    ),
    h(
      'div',
      { class: 'plan-form__actions' },
      h('button', { type: 'submit', class: 'btn primary' }, replaces ? 'Navrhnout tenhle den' : 'Poslat návrh'),
      onCancel ? h('button', { type: 'button', class: 'link', onclick: onCancel }, 'Zrušit') : null,
    ),
    error,
  );
  return form;
}

// ---- the list beside the calendar

function plansList() {
  const list = upcomingPlans();
  if (!list.length) return [];
  return [
    h('h2', null, 'Naplánovaná rande'),
    h('ul', { class: 'plans-list' }, list.map(planItem)),
  ];
}

/** Under the calendar: every agreed date from today on, into the phone's calendar in one go. */
function calendarExport() {
  const agreed = upcomingPlans().filter((p) => p.status === ACCEPTED).length;
  if (!agreed) return [];
  return [
    h('a', { class: 'btn cal-export__btn', href: '#', onclick: (e) => openCalendarFile(e) }, calendarIcon(), 'Do kalendáře'),
    h('span', { class: 'muted small' }, 'Všechna domluvená rande'),
  ];
}

/**
 * A calendar file is only for the couple's own people, and a plain link can't carry the key: ask for a link that
 * works for a few minutes, then open it, so the phone offers to add the dates.
 */
async function openCalendarFile(e, planId) {
  e.preventDefault();
  try {
    const body = { memberId: view.meId, ...(planId ? { planId } : {}) };
    const { url } = await api(`/couples/${view.code}/calendar-link`, { method: 'POST', body });
    location.href = url;
  } catch (err) {
    toast(err.message, 'error', 3500);
  }
}

function calendarIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'cal-icon');
  const shape = document.createElementNS(ns, 'path');
  shape.setAttribute('d', 'M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM12 12v5M9.5 14.5h5');
  svg.append(shape);
  return svg;
}

const EVENT_MINUTES = 120; // as long as in src/ics.js: a date with a start time goes in for two hours

/** "Do kalendáře" (a calendar file for Apple Calendar, Outlook and others) and "Google", agreed dates only. */
function calendarLinks(plan) {
  return h(
    'span',
    { class: 'plan__cal' },
    h('a', { class: 'cal-link', href: '#', onclick: (e) => openCalendarFile(e, plan.id) }, 'Do kalendáře'),
    h('a', { class: 'cal-link', href: googleCalendarUrl(plan), target: '_blank', rel: 'noopener noreferrer' }, 'Google'),
  );
}

function googleCalendarUrl(plan) {
  const [y, m, d] = plan.date.split('-').map(Number);
  const ymd = (dt) => `${dt.getFullYear()}${pad(dt.getMonth() + 1)}${pad(dt.getDate())}`;
  const at = (dt) => `${ymd(dt)}T${pad(dt.getHours())}${pad(dt.getMinutes())}00`;
  let dates;
  if (plan.time == null) {
    dates = `${ymd(new Date(y, m - 1, d))}/${ymd(new Date(y, m - 1, d + 1))}`;
  } else {
    const start = new Date(y, m - 1, d, 0, plan.time);
    dates = `${at(start)}/${at(new Date(start.getTime() + EVENT_MINUTES * 60_000))}`;
  }
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: `Rande: ${plan.text}`,
    dates,
    details: `${view.couple.members.map((mm) => mm.name).join(' a ')}. Domluveno v Kebábkově date pickeru.`,
  });
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (zone) params.set('ctz', zone);
  return `https://calendar.google.com/calendar/render?${params}`;
}

function planStatus(plan) {
  const members = view.couple.members;
  if (plan.status === ACCEPTED) return h('span', { class: 'badge free' }, 'Domluveno');
  if (plan.status === DECLINED) {
    return h('span', { class: 'badge busy' }, members.length > 2 ? 'Většina nemůže' : `${nameOf(otherThan(plan.by))} ten den nemůže`);
  }
  if (plan.by !== view.meId && !answersOf(plan)[view.meId]) return h('span', { class: 'badge maybe' }, 'Čeká na tebe');
  return h('span', { class: 'badge maybe' }, `Čeká na: ${namesLabel(waitingOn(plan, members))}`);
}

/** "Souhlasí 2 z 4, stačí 3" for groups and double dates. */
function tally(plan) {
  const members = view.couple.members;
  const yes = members.filter((m) => answersOf(plan)[m.id] === ACCEPTED);
  return `Souhlasí ${yes.length} z ${members.length} (${namesLabel(yes)}), stačí ${needed(members.length)}.`;
}

const otherThan = (memberId) => view.couple.members.find((m) => m.id !== memberId)?.id;

function planItem(plan) {
  const confirming = view.confirmRemove === plan.id;
  return h(
    'li',
    { class: `plan plan--${plan.status}` },
    h(
      'button',
      { type: 'button', class: 'plan__open', onclick: () => selectDay(plan.date) },
      h('span', { class: 'plan__text' }, plan.text),
      h('span', { class: 'plan__when' }, planWhen(plan)),
    ),
    planStatus(plan),
    plan.status === ACCEPTED ? calendarLinks(plan) : null,
    confirming
      ? h(
          'span',
          { class: 'plan__confirm' },
          h('button', { type: 'button', class: 'link', onclick: () => removePlan(plan) }, plan.status === ACCEPTED ? 'Zrušit rande' : 'Smazat'),
          h('button', { type: 'button', class: 'link muted-link', onclick: () => { view.confirmRemove = null; refreshPlans(); } }, 'Nechat'),
        )
      : h('button', {
          type: 'button',
          class: 'icon-btn remove',
          'aria-label': `Odebrat z kalendáře: ${plan.text}`,
          onclick: () => { view.confirmRemove = plan.id; refreshPlans(); },
        }, '×'),
  );
}

async function removePlan(plan) {
  const v = view;
  v.confirmRemove = null;
  try {
    const { couple } = await api(`/couples/${v.code}/plans/${encodeURIComponent(plan.id)}`, { method: 'DELETE', body: { memberId: v.meId } });
    if (view !== v) return;
    applyCouple(couple);
    refreshAll(true);
    toast(plan.status === ACCEPTED ? 'Rande zrušeno.' : 'Odebráno z kalendáře.', 'saved', 2200);
  } catch (err) {
    if (view === v) toast(err.message, 'error', 3500);
  }
}

// ---- the chosen day: its plans and "plan a match here"

function dayPlansSummary(key) {
  const list = plansOn(view.couple, key);
  if (!list.length) return null;
  return h(
    'ul',
    { class: 'day-plans' },
    list.map((p) =>
      h(
        'li',
        null,
        heart('match-heart'),
        h('span', null, h('strong', null, p.text), p.time == null ? '' : ` v ${formatTime(p.time)}`),
        p.status === ACCEPTED ? h('span', { class: 'badge free' }, 'Domluveno') : h('span', { class: 'badge maybe' }, p.by === view.meId ? 'Návrh, čeká' : 'Návrh pro tebe'),
      ),
    ),
  );
}

function dayPlanner(date) {
  const key = dateKey(date);
  if (key < todayKey() || !matchesOf(view.couple).length) return null;
  if (view.dayPlanning !== key) {
    return h('button', { type: 'button', class: 'link day__plan-link', onclick: () => { view.dayPlanning = key; render(); focusIn('#day .plan-form'); } }, '+ Naplánovat sem nápad ze shod');
  }
  return h(
    'div',
    { class: 'day__plan' },
    planForm({ date: key, heading: 'Naplánovat sem nápad ze shod', onCancel: () => { view.dayPlanning = null; render(); } }),
  );
}

// ---- keeping it fresh

/** Redraw the prompts and the plans list; tell about proposals and answers that just arrived. */
function refreshPlans(force = false) {
  announcePlanChanges();
  const prompts = document.getElementById('prompts');
  const busy = prompts?.contains(document.activeElement) && document.activeElement.matches('input, select');
  const counterGone = view.counter && !plansOf(view.couple).some((p) => p.id === view.counter && p.status === PROPOSED);
  if (counterGone) view.counter = null;
  if (prompts && (force || (!busy && !view.counter))) {
    prompts.replaceChildren();
    append(prompts, promptCards());
  }
  const list = document.getElementById('plans');
  if (list) {
    list.replaceChildren();
    append(list, plansList());
  }
}

function refreshAll(force = false) {
  refreshPlans(force);
  refreshCalendar();
  refreshIdeas(force);
}

function announcePlanChanges() {
  const now = new Map(plansOf(view.couple).map((p) => [p.id, p.status]));
  const before = view.planStatus;
  view.planStatus = now;
  if (!before) return;
  // one message: a new proposal (also the other date in a counter-proposal) beats an answer
  let message = null;
  for (const plan of plansOf(view.couple)) {
    const was = before.get(plan.id);
    if (was === plan.status) continue;
    if (!was && plan.status === PROPOSED && plan.by !== view.meId) {
      message = [`${nameOf(plan.by)} navrhuje rande: ${plan.text}, ${planWhenInline(plan)}`, 'match', 2];
    } else if (was === PROPOSED && plan.status === ACCEPTED && (message?.[2] ?? 0) < 1) {
      const who = view.couple.members.length > 2 ? 'Většina souhlasí' : `${nameOf(otherThan(plan.by))} souhlasí`;
      if (plan.by === view.meId || answersOf(plan)[view.meId]) message = [`${who}: ${plan.text}, ${planWhenInline(plan)}`, 'match', 1];
    } else if (was === PROPOSED && plan.status === DECLINED && plan.clash && !message) {
      message = [`Návrh „${plan.text}“ padá: ten den už máte domluvené ${plan.clash.text}.`, '', 0];
    } else if (was === PROPOSED && plan.by === view.meId && plan.status === DECLINED && !message) {
      const who = view.couple.members.length > 2 ? 'Většina nemůže' : `${nameOf(otherThan(plan.by))} ten den nemůže`;
      message = [`${who}: ${plan.text}`, '', 0];
    }
  }
  if (message) toast(message[0], message[1], 5000);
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
    headers: memberHeaders(v.meId, true),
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

// ---------------------------------------------------------------- dev menu (` key, only with `npm run dev`)

let devModule = null;
const loadDev = async () => (devModule ??= await import('./dev.js'));

function devContext() {
  return {
    code: view?.code ?? null,
    meId: view?.meId ?? null,
    name: view?.couple && view.meId ? me()?.name ?? null : null,
    members: view?.couple?.members.length ?? 0,
    canAddMember: Boolean(view?.couple && inviteOpen() && kindOf(view.couple) !== DOUBLE),
    switchMe,
    toast,
  };
}

document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  if (e.code === 'Backquote' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    loadDev().then((m) => m.toggle(devContext()));
  } else if (e.key === 'Escape' && devModule?.onEscape()) {
    e.preventDefault();
  }
});

window.addEventListener('hashchange', () => devModule?.update(devContext()));
try {
  if (localStorage.getItem('kdy-na-rande:dev:shown')) loadDev().then((m) => setTimeout(() => m.restore(devContext()), 600));
} catch {}

// the installed app (home screen) opens from the cached shell when there is no connection; see sw.js
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
