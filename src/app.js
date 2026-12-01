import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createAuth } from './auth.js';
import { calendarFile } from './ics.js';
import {
  ACCEPTED, DECLINED, MAX_IDEA, MAX_IDEAS, MAX_PLANS, NO, PROPOSED, YES, allIdeas, cleanIdea, hasIdea, isStarterId, matchesOf, planStatusFor,
} from '../public/ideas.js';
import { emptySchedule } from '../public/planner.js';
import { COUPLE, DOUBLE, GROUP, MAX_MEMBERS, kindOf } from '../public/spaces.js';

export { createStore } from './store.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
const CODE_LENGTH = 8;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_NAME = 40;
const MAX_NOTE = 140;
const KEEP_PAST_DAYS = 30;
const CREATE_WINDOW_MS = 60 * 60_000;
const MAX_CREATES = 30; // new couples, groups and double dates per address per hour
const MAX_DOUBLES = 1; // one double date at a time; leave it to start another
const HSTS = 'max-age=15552000'; // 180 days
const LINK_MS = 5 * 60_000; // how long a calendar file link works
const APP_PAGES = /^\/(p\/[A-Za-z0-9]+|novy)\/?$/;

const MAX_WEEKLY = 100;
const MAX_DAYS = 400;
const MAX_DAY_RANGES = 24;
const DAY_MINUTES = 24 * 60;
const DATE_KEY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const RANGE_KINDS = new Set(['busy', 'maybe']);
const DAY_RANGE_KINDS = new Set(['free', 'busy', 'maybe']); // a date's own times can also say "I can then"
const DAY_MODES = new Set(['free', 'busy', 'maybe', 'custom']);

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
};

// Everything comes from this server except the fonts (Instrument Sans, DM Mono from Google Fonts).
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': [
    "default-src 'self'",
    "style-src 'self' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data:",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * `inviteCode`: what signing up asks for; null leaves signing up open (tests).
 * `trustProxy`: the app runs behind a reverse proxy or tunnel that sets X-Forwarded-For and X-Forwarded-Proto;
 * only then are those headers believed (anyone can send them).
 */
export function createApp(store, { inviteCode = null, trustProxy = false, devTools = false } = {}) {
  const gate = createAuth(store, { inviteCode, trustProxy }, {
    HttpError, sendJson, readForm, isHttps, clientIp, createLimiter, parseCookies,
    spacesOf: (req) => spacesOf(req, store),
    claim: (req, c) => claimWithKey(req, store, c),
  });
  const creates = createLimiter(MAX_CREATES, CREATE_WINDOW_MS);
  return async function handle(req, res) {
    try {
      if (isHttps(req, trustProxy)) res.setHeader('Strict-Transport-Security', HSTS);
      const url = new URL(req.url, 'http://localhost');
      if (await gate(req, res, url)) return; // answered: the login page, an account endpoint, or a refusal
      if (url.pathname === '/api/dev' || url.pathname.startsWith('/api/dev/')) {
        if (!devTools) throw new HttpError(404, 'Nenalezeno.');
        await handleDev(req, res, url, store);
      } else if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url, store, () => creates(clientIp(req, trustProxy)));
      } else if (req.method === 'GET' || req.method === 'HEAD') {
        // the app's own addresses (a space, adding one) are all the same page; app.js reads the address
        await serveStatic(req, res, APP_PAGES.test(url.pathname) ? '/index.html' : url.pathname);
      } else {
        throw new HttpError(405, 'Tahle metoda tu není povolená.');
      }
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(err);
      sendJson(res, status, { error: status === 500 ? 'Něco se pokazilo. Zkus to prosím znovu.' : err.message });
    }
  };
}

/**
 * Counts tries per address within a window: calling it counts one and says whether that one is still allowed.
 * `reset(key)` forgets an address. Old entries are dropped as it goes, so the map stays small.
 */
function createLimiter(max, windowMs) {
  const seen = new Map(); // key -> { count, since }
  const allow = (key) => {
    const now = Date.now();
    if (seen.size > 10_000) for (const [k, r] of seen) if (now - r.since > windowMs) seen.delete(k);
    let record = seen.get(key);
    if (!record || now - record.since > windowMs) seen.set(key, (record = { count: 0, since: now }));
    if (record.count >= max) return false;
    record.count += 1;
    return true;
  };
  allow.reset = (key) => seen.delete(key);
  return allow;
}

/** The visitor's address: the socket's, or behind a trusted proxy the one it adds last to X-Forwarded-For. */
function clientIp(req, trustProxy) {
  if (trustProxy) {
    const hops = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (hops.length) return hops.at(-1);
  }
  return req.socket.remoteAddress ?? '';
}

