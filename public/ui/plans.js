// Plans: matched ideas put on the calendar, proposals and answers.
import {
  DAY_END, FREE, dateKey, dayPlan, findBestDays, formatTime, pad, parseDateKey, parseTime, weekday,
} from '../planner.js';
import { ACCEPTED, DECLINED, PROPOSED, answersOf, matchesOf, needed, plansOf, plansOn, waitingOn } from '../ideas.js';
import {
  DAY_SHORT, PLAN_DAYS, api, append, capitalize, dayTitle, everyone, fmtDate, h, heart, namesLabel, relativeDay,
  submitting, theOthers, timeRange, toast, view,
} from './core.js';
import { applyCouple, people, render } from './pages.js';
import { nextRowId } from './schedule.js';
import { refreshCalendar, selectDay } from './calendar.js';
import { refreshIdeas } from './ideas.js';

export const todayKey = () => dateKey(new Date());
const nameOf = (id) => view.couple.members.find((m) => m.id === id)?.name ?? 'Někdo';
const planWhen = (plan) => `${dayTitle(parseDateKey(plan.date))}${plan.time == null ? '' : ` v ${formatTime(plan.time)}`}`;
/** The same inside a sentence: "…, středa 2. 12. v 17:00". */
export const planWhenInline = (plan) => planWhen(plan).toLocaleLowerCase('cs');

/** Upcoming plans worth listing: not past, and a declined one only for whoever proposed it (not one another date replaced). */
function upcomingPlans() {
  const today = todayKey();
  return plansOf(view.couple).filter((p) => p.date >= today && (p.status !== DECLINED || (p.by === view.meId && !p.clash)));
}

/** Days from today that already have a date, proposed or agreed: one date a day. */
export function takenDays() {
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

export function promptCards() {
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

export function focusIn(selector) {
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
export function planForm({ idea = null, date = null, replaces, heading, onCancel }) {
  const error = h('p', { class: 'error', role: 'alert' });
  const uid = nextRowId();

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

export function plansList() {
  const list = upcomingPlans();
  if (!list.length) return [];
  return [
    h('h2', null, 'Naplánovaná rande'),
    h('ul', { class: 'plans-list' }, list.map(planItem)),
  ];
}

/** Under the calendar: every agreed date from today on, into the phone's calendar in one go. */
export function calendarExport() {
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
    location.href = `/${url}`;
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

export function dayPlansSummary(key) {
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

export function dayPlanner(date) {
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
export function refreshPlans(force = false) {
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

export function refreshAll(force = false) {
  refreshPlans(force);
  refreshCalendar();
  refreshIdeas(force);
}

export function announcePlanChanges() {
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
