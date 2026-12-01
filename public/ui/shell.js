// The page around the tabs: the top bar, the account menu, the tab bar and the invite card.
import { dateKey, parseDateKey, startOfDay } from '../planner.js';
import { COUPLE, DOUBLE, GROUP, MAX_MEMBERS, kindOf } from '../spaces.js';
import { account, h, heart, mount, spaceTitle, storage, view } from './core.js';
import { logoutButton, me, render } from './pages.js';
import { doubleCard } from './who.js';
import { calendarCards } from './calendar.js';
import { ideaCards, ideasCard, reducedMotion } from './ideas.js';
import { announcePlanChanges, promptCards } from './plans.js';

const SPACE_KIND = { [GROUP]: 'Skupina', [DOUBLE]: 'Dvojité rande' };

export function topbar() {
  const mine = view.meId ? me() : null;
  return h(
    'header',
    { class: 'topbar' },
    h('span', { class: 'brand' }, heart(), 'Kebábkův date picker'),
    kindOf(view.couple) === COUPLE ? null : spaceHeading(),
    mine ? whoMenu(mine) : null,
  );
}

/** Who you are: a small initial in the corner; tapping it shows your name, your spaces, dark mode and logging out. */
function whoMenu(mine) {
  const menu = h(
    'div',
    { id: 'who-menu', class: 'who-menu', popover: 'auto', 'aria-label': mine.name },
    h('div', { class: 'who-menu__head' }, h('span', { class: 'who-avatar is-big', 'aria-hidden': 'true' }, initial(mine.name)), h('strong', null, mine.name)),
    account.spaces.length > 1 ? h('p', { class: 'who-menu__label' }, 'Přepnout') : null,
    account.spaces.length > 1
      ? account.spaces.map((s) => h('a', {
          class: 'who-menu__item who-menu__space',
          href: `/p/${s.code}`,
          'aria-current': s.code === view.code ? 'page' : null,
          onclick: () => menu.hidePopover(),
        }, h('span', null, s.name || 'Nový pár'), s.kind === COUPLE ? null : h('span', { class: 'small muted' }, SPACE_KIND[s.kind])))
      : null,
    h('a', { class: 'who-menu__item', href: '/novy', onclick: () => menu.hidePopover() },
      h('span', null, '+ Přidat pár nebo skupinu'), h('span', { class: 'small muted' }, 'nový, nebo připojit kódem')),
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
    logoutButton('who-menu__item'),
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

/** Pick someone else of this space to be (only from the dev menu: in real use you are always yourself). */
export function switchMe() {
  if (!view) return;
  view.switching = true;
  view.meId = null;
  render();
}

const initial = (name) => [...name.trim()][0]?.toLocaleUpperCase('cs') ?? '?';

function spaceHeading() {
  const c = view.couple;
  const mine = c.members.find((m) => m.id === view.meId);
  // your own couple: the one of your account where you are this same person
  const home = mine ? account.spaces.find((s) => s.kind === COUPLE && s.memberId === mine.id)?.code : null;
  return h(
    'p',
    { class: 'space-title' },
    h('span', { class: 'chip' }, kindOf(c) === DOUBLE ? 'Dvojité rande' : 'Skupina'),
    h('strong', null, spaceTitle(c) || 'Nová skupina'),
    kindOf(c) === DOUBLE && home ? h('a', { class: 'link small', href: `/p/${home}` }, 'Zpět na váš pár') : null,
  );
}

export function renderCouple() {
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
export function showTab(id, { scroll = true } = {}) {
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
export function inviteOpen() {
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
  const link = `${location.origin}/p/${code}`;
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
