// The calendar of the coming weeks and the day picked on it.
import {
  BUSY, CUSTOM, DAY_END, DAY_START, FREE, MAYBE, addDays, dateKey, dayEntry, dayPlan, findBestDays, ownRangesOn,
  parseDateKey, rangesOn, startOfWeek,
} from '../planner.js';
import { ACCEPTED, plansOn } from '../ideas.js';
import {
  DAY_MODES, DAY_SHORT, Everyone, MONTHS, MONTHS_SHORT, MY_KIND, PLAN_DAYS, THEIR_KIND, WEEKS, append, capitalize,
  dayTitle, durationLabel, everyone, h, heart, isWholeDay, rangeText, relativeDay, takeFlag, timeRange, view,
} from './core.js';
import { people, render } from './pages.js';
import { focusRow, newRow, rangeRow, rangesFromRows, rowFromRange, scheduleSave, weeklyCard } from './schedule.js';
import { calendarExport, dayPlanner, dayPlansSummary, plansList } from './plans.js';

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
export function calendarCards() {
  return [
    calendarCard(),
    dayPanel(),
    h('section', { id: 'plans', class: 'card plans' }, plansList()),
    h('section', { id: 'best-days', class: 'card best-days' }, bestDays()),
    weeklyCard(),
  ];
}

/** Redraw what the schedules decide (the month, the best days, the chosen day's summary), never a field. */
export function refreshCalendar() {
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

export function selectDay(key) {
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