function isHttps(req, trustProxy) {
  return Boolean(req.socket.encrypted) || (trustProxy && req.headers['x-forwarded-proto'] === 'https');
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/** A small form or JSON body. */
async function readForm(req) {
  const raw = await readBody(req);
  if ((req.headers['content-type'] ?? '').includes('application/json')) {
    try {
      const body = JSON.parse(raw || '{}');
      return isPlainObject(body) ? body : {};
    } catch {
      throw new HttpError(400, 'Neplatná data.');
    }
  }
  return Object.fromEntries(new URLSearchParams(raw));
}

/**
 * A list of endpoints, each a method and a path pattern like 'members/:id/schedule'. `match` finds the one a request
 * asks for, with the `:name` parts filled in from the path (raw, as they came).
 */
function createRouter() {
  const routes = [];
  return {
    add(method, pattern, handler) {
      routes.push({ method, segments: pattern ? pattern.split('/') : [], handler });
    },
    match(method, parts) {
      for (const r of routes) {
        if (r.method !== method || r.segments.length !== parts.length) continue;
        const params = {};
        const fits = r.segments.every((seg, i) => {
          if (seg.startsWith(':')) params[seg.slice(1)] = parts[i];
          return seg.startsWith(':') || seg === parts[i];
        });
        if (fits) return { handler: r.handler, params };
      }
      return null;
    },
  };
}

async function handleApi(req, res, url, store, mayCreate = () => true) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', 'couples', code, 'members', id, 'schedule']
  const { couples } = store.data;
  if (parts[1] !== 'couples') throw new HttpError(404, 'Nenalezeno.');
  const out = (c) => publicSpace(c, couples, store, req);

  if (parts.length === 2) {
    if (req.method !== 'POST') throw new HttpError(405, 'Tahle metoda tu není povolená.');
    if (!mayCreate()) throw new HttpError(429, 'Vytvořil(a) jsi toho teď moc. Zkus to znovu za hodinu.');
    return createSpace({ req, res, store, couples, out });
  }

  const code = String(parts[2]).toUpperCase();
  const couple = Object.hasOwn(couples, code) ? couples[code] : null;
  if (!couple) throw new HttpError(404, 'Tenhle pár neexistuje. Zkontroluj kód nebo odkaz.');
  if (couple.kind === DOUBLE) syncDouble(couple, couples);

  const found = spaceApi.match(req.method, parts.slice(3));
  if (!found) throw new HttpError(404, 'Nenalezeno.');
  return found.handler({ req, res, url, store, couples, couple, out, params: found.params });
}

// POST /api/couples  { name, kind?: 'couple' | 'group', title? }  or  { kind: 'double', from: coupleCode }
async function createSpace({ req, res, store, couples, out }) {
  const body = await readJson(req);
  const kind = body.kind ?? COUPLE;
  const base = { code: newCode(couples), createdAt: new Date().toISOString(), members: [], schedules: {}, ideas: [], votes: {}, plans: [] };
  if (kind === DOUBLE) {
    const from = coupleByCode(couples, body.from);
    if (!from || kindOf(from) !== COUPLE) throw new HttpError(404, 'Váš pár jsme nenašli.');
    actingMember(req, from, body.memberId); // only someone of that couple starts one for it
    roomForDouble(from);
    const double = { ...base, kind: DOUBLE, links: [from.code] };
    delete double.schedules; // the schedules stay in the couples
    linkCouple(double, from, couples);
    syncDouble(double, couples);
    couples[double.code] = double;
    store.save();
    return sendJson(res, 201, { couple: out(double) });
  }
  if (kind !== COUPLE && kind !== GROUP) throw new HttpError(400, 'Neznámý druh.');
  const couple = kind === GROUP ? { ...base, kind: GROUP, title: cleanTitle(body.title) } : base;
  const { member } = addMember(couple, body.name ?? req.user.name);
  couples[couple.code] = couple;
  store.save();
  link(req, store, couple.code, member.id);
  return sendJson(res, 201, { couple: out(couple), memberId: member.id });
}

/** Everything under /api/couples/:code. Each handler gets the request, the space and the `:name` parts of the path. */
const spaceApi = createRouter();

// GET /api/couples/:code: everything for its own people (their key); for anyone else only what joining needs
spaceApi.add('GET', '', ({ req, res, store, couple, out }) => {
  if (!readerOf(req, couple)) return sendJson(res, 200, { couple: preview(couple, store) });
  ensureIdeas(couple);
  return sendJson(res, 200, { couple: out(couple) });
});

// POST /api/couples/:code/calendar-link  { memberId, planId? }: a calendar file link that works for a few minutes.
// A plain link can't carry the key, and the phone has to open the file itself to offer adding it.
spaceApi.add('POST', 'calendar-link', async ({ req, res, couple }) => {
  const body = await readJson(req);
  actingMember(req, couple, body.memberId);
  const file = body.planId === undefined
    ? `/api/couples/${couple.code}/calendar.ics`
    : `/api/couples/${couple.code}/plans/${encodeURIComponent(String(body.planId))}/calendar.ics`;
  const until = Date.now() + LINK_MS;
  return sendJson(res, 200, { url: `${file.slice(1)}?until=${until}&sig=${signLink(file, until)}` });
});

