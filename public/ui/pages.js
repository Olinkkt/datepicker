// Moving between pages, the landing page (start or join a space), and opening, polling and drawing a space.
import { dateKey, normalizeSchedule, startOfWeek } from '../planner.js';
import { COUPLE, DOUBLE, GROUP } from '../spaces.js';
import {
  POLL_MS, account, api, append, enterOnce, h, heart, loadAccount, mount, namesLabel, setView, storage, submitting, toast,
  view,
} from './core.js';
import { renderWho } from './who.js';
import { renderCouple } from './shell.js';
import { flushOnLeave } from './schedule.js';
import { refreshCalendar } from './calendar.js';
import { refreshIdeas, setLocalVote } from './ideas.js';
import { refreshPlans } from './plans.js';

/** Moves to another page of the app without reloading it. */
export function go(path, { replace = false } = {}) {
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  route();
}

// links inside the app (href="/…") change the page without a reload; new tabs and modified clicks work as usual
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href^="/"]');
  if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (a.target || a.hasAttribute('download') || a.pathname.startsWith('/api/')) return;
  e.preventDefault();
  if (a.pathname !== location.pathname) go(a.pathname);
});

async function route() {
  leaveCouple();
  // links from before (#/p/CODE, #/novy) become the plain addresses; an old personal link (…/klic/ID/KEY) also
  // makes the person it names join this account, and the key leaves the address
  const old = location.hash.match(/^#\/p\/([A-Za-z0-9]+)(?:\/klic\/([\w-]+)\/([\w-]+))?/);
  if (old) {
    const code = old[1].toUpperCase();
    history.replaceState(null, '', `/p/${code}`);
    if (old[2]) {
      await api('/me/claim', { method: 'POST', body: { claims: [{ code, memberId: old[2], key: old[3] }] } }).catch(() => {});
      await loadAccount().catch(() => {});
    }
  } else if (location.hash === '#/novy') {
    history.replaceState(null, '', '/novy');
  }
  const match = location.pathname.match(/^\/p\/([A-Za-z0-9]+)\/?$/);
  if (match) return openCouple(match[1].toUpperCase());
  if (location.pathname === '/novy' || !account.spaces.length) return renderLanding();
  // there is no home page: the app opens the space you had open last on this device, or your first one
  const last = storage.get('open');
  const space = account.spaces.find((s) => s.code === last) ?? account.spaces.find((s) => s.kind !== DOUBLE) ?? account.spaces[0];
  history.replaceState(null, '', `/p/${space.code}`);
  openCouple(space.code);
}

/**
 * Before accounts, each browser kept who it was in each space (me:CODE) and that person's key (key:ID). Those
 * people move into the account once, and the browser forgets them.
 */
async function bringOldKeys() {
  const claims = [];
  const old = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) ?? '';
      if (/^kdy-na-rande:(me|key|home|last)[:-]?/.test(key) && key !== 'kdy-na-rande:open') old.push(key);
      const match = key.match(/^kdy-na-rande:me:([A-Z0-9]+)$/);
      const memberId = match && localStorage.getItem(key);
      const memberKey = memberId && localStorage.getItem(`kdy-na-rande:key:${memberId}`);
      if (memberKey) claims.push({ code: match[1], memberId, key: memberKey });
    }
  } catch {
    return; // private mode: nothing was kept
  }
  if (!old.length) return;
  if (claims.length) {
    const { claimed } = await api('/me/claim', { method: 'POST', body: { claims } });
    if (claimed) await loadAccount();
  }
  for (const key of old) storage.set(key.replace(/^kdy-na-rande:/, ''), null);
}

export async function start() {
  try {
    await loadAccount();
    await bringOldKeys();
  } catch {
    /* offline: the pages say so when they load */
  }
  window.addEventListener('popstate', route);
  route();
}

// ---------------------------------------------------------------- landing

