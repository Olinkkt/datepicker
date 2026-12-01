// Date ideas: the swipe deck, adding ideas, and the match screen.
import { BUSY, DAY_END, MAYBE, dateKey, formatTime, pad, parseDateKey, suggestSlots, weekday } from '../planner.js';
import {
  ACCEPTED, MAX_IDEA, NO, YES, activePlanFor, allIdeas, deckFor, matchesOf, voteOf, wantedBy,
} from '../ideas.js';
import { COUPLE, kindOf } from '../spaces.js';
import {
  DAY_LONG, DAY_SHORT, Everyone, PLAN_DAYS, api, append, capitalize, dayTitle, everyone, fmtDate, h, heart, joinNames,
  others, relativeDay, submitting, theOthers, timeRange, toast, view,
} from './core.js';
import { applyCouple, people } from './pages.js';
import { showTab } from './shell.js';
import { animateDialog, openWeekly, scheduleSave } from './schedule.js';
import { refreshCalendar, selectDay } from './calendar.js';
import { focusIn, planForm, planWhenInline, refreshAll, takenDays, todayKey } from './plans.js';

const DECK_SHOWN = 3; // cards drawn in the stack
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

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

export function setLocalVote(ideaId, vote) {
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

export function ideasCard() {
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
export function ideaCards() {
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
export function refreshIdeas(force = false) {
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