// POST /api/couples/:code/members  { name }
spaceApi.add('POST', 'members', async ({ req, res, store, couple, out }) => {
  // the body first: from here on nothing waits, so no other join can slip in between the checks and the adding
  const body = await readJson(req);
  if (couple.kind === DOUBLE) throw new HttpError(409, 'Do dvojitého rande se přidává celý pár, ne jednotlivci.');
  const max = MAX_MEMBERS[kindOf(couple)];
  if (couple.members.length >= max) {
    throw new HttpError(409, kindOf(couple) === GROUP ? `Skupina už je plná (${max} lidí).` : 'Tenhle pár už má oba členy.');
  }
  // asked again, not req.memberships: that was read when the request came, maybe before another join of this account
  if (store.memberships.of(req.user.id).some((m) => m.code === couple.code)) throw new HttpError(409, 'Už tu jsi.');
  const { member } = addMember(couple, body.name ?? req.user.name);
  settlePlans(couple);
  store.save();
  link(req, store, couple.code, member.id);
  return sendJson(res, 201, { couple: out(couple), memberId: member.id });
});

// POST /api/couples/:code/members/:id/claim  { key? }: become someone nobody's account has yet. People from before
// accounts prove it with the key their browser kept; people added without one (dev tools) need none
spaceApi.add('POST', 'members/:id/claim', async ({ req, res, store, couple, out, params }) => {
  const body = await readJson(req);
  if (!claimWithKey(req, store, { code: couple.code, memberId: params.id, key: body.key })) {
    throw new HttpError(409, 'Tohle jméno už patří jinému účtu, nebo jsi v tomhle páru už jako někdo jiný.');
  }
  return sendJson(res, 200, { couple: out(couple) });
});

// POST /api/couples/:code/couples  { code }: the second couple joins a double date
spaceApi.add('POST', 'couples', async ({ req, res, store, couples, couple, out }) => {
  if (couple.kind !== DOUBLE) throw new HttpError(404, 'Nenalezeno.');
  const body = await readJson(req);
  const other = coupleByCode(couples, body.code);
  if (!other || kindOf(other) !== COUPLE) throw new HttpError(404, 'Takový pár neexistuje. Zkontroluj kód.');
  actingMember(req, other, body.memberId); // a couple is joined by one of its own people
  if (couple.links.includes(other.code)) throw new HttpError(409, 'Tenhle pár už tu je.');
  if (couple.links.length >= 2) throw new HttpError(409, 'Dvojité rande už má oba páry.');
  roomForDouble(other);
  couple.links.push(other.code);
  linkCouple(couple, other, couples);
  syncDouble(couple, couples);
  settlePlans(couple);
  store.save();
  return sendJson(res, 200, { couple: out(couple) });
});

// DELETE /api/couples/:code/couples  { memberId }: one's couple leaves the double date; the last one out ends it
spaceApi.add('DELETE', 'couples', async ({ req, res, store, couples, couple }) => {
  if (couple.kind !== DOUBLE) throw new HttpError(404, 'Nenalezeno.');
  const body = await readJson(req);
  const member = actingMember(req, couple, body.memberId);
  const home = couples[member.from];
  couple.links = couple.links.filter((c) => c !== member.from);
  if (home) home.doubles = (home.doubles ?? []).filter((c) => c !== couple.code);
  if (couple.links.length) syncDouble(couple, couples);
  else delete couples[couple.code];
  store.save();
  return sendJson(res, 200, { left: true });
});

// PUT /api/couples/:code/members/:id/schedule  { slots, weekly, notes }
spaceApi.add('PUT', 'members/:id/schedule', async ({ req, res, store, couples, couple, params }) => {
  const member = actingMember(req, couple, params.id);
  // in a double date, a week is still one's own: it is saved in one's couple
  const home = couple.kind === DOUBLE ? couples[member.from] : couple;
  home.schedules[member.id] = validateSchedule(await readJson(req));
  store.save();
  return sendJson(res, 200, { schedule: home.schedules[member.id] });
});

// POST /api/couples/:code/ideas  { memberId, text }: the author wants it, so it counts as their "yes"
spaceApi.add('POST', 'ideas', async ({ req, res, store, couple, out }) => {
  const body = await readJson(req);
  const member = actingMember(req, couple, body.memberId);
  const text = cleanIdea(body.text);
  if (!text) throw new HttpError(400, 'Napiš nějaký nápad na rande.');
  if (text.length > MAX_IDEA) throw new HttpError(400, `Nápad může mít nejvýš ${MAX_IDEA} znaků.`);
  ensureIdeas(couple);
  if (hasIdea(couple, text)) throw new HttpError(409, 'Tenhle nápad už tu je.');
  if (couple.ideas.length >= MAX_IDEAS) throw new HttpError(413, 'Nápadů je už moc. Nějaké smaž.');
  const idea = { id: randomUUID(), text, by: member.id, at: new Date().toISOString() };
  couple.ideas.push(idea);
  setVote(couple, member.id, idea.id, YES);
  store.save();
  return sendJson(res, 201, { idea, couple: out(couple) });
});

// DELETE /api/couples/:code/ideas/:id  { memberId }: only whoever added it
spaceApi.add('DELETE', 'ideas/:id', async ({ req, res, store, couple, out, params }) => {
  const member = actingMember(req, couple, (await readJson(req)).memberId);
  ensureIdeas(couple);
  const idea = couple.ideas.find((i) => i.id === params.id);
  if (!idea) throw new HttpError(404, 'Tenhle nápad už tu není.');
  if (idea.by !== member.id) throw new HttpError(403, 'Smazat ho může jen ten, kdo ho přidal.');
  couple.ideas = couple.ideas.filter((i) => i !== idea);
  for (const votes of Object.values(couple.votes)) delete votes[idea.id];
  store.save();
  return sendJson(res, 200, { couple: out(couple) });
});