/** Starting or joining a couple or group: the first screen of a new account, and "Přidat pár nebo skupinu". */
function renderLanding() {
  document.title = 'Kebábkův date picker';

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
          const body = group ? { kind: GROUP, title: createForm.title.value } : {};
          const { couple } = await api('/couples', { method: 'POST', body });
          await loadAccount();
          go(`/p/${couple.code}`);
        });
      },
    },
    h('h2', null, 'Začněte spolu'),
    kindChoice,
    createLead,
    titleField,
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
        const code = (raw.match(/\/p\/([A-Za-z0-9]+)/)?.[1] ?? raw).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
        if (!code) {
          joinError.textContent = 'Napiš kód nebo vlož odkaz.';
          return;
        }
        go(`/p/${code}`);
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
      account.spaces.length ? h('a', { class: 'link small', href: '/' }, '← Zpět') : null,
    ),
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
  append(logoutLink, [
    account.user ? h('span', { class: 'muted small' }, `Přihlášen(a) jako ${account.user.name} (${account.user.username}) · `) : null,
    logoutButton(),
  ]);
}

/** "Odhlásit se": ends this session on the server, then the login page shows. */
export function logoutButton(className = 'link muted-link') {
  return h('button', {
    type: 'button',
    class: className,
    onclick: async () => {
      await fetch('/api/logout', { method: 'POST' }).catch(() => {});
      location.reload();
    },
  }, 'Odhlásit se');
}

// ---------------------------------------------------------------- couple page

function openCouple(code) {
  const today = new Date();
  setView({
    code,
    couple: null,
    meId: null, // who the account is here; the server says (couple.me)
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
  });
  mount(h('p', { class: 'loading' }, 'Načítám…'));
  loadCouple(view);
}

function leaveCouple() {
  if (!view) return;
  flushOnLeave();
  clearInterval(view.pollTimer);
  clearTimeout(view.saveTimer);
  setView(null);
  toast(null);
}

async function loadCouple(v) {
  try {
    const { couple } = await api(`/couples/${v.code}`);
    if (view !== v) return;
    applyCouple(couple);
    render();
    enterOnce();
    v.pollTimer = setInterval(() => poll(v), POLL_MS);
  } catch (err) {
    if (view !== v) return;
    renderProblem(err.status === 404 ? 'Tenhle pár jsme nenašli' : 'Nepodařilo se načíst data', err.message);
  }
}

export function applyCouple(couple) {
  view.couple = couple;
  for (const [ideaId, vote] of Object.entries(view.pendingVotes ?? {})) setLocalVote(ideaId, vote);
  const before = view.meId;
  view.meId = couple.preview ? null : couple.me ?? null;
  if (view.meId) storage.set('open', couple.code);
  if (view.meId !== before) view.schedule = null;
  // Only this page edits my schedule, so keep local edits that are not saved yet.
  if (view.meId && (!view.schedule || (!view.dirty && !view.saving))) {
    view.schedule = normalizeSchedule(couple.schedules[view.meId]);
  }
}

async function poll(v) {
  if (document.hidden || view !== v) return;
  try {
    const { couple } = await api(`/couples/${v.code}`);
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
      h('a', { class: 'btn primary', href: '/' }, 'Zpět na začátek'),
    ),
  );
}

export function render() {
  if (!view?.couple) return;
  document.title = `${namesLabel(view.couple.members)} · Kebábkův date picker`;
  if (!view.meId) renderWho();
  else renderCouple();
}

export function me() {
  return view.couple.members.find((m) => m.id === view.meId);
}

export function people() {
  return view.couple.members.map((m) => ({
    name: m.name,
    isMe: m.id === view.meId,
    schedule: m.id === view.meId ? view.schedule : view.couple.schedules[m.id],
  }));
}

/**
 * Become this person here: someone nobody's account has yet (added before accounts, or by the dev menu). From the
 * dev menu's "Přepnout osobu", the account moves over from whoever it was.
 */
export async function chooseMe(memberId) {
  const v = view;
  let couple;
  try {
    if (v.switching) ({ couple } = await devApi(`/couples/${v.code}/switch`, { memberId }));
    else ({ couple } = await api(`/couples/${v.code}/members/${memberId}/claim`, { method: 'POST', body: {} }));
    await loadAccount();
  } catch (err) {
    toast(err.message, 'error', 7000);
    return;
  }
  if (view !== v) return;
  v.switching = false;
  view.dirty = false;
  view.weeklyOpen = null;
  view.weeklyRows = null;
  view.dayRows = null;
  applyCouple(couple);
  render();
  enterOnce();
}

async function devApi(path, body) {
  const res = await fetch(`/api/dev${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Něco se pokazilo.');
  return data;
}
