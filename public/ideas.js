// Date ideas both people swipe on. Shared by the browser app, the server (validation) and the Node tests.
// No DOM access in this file.

export const YES = 'yes';
export const NO = 'no';
export const MAX_IDEA = 120;
export const MAX_IDEAS = 200;

/** A few ideas so the deck is not empty on the first visit. Their ids never change: votes point at them. */
export const STARTER_IDEAS = [
  ['s01', 'Piknik v parku'],
  ['s02', 'Večerní procházka a zmrzlina'],
  ['s03', 'Kino'],
  ['s04', 'Uvařit spolu něco, co jsme ještě nevařili'],
  ['s05', 'Bowling'],
  ['s06', 'Deskovky v kavárně'],
  ['s07', 'Výlet na rozhlednu'],
  ['s08', 'Bruslení'],
  ['s09', 'Úniková hra'],
  ['s10', 'Koncert nebo divadlo'],
  ['s11', 'Snídaně venku'],
  ['s12', 'Západ slunce s výhledem'],
  ['s13', 'Muzeum nebo galerie'],
  ['s14', 'Minigolf'],
  ['s15', 'Lezecká stěna'],
  ['s16', 'Filmový večer doma'],
].map(([id, text]) => ({ id, text, by: null }));

const STARTER_IDS = new Set(STARTER_IDEAS.map((i) => i.id));
export const isStarterId = (id) => STARTER_IDS.has(id);

/** Every idea of a couple: their own first (newest first), then the starter ones. */
export function allIdeas(couple) {
  const own = [...(couple.ideas ?? [])].reverse();
  return [...own, ...STARTER_IDEAS];
}

export const voteOf = (couple, memberId, ideaId) => couple.votes?.[memberId]?.[ideaId] ?? null;

/** Ideas this person has not swiped yet; the partner's ideas come first. */
export function deckFor(couple, memberId) {
  const open = allIdeas(couple).filter((i) => voteOf(couple, memberId, i.id) === null);
  const fromPartner = (i) => (i.by && i.by !== memberId ? 0 : 1);
  return open.sort((a, b) => fromPartner(a) - fromPartner(b));
}

/** Ideas everyone in the couple wants (only with two people). */
// ---------------------------------------------------------------- majority: more than half decides
// A couple (2) needs both, a group of 5 needs 3, a double date (4) needs 3.

export const needed = (count) => Math.floor(count / 2) + 1;

/** Ideas more than half of the members want (with at least two members). */
export function matchesOf(couple) {
  const n = couple.members.length;
  if (n < 2) return [];
  return allIdeas(couple).filter((i) => couple.members.filter((m) => voteOf(couple, m.id, i.id) === YES).length >= needed(n));
}

/** Who wants an idea, by name. */
export const wantedBy = (couple, ideaId) => couple.members.filter((m) => voteOf(couple, m.id, ideaId) === YES);

/** Tidy a typed idea; returns '' when nothing usable is left. */
export function cleanIdea(text) {
  return String(text ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

const sameText = (a, b) => a.toLocaleLowerCase('cs') === b.toLocaleLowerCase('cs');
export const hasIdea = (couple, text) => allIdeas(couple).some((i) => sameText(i.text, text));

// ---------------------------------------------------------------- plans: a matched idea put on a date

export const PROPOSED = 'proposed';
export const ACCEPTED = 'accepted';
export const DECLINED = 'declined';
export const MAX_PLANS = 100;

/** Each member's answer to a plan; the one who proposed it counts as a yes. */
export function answersOf(plan) {
  return { ...(plan.answers ?? {}), [plan.by]: ACCEPTED };
}

/**
 * A plan is agreed once more than half of the members said yes, and off once that can no longer happen.
 * Only members still in the couple count.
 */
export function planStatusFor(plan, members) {
  const answers = answersOf(plan);
  const n = members.length;
  const yes = members.filter((m) => answers[m.id] === ACCEPTED).length;
  const no = members.filter((m) => answers[m.id] === DECLINED).length;
  if (yes >= needed(n)) return ACCEPTED;
  if (n - no < needed(n)) return DECLINED;
  return PROPOSED;
}

/** Members who have not answered a plan yet. */
export const waitingOn = (plan, members) => members.filter((m) => !answersOf(plan)[m.id]);

/** A couple's plans in date order (then time; no time comes first). */
export function plansOf(couple) {
  return [...(couple.plans ?? [])].sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? -1) - (b.time ?? -1));
}

/** Plans on one date, without the declined ones. */
export const plansOn = (couple, key) => plansOf(couple).filter((p) => p.date === key && p.status !== DECLINED);

/** The plan an idea is waiting on or set for from `todayKey` on, if any (a declined one does not count). */
export const activePlanFor = (couple, ideaId, todayKey) =>
  plansOf(couple).find((p) => p.ideaId === ideaId && p.status !== DECLINED && p.date >= todayKey) ?? null;