// POST /api/couples/:code/plans  { memberId, ideaId, date, time?, replaces? }: propose a matched idea for a date;
// `replaces` answers the partner's proposal with another date
spaceApi.add('POST', 'plans', async ({ req, res, store, couple, out }) => {
  const body = await readJson(req);
  const member = actingMember(req, couple, body.memberId);
  ensureIdeas(couple);
  const idea = matchesOf(couple).find((i) => i.id === body.ideaId);
  if (!idea) throw new HttpError(409, 'Tenhle nápad zatím nechce většina.');
  if (typeof body.date !== 'string' || !DATE_KEY.test(body.date)) throw new HttpError(400, 'Vyber den.');
  if (body.date < dayKeyFromNow(-1)) throw new HttpError(400, 'Tenhle den už byl.');
  const time = body.time ?? null;
  if (time !== null && (!Number.isInteger(time) || time < 0 || time >= DAY_MINUTES)) throw new HttpError(400, 'Neplatný čas.');
  let replaced = null;
  if (body.replaces !== undefined) {
    replaced = couple.plans.find((p) => p.id === body.replaces);
    if (!replaced || replaced.status !== PROPOSED || replaced.by === member.id || replaced.answers?.[member.id]) {
      throw new HttpError(409, 'Na tenhle návrh už odpovídat nejde.');
    }
  }
  couple.plans = couple.plans.filter((p) => p.date >= dayKeyFromNow(-KEEP_PAST_DAYS)); // long-past plans go
  if (couple.plans.some((p) => p.ideaId === idea.id && p.date === body.date && p.status !== DECLINED && p !== replaced)) {
    throw new HttpError(409, 'Tohle už v kalendáři je.');
  }
  const agreed = couple.plans.find((p) => p.date === body.date && p.status === ACCEPTED);
  if (agreed) throw new HttpError(409, `Ten den už máte domluvené: ${agreed.text}.`);
  if (couple.plans.length >= MAX_PLANS) throw new HttpError(413, 'Plánů je už moc. Nějaké smaž.');
  if (replaced) answerPlan(couple, replaced, member.id, DECLINED); // another date means "not this one"
  const plan = { id: randomUUID(), ideaId: idea.id, text: idea.text, date: body.date, time, by: member.id, answers: {}, status: PROPOSED, at: new Date().toISOString() };
  plan.status = planStatusFor(plan, couple.members);
  couple.plans.push(plan);
  closeClashes(couple, plan);
  store.save();
  return sendJson(res, 201, { plan, couple: out(couple) });
});

// GET /api/couples/:code/calendar.ics: every agreed date night from today on, for a phone's calendar
spaceApi.add('GET', 'calendar.ics', ({ req, res, url, couple }) => {
  mayReadCalendar(req, url, couple);
  ensureIdeas(couple);
  const agreed = couple.plans
    .filter((p) => p.status === ACCEPTED && p.date >= dayKeyFromNow(-1))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? -1) - (b.time ?? -1));
  return sendCalendar(res, agreed, couple, 'rande.ics');
});

// GET /api/couples/:code/plans/:id/calendar.ics: one agreed date night (only agreed ones go to a calendar)
spaceApi.add('GET', 'plans/:id/calendar.ics', ({ req, res, url, couple, params }) => {
  mayReadCalendar(req, url, couple);
  ensureIdeas(couple);
  const plan = couple.plans.find((p) => p.id === params.id);
  if (!plan) throw new HttpError(404, 'Tenhle plán už tu není.');
  if (plan.status !== ACCEPTED) throw new HttpError(409, 'Do kalendáře jdou jen domluvená rande.');
  return sendCalendar(res, [plan], couple, `rande-${plan.date}.ics`);
});

// PUT /api/couples/:code/plans/:id  { memberId, answer: 'accepted' | 'declined' }: everyone but the proposer, once;
// more than half saying yes settles it
spaceApi.add('PUT', 'plans/:id', async ({ req, res, store, couple, out, params }) => {
  const body = await readJson(req);
  const member = actingMember(req, couple, body.memberId);
  ensureIdeas(couple);
  const plan = couple.plans.find((p) => p.id === params.id);
  if (!plan) throw new HttpError(404, 'Tenhle návrh už tu není.');
  if (plan.by === member.id) throw new HttpError(403, 'Na vlastní návrh odpovídají ostatní.');
  if (plan.status !== PROPOSED || plan.answers?.[member.id]) throw new HttpError(409, 'Na tenhle návrh už je odpověď.');
  if (body.answer !== ACCEPTED && body.answer !== DECLINED) throw new HttpError(400, 'Neplatná odpověď.');
  answerPlan(couple, plan, member.id, body.answer);
  store.save();
  return sendJson(res, 200, { plan, couple: out(couple) });
});

// DELETE /api/couples/:code/plans/:id  { memberId }: either of them can take a plan off the calendar
spaceApi.add('DELETE', 'plans/:id', async ({ req, res, store, couple, out, params }) => {
  actingMember(req, couple, (await readJson(req)).memberId);
  ensureIdeas(couple);
  if (!couple.plans.some((p) => p.id === params.id)) throw new HttpError(404, 'Tenhle plán už tu není.');
  couple.plans = couple.plans.filter((p) => p.id !== params.id);
  store.save();
  return sendJson(res, 200, { couple: out(couple) });
});

// PUT /api/couples/:code/members/:id/votes/:ideaId  { vote: 'yes' | 'no' | null }
spaceApi.add('PUT', 'members/:id/votes/:ideaId', async ({ req, res, store, couple, params }) => {
  const member = actingMember(req, couple, params.id);
  ensureIdeas(couple);
  const { ideaId } = params;
  if (!isStarterId(ideaId) && !couple.ideas.some((i) => i.id === ideaId)) throw new HttpError(404, 'Tenhle nápad už tu není.');
  const { vote } = await readJson(req);
  if (vote !== YES && vote !== NO && vote !== null) throw new HttpError(400, 'Neplatná volba.');
  setVote(couple, member.id, ideaId, vote);
  store.save();
  return sendJson(res, 200, { votes: couple.votes[member.id] });
});

// ---------------------------------------------------------------- dev tools (only with `npm run dev`)

const RESETS = ['mine', 'votes', 'ideas', 'plans', 'schedules', 'all'];

async function handleDev(req, res, url, store) {
  const parts = url.pathname.split('/').filter(Boolean).slice(2); // after /api/dev
  const found = devApi.match(req.method, parts);
  if (!found) throw new HttpError(404, 'Nenalezeno.');
  const { couples } = store.data;
  // every /couples/:code endpoint needs that space
  const space = () => {
    const couple = couples[String(found.params.code).toUpperCase()];
    if (!couple) throw new HttpError(404, 'Tenhle prostor neexistuje.');
    return couple;
  };
  return found.handler({ req, res, store, couples, space });
}

const devApi = createRouter();

// GET /api/dev  { enabled, couples }
devApi.add('GET', '', ({ res, couples }) => sendJson(res, 200, { enabled: true, couples: Object.keys(couples).length }));

// POST /api/dev/wipe: deletes every space
devApi.add('POST', 'wipe', ({ res, store, couples }) => {
  for (const code of Object.keys(couples)) delete couples[code];
  store.save();
  return sendJson(res, 200, { ok: true });
});

// POST /api/dev/couples/:code/test-member: adds a member called "Test" (or "Test 2", …)
devApi.add('POST', 'couples/:code/test-member', ({ res, store, space }) => {
  const couple = space();
  if (couple.kind === DOUBLE) throw new HttpError(409, 'Do dvojitého rande se přidává celý pár.');
  if (couple.members.length >= MAX_MEMBERS[kindOf(couple)]) throw new HttpError(409, 'Prostor už je plný.');
  const taken = new Set(couple.members.map((m) => m.name.toLocaleLowerCase('cs')));
  let name = 'Test';
  for (let n = 2; taken.has(name.toLocaleLowerCase('cs')); n++) name = `Test ${n}`;
  const { member } = addMember(couple, name);
  settlePlans(couple);
  store.save();
  return sendJson(res, 201, { memberId: member.id, name });
});

// POST /api/dev/couples/:code/switch  { memberId }: this account becomes that person (if no other account is)
devApi.add('POST', 'couples/:code/switch', async ({ req, res, store, couples, space }) => {
  const couple = space();
  if (couple.kind === DOUBLE) throw new HttpError(404, 'Tenhle prostor neexistuje.');
  const { memberId } = await readJson(req);
  memberOf(couple, memberId);
  const owner = store.memberships.owner(couple.code, memberId);
  if (owner && owner !== req.user.id) throw new HttpError(409, 'Tahle osoba patří jinému účtu.');
  store.memberships.unlink(req.user.id, couple.code);
  req.memberships.delete(couple.code);
  link(req, store, couple.code, memberId);
  return sendJson(res, 200, { couple: publicSpace(couple, couples, store, req) });
});

// POST /api/dev/couples/:code/others-accept  { memberId }: everyone else says yes to every open proposal
devApi.add('POST', 'couples/:code/others-accept', async ({ req, res, store, space }) => {
  const couple = space();
  const { memberId } = await readJson(req);
  ensureIdeas(couple);
  let accepted = 0;
  for (const plan of couple.plans) {
    if (plan.status !== PROPOSED) continue;
    for (const m of couple.members) {
      if (m.id !== memberId && m.id !== plan.by && !plan.answers?.[m.id]) answerPlan(couple, plan, m.id, ACCEPTED);
    }
    if (plan.status === ACCEPTED) accepted++;
  }
  store.save();
  return sendJson(res, 200, { accepted });
});

// POST /api/dev/couples/:code/others-yes  { memberId }: everyone else wants every idea (to try a match)
devApi.add('POST', 'couples/:code/others-yes', async ({ req, res, store, space }) => {
  const couple = space();
  const { memberId } = await readJson(req);
  ensureIdeas(couple);
  for (const m of couple.members) {
    if (m.id === memberId) continue;
    for (const idea of allIdeas(couple)) setVote(couple, m.id, idea.id, YES);
  }
  store.save();
  return sendJson(res, 200, { ok: true });
});

// POST /api/dev/couples/:code/reset  { what, memberId? }: clears part of one space; members stay
devApi.add('POST', 'couples/:code/reset', async ({ req, res, store, space }) => {
  const couple = space();
  const { what, memberId } = await readJson(req);
  if (!RESETS.includes(what)) throw new HttpError(400, 'Neznámý reset.');
  const all = what === 'all';
  if (what === 'mine') {
    if (couple.votes) delete couple.votes[memberId];
  }
  if (what === 'votes' || all) couple.votes = {};
  if (what === 'ideas' || all) {
    couple.ideas = [];
    couple.votes = {};
    couple.plans = [];
  }
  if (what === 'plans' || all) couple.plans = [];
  if ((what === 'schedules' || all) && couple.schedules) {
    for (const id of Object.keys(couple.schedules)) couple.schedules[id] = emptySchedule();
  }
  store.save();
  return sendJson(res, 200, { ok: true });
});

function memberOf(couple, id) {
  const member = couple.members.find((m) => m.id === id);
  if (!member) throw new HttpError(404, 'Tahle osoba v páru není.');
  return member;
}

// ---------------------------------------------------------------- who is who
// An account is a person (member) in each of its couples and groups: the memberships table. In a double date
// everyone is who they are in their own couple. Member ids are visible to everyone with the code; the session
// is what proves who you are. Before accounts, each browser kept a secret key per person: only its hash stays
// (keyHash), so those people can still be claimed into an account with the key (see claimWithKey).

const keyDigest = (key) => createHash('sha256').update(String(key)).digest();

/** Where a person's account link lives: the space itself, or in a double date the couple they came with. */
const homeCode = (space, member) => (kindOf(space) === DOUBLE ? member.from : space.code);

/** The member a request acts as: the id it names (or, without one, whoever the account is here). */
function actingMember(req, space, id) {
  const member = id === undefined ? readerOf(req, space) : memberOf(space, id);
  if (!member || req.memberships?.get(homeCode(space, member)) !== member.id) {
    throw new HttpError(403, 'Za tuhle osobu jednat nemůžeš.');
  }
  return member;
}

/** Who the signed-in account is in this space, if anyone. */
function readerOf(req, space) {
  return space.members.find((m) => req.memberships?.get(homeCode(space, m)) === m.id) ?? null;
}

function isClaimed(store, space, member) {
  return Boolean(store.memberships.owner(homeCode(space, member), member.id));
}

/** The account becomes this person of a couple or group. */
function link(req, store, code, memberId) {
  store.memberships.link(req.user.id, code, memberId);
  req.memberships.set(code, memberId);
}

/** { code, memberId, key }: claims a person nobody's account has, with their old key when they have one. */
function claimWithKey(req, store, claim) {
  if (!isPlainObject(claim)) return false;
  const space = coupleByCode(store.data.couples, claim.code);
  if (!space || kindOf(space) === DOUBLE || req.memberships.has(space.code)) return false;
  const member = space.members.find((m) => m.id === claim.memberId);
  if (!member || isClaimed(store, space, member)) return false;
  if (member.keyHash) {
    const given = typeof claim.key === 'string' ? claim.key : '';
    if (!given || !timingSafeEqual(keyDigest(given), Buffer.from(member.keyHash, 'base64url'))) return false;
  }
  link(req, store, space.code, member.id);
  return true;
}

/** What a space is called in the menu: its own title, or its people's names. */
function spaceName(space) {
  return space.title || space.members.map((m) => m.name).join(', ');
}

/** The account's couples and groups, and the double dates of its couples: [{ code, memberId, kind, name }]. */
function spacesOf(req, store) {
  const { couples } = store.data;
  const out = [];
  for (const [code, memberId] of req.memberships) {
    const space = Object.hasOwn(couples, code) ? couples[code] : null;
    if (!space?.members.some((m) => m.id === memberId)) continue;
    out.push({ code, memberId, kind: kindOf(space), name: spaceName(space) });
    for (const double of space.doubles ?? []) {
      if (Object.hasOwn(couples, double)) out.push({ code: double, memberId, kind: DOUBLE, name: spaceName(couples[double]) });
    }
  }
  return out;
}

/**
 * For someone with the link who isn't one of its people: enough to join or say who they are (names, whether
 * each has an account yet, whether there is room), none of the weeks, ideas, votes or plans.
 */
function preview(c, store) {
  const double = kindOf(c) === DOUBLE;
  return {
    code: c.code,
    kind: c.kind,
    title: c.title,
    preview: true,
    me: null,
    ...(double ? { pairs: c.links.length } : {}),
    members: c.members.map((m) => ({
      id: m.id,
      name: m.name,
      claimed: isClaimed(store, c, m),
      ...(double ? { pair: c.links.indexOf(m.from) } : {}),
    })),
  };
}

// Calendar file links are signed with a secret that lives only as long as the process: they last minutes anyway.
const LINK_SECRET = randomBytes(32);
const signLink = (pathname, until) => createHmac('sha256', LINK_SECRET).update(`${pathname}\n${until}`).digest('base64url');

/** A calendar file goes to the space's own people: signed in, or by a fresh link one of them asked for. */
function mayReadCalendar(req, url, space) {
  if (readerOf(req, space)) return;
  const until = Number(url.searchParams.get('until'));
  const sig = String(url.searchParams.get('sig') ?? '');
  const want = signLink(url.pathname, until);
  const ok = Number.isFinite(until) && until > Date.now() && sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want));
  if (!ok) throw new HttpError(403, 'Tenhle odkaz už neplatí. Otevři kalendář znovu z aplikace.');
}

/**
 * What the browser gets: never a key hash, only whether each person has an account yet, and `me`: who the reader
 * is here. A double date never names its couples' codes (they open each couple's own page): its people say only
 * which couple they came with, as 0 or 1. The reader finds their own couple in /api/me.
 */
function publicSpace(c, couples, store, req) {
  const mine = readerOf(req, c);
  const claimed = (m) => isClaimed(store, c, m);
  if (kindOf(c) !== DOUBLE) {
    return { ...c, me: mine?.id ?? null, members: c.members.map(({ keyHash, ...m }) => ({ ...m, claimed: claimed(m) })) };
  }
  const { links, ...rest } = c;
  const members = c.members.map(({ keyHash, from, ...m }) => ({ ...m, pair: links.indexOf(from), claimed: claimed({ ...m, from }) }));
  return { ...rest, me: mine?.id ?? null, pairs: links.length, members, schedules: doubleSchedules(c, couples) };
}

/** Couples made before ideas existed get them on first use. */
function ensureIdeas(couple) {
  couple.ideas ??= [];
  couple.votes ??= {};
  couple.plans ??= [];
  // plans made before groups kept one status; as answers it is: the proposer yes, the other one as decided
  for (const plan of couple.plans) {
    if (plan.answers) continue;
    plan.answers = {};
    const other = couple.members.find((m) => m.id !== plan.by);
    if (other && plan.status !== PROPOSED) plan.answers[other.id] = plan.status;
  }
  // plans made before "one date a day": an agreed date closes the open proposals of its day
  for (const plan of couple.plans) closeClashes(couple, plan);
}

function answerPlan(couple, plan, memberId, answer) {
  plan.answers = { ...(plan.answers ?? {}), [memberId]: answer };
  plan.status = planStatusFor(plan, couple.members);
  if (plan.status !== PROPOSED) plan.answeredAt ??= new Date().toISOString();
  closeClashes(couple, plan);
}

/** When people join, open proposals are counted again (a settled one stays settled). */
function settlePlans(couple) {
  ensureIdeas(couple);
  for (const plan of couple.plans) if (plan.status === PROPOSED) plan.status = planStatusFor(plan, couple.members);
  for (const plan of couple.plans) closeClashes(couple, plan);
}

/** One date a day: once a plan is agreed, the other open proposals for that day are off. */
function closeClashes(couple, plan) {
  if (plan.status !== ACCEPTED) return;
  for (const other of couple.plans) {
    if (other === plan || other.date !== plan.date || other.status !== PROPOSED) continue;
    other.status = DECLINED;
    other.clash = { id: plan.id, text: plan.text };
    other.answeredAt ??= new Date().toISOString();
  }
}

// ---------------------------------------------------------------- couples, friend groups and double dates

const MAX_TITLE = 60;

function coupleByCode(couples, value) {
  const key = String(value ?? '').trim().toUpperCase();
  return Object.hasOwn(couples, key) ? couples[key] : null;
}

function cleanTitle(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, 'Neplatný název.');
  const title = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (title.length > MAX_TITLE) throw new HttpError(400, `Název může mít nejvýš ${MAX_TITLE} znaků.`);
  return title;
}

function roomForDouble(couple) {
  if ((couple.doubles ?? []).length >= MAX_DOUBLES) throw new HttpError(409, 'Už máte jedno dvojité rande. Nejdřív ho ukončete.');
}

/** A couple remembers its double dates, so its page can list them. */
function linkCouple(double, couple, couples) {
  couple.doubles = [...new Set([...(couple.doubles ?? []), double.code])];
}

/** A double date's members are the people of its couples, each marked with where their week lives. */
function syncDouble(double, couples) {
  double.members = double.links.flatMap((code) => (couples[code]?.members ?? []).map(({ keyHash, ...m }) => ({ ...m, from: code })));
}

function doubleSchedules(double, couples) {
  return Object.fromEntries(double.members.map((m) => [m.id, couples[m.from]?.schedules?.[m.id] ?? null]));
}

/** The local date `days` days from today as YYYY-MM-DD. */
function dayKeyFromNow(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function setVote(couple, memberId, ideaId, vote) {
  const votes = (couple.votes[memberId] ??= {});
  if (vote === null) delete votes[ideaId];
  else votes[ideaId] = vote;
}

function newCode(couples) {
  for (;;) {
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    if (!Object.hasOwn(couples, code)) return code;
  }
}

function addMember(couple, rawName) {
  const name = typeof rawName === 'string' ? rawName.replace(/\s+/g, ' ').trim() : '';
  if (!name) throw new HttpError(400, 'Napiš prosím své jméno.');
  if (name.length > MAX_NAME) throw new HttpError(400, `Jméno může mít nejvýš ${MAX_NAME} znaků.`);
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new HttpError(400, 'Jméno obsahuje nepovolené znaky.');
  if (couple.members.some((m) => m.name.toLocaleLowerCase('cs') === name.toLocaleLowerCase('cs'))) {
    throw new HttpError(409, 'Tohle jméno už tu je. Zkus třeba přidat iniciálu.');
  }
  const member = { id: randomUUID(), name, joinedAt: new Date().toISOString() };
  couple.members.push(member);
  couple.schedules[member.id] = { weekly: [], days: {}, weeklySet: false, curfew: { weekday: null, weekend: null } };
  return { member };
}

const invalid = () => new HttpError(400, 'Neplatný rozvrh.');

function cleanNote(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > MAX_NOTE) throw invalid();
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
}

/** A time range in minutes after midnight: 0 <= from < to <= 1440. Only a date's own times can be "free". */
function cleanRange(r, kinds = RANGE_KINDS) {
  if (
    !isPlainObject(r) || !Number.isInteger(r.from) || !Number.isInteger(r.to) ||
    r.from < 0 || r.to > DAY_MINUTES || r.from >= r.to || !kinds.has(r.kind)
  ) throw invalid();
  return { from: r.from, to: r.to, kind: r.kind, note: cleanNote(r.note) };
}

/** The shape is described in public/planner.js (emptySchedule). */
function validateSchedule(body) {
  if (!isPlainObject(body)) throw invalid();
  const weeklyIn = body.weekly ?? [];
  const daysIn = body.days ?? {};
  if (!Array.isArray(weeklyIn) || !isPlainObject(daysIn)) throw invalid();
  if (body.weeklySet !== undefined && typeof body.weeklySet !== 'boolean') throw invalid();
  if (weeklyIn.length > MAX_WEEKLY || Object.keys(daysIn).length > MAX_DAYS) throw new HttpError(413, 'Rozvrh je moc velký.');

  const weekly = weeklyIn.map((r) => {
    if (!isPlainObject(r) || !Number.isInteger(r.day) || r.day < 0 || r.day > 6) throw invalid();
    return { day: r.day, ...cleanRange(r) };
  });

  const cutoff = new Date(Date.now() - KEEP_PAST_DAYS * 86_400_000).toISOString().slice(0, 10);
  const days = {};
  for (const [key, d] of Object.entries(daysIn)) {
    if (!DATE_KEY.test(key) || !isPlainObject(d) || !DAY_MODES.has(d.mode)) throw invalid();
    const entry = { mode: d.mode };
    const note = cleanNote(d.note);
    if (note) entry.note = note;
    if (d.mode === 'custom') {
      if (!Array.isArray(d.ranges) || d.ranges.length > MAX_DAY_RANGES) throw invalid();
      entry.ranges = d.ranges.map((r) => cleanRange(r, DAY_RANGE_KINDS));
    }
    if (key >= cutoff) days[key] = entry; // long-past dates are dropped
  }
  const curfewIn = body.curfew ?? {};
  if (!isPlainObject(curfewIn)) throw invalid();
  const curfewTime = (v) => {
    if (v === undefined || v === null) return null;
    if (!Number.isInteger(v) || v <= 0 || v > DAY_MINUTES) throw invalid();
    return v === DAY_MINUTES ? null : v;
  };
  const curfew = { weekday: curfewTime(curfewIn.weekday), weekend: curfewTime(curfewIn.weekend) };
  return { weekly, days, weeklySet: body.weeklySet === true, curfew };
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Požadavek je moc velký.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJson(req) {
  // only JSON: a plain form or text body from another site never gets here
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) throw new HttpError(415, 'Data musí být JSON.');
  const raw = await readBody(req);
  try {
    const body = JSON.parse(raw || '{}');
    if (!isPlainObject(body)) throw new Error('not an object');
    return body;
  } catch {
    throw new HttpError(400, 'Neplatná data.');
  }
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...headers });
  res.end(JSON.stringify(body));
}

function sendCalendar(res, plans, couple, filename) {
  res.writeHead(200, {
    'Content-Type': 'text/calendar; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
  });
  res.end(calendarFile(plans, couple.members.map((m) => m.name).join(' a ')));
}

function redirect(res, location, headers = {}) {
  res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...headers });
  res.end();
}

async function serveStatic(req, res, pathname, status = 200, cache = 'no-cache') {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, 'Neplatná adresa.');
  }
  if (rel.endsWith('/')) rel += 'index.html';
  // never serve dotfiles or dot-folders (tool output such as .taste-skill/, editor files)
  if (rel.split(/[\\/]/).some((part) => part.startsWith('.'))) throw new HttpError(404, 'Nenalezeno.');
  const file = path.resolve(PUBLIC_DIR, `.${rel}`);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, 'Nenalezeno.');

  let body;
  try {
    body = await readFile(file);
  } catch {
    throw new HttpError(404, 'Nenalezeno.');
  }
  res.writeHead(status, {
    'Content-Type': CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream',
    'Cache-Control': cache,
    ...SECURITY_HEADERS,
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}
