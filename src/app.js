import { readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash, createHmac, randomBytes, randomInt, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { migrateData } from './migrate.js';
import { calendarFile } from './ics.js';
import {
  ACCEPTED, DECLINED, MAX_IDEA, MAX_IDEAS, MAX_PLANS, NO, PROPOSED, YES, allIdeas, cleanIdea, hasIdea, isStarterId, matchesOf, planStatusFor,
} from '../public/ideas.js';
import { emptySchedule } from '../public/planner.js';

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

/** In-memory data with debounced, atomic writes to a JSON file (or no file at all, for tests). */
export async function createStore(file) {
  let data = { couples: {} };
  let raw = null;
  if (file) {
    try {
      raw = await readFile(file, 'utf8');
      data = JSON.parse(raw);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  let timer = null;
  let writing = Promise.resolve();

  async function flush() {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    await writeFile(tmp, JSON.stringify(data));
    await rename(tmp, file);
  }

  // Schedules saved by the first version (hour slots) are converted to time ranges once; the old file
  // is kept next to the new one.
  const converted = migrateData(data);
  if (converted && file) {
    const backup = file.replace(/\.json$/, '') + '.before-calendar.json';
    await writeFile(backup, raw, { flag: 'wx' }).catch((err) => {
      if (err.code !== 'EEXIST') throw err;
    });
    await flush();
    console.log(`Převedeno ${converted} rozvrhů na nový formát (záloha: ${path.basename(backup)}).`);
  }

  return {
    data,
    save() {
      if (!file) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        writing = writing.then(flush).catch((err) => console.error('Uložení dat selhalo:', err));
      }, 200);
    },
    async close() {
      clearTimeout(timer);
      if (!file) return;
      await writing;
      await flush();
    },
  };
}

/**
 * `password`: when set, everything but the login page needs it (see the gate below).
 * `trustProxy`: the app runs behind a reverse proxy or tunnel that sets X-Forwarded-For and X-Forwarded-Proto;
 * only then are those headers believed (anyone can send them).
 */
export function createApp(store, { password = null, trustProxy = false, devTools = false } = {}) {
  const gate = createGate(password, store, trustProxy);
  const creates = createLimiter(MAX_CREATES, CREATE_WINDOW_MS);
  return async function handle(req, res) {
    try {
      if (isHttps(req, trustProxy)) res.setHeader('Strict-Transport-Security', HSTS);
      const url = new URL(req.url, 'http://localhost');
      if (await gate(req, res, url)) return; // answered: the login page, a login, or a refusal
      if (url.pathname === '/api/dev' || url.pathname.startsWith('/api/dev/')) {
        if (!devTools) throw new HttpError(404, 'Nenalezeno.');
        await handleDev(req, res, url, store);
      } else if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url, store, () => creates(clientIp(req, trustProxy)));
      } else if (req.method === 'GET' || req.method === 'HEAD') {
        await serveStatic(req, res, url.pathname);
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

// ---------------------------------------------------------------- password gate

const SESSION_COOKIE = 'kdp_session';
const PUBLIC_FILES = /^\/(manifest\.webmanifest|sw\.js|icons\/[\w-]+\.png)$/;
const SESSION_DAYS = 180;
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_FAILS = 10;

/**
 * The login page is the only thing anyone gets without the password, and it is one self-contained response:
 * its style and script are inline, allowed by their exact hashes, with no fonts, files or other sites.
 * It lives in src/, so it is never served as a file.
 */
const LOGIN_PAGE = (() => {
  // Browsers turn CRLF into LF before hashing inline code, and a Windows checkout gives the file CRLF:
  // serve and hash LF, or the hashes never match and the page loses its style and script.
  const html = readFileSync(new URL('./login-page.html', import.meta.url), 'utf8').replace(/\r\n?/g, '\n');
  const hash = (tag) => {
    const body = html.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))[1];
    return `'sha256-${createHash('sha256').update(body).digest('base64')}'`;
  };
  const csp = [
    "default-src 'none'",
    `style-src ${hash('style')}`,
    `script-src ${hash('script')}`,
    'img-src data:',
    "manifest-src 'self'",
    "connect-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
  return { html, csp };
})();

function sendLoginPage(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': LOGIN_PAGE.csp,
  });
  res.end(req.method === 'HEAD' ? undefined : LOGIN_PAGE.html);
}

/**
 * Everything behind one shared password. A correct password starts a session: a random id in a cookie, kept
 * (hashed) on the server, so logging out ends it for good. Changing the password ends every session.
 * Returns a handler that answers the request itself (true) or lets it through (false).
 */
function createGate(password, store, trustProxy) {
  if (!password) {
    return async (req, res, url) => {
      if (url.pathname !== '/api/auth') return false;
      sendJson(res, 200, { protected: false });
      return true;
    };
  }
  const digest = (value) => createHash('sha256').update(String(value)).digest();
  const sessions = createSessions(store, password);
  const fails = createLimiter(LOGIN_MAX_FAILS, LOGIN_WINDOW_MS);

  const sessionOf = (req) => parseCookies(req.headers.cookie)[SESSION_COOKIE] ?? '';
  const cookie = (req, value, maxAge) =>
    `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(req, trustProxy) ? '; Secure' : ''}`;

  return async (req, res, url) => {
    const { pathname } = url;
    if (pathname === '/login' && req.method === 'POST') {
      const ip = clientIp(req, trustProxy);
      // the try counts before anything is read, so many guesses sent at once can't all slip past the limit
      if (!fails(ip)) throw new HttpError(429, 'Moc pokusů. Zkus to znovu za čtvrt hodiny.');
      const { password: given } = await readForm(req);
      const wantsJson = (req.headers.accept ?? '').includes('application/json');
      if (typeof given !== 'string' || !timingSafeEqual(digest(given), digest(password))) {
        if (wantsJson) throw new HttpError(401, 'Špatné heslo.');
        redirect(res, '/');
        return true;
      }
      fails.reset(ip);
      const headers = { 'Set-Cookie': cookie(req, sessions.create(), SESSION_DAYS * 86_400) };
      if (wantsJson) sendJson(res, 200, { ok: true }, headers);
      else redirect(res, '/', headers);
      return true;
    }
    if (pathname === '/logout' && req.method === 'POST') {
      sessions.remove(sessionOf(req));
      redirect(res, '/', { 'Set-Cookie': cookie(req, '', 0) });
      return true;
    }
    if (sessions.has(sessionOf(req))) {
      if (pathname !== '/api/auth' || req.method !== 'GET') return false;
      sendJson(res, 200, { protected: true });
      return true;
    }
    // the install files (manifest, home screen icons, service worker) hold only the name and the heart the login
    // page shows anyway; phones fetch some of them without the cookie, so they go out to anyone
    if ((req.method === 'GET' || req.method === 'HEAD') && PUBLIC_FILES.test(pathname)) return false;
    // not signed in: nothing of the app goes out. Data requests get a bare 401, any other address the login page
    // (the same page whatever was asked for, so nothing tells which files exist; the link and its #/p/CODE stay)
    const reading = req.method === 'GET' || req.method === 'HEAD';
    if (pathname.startsWith('/api/') || !reading) throw new HttpError(401, 'Nejdřív zadej heslo.');
    sendLoginPage(req, res);
    return true;
  };
}

const MAX_SESSIONS = 1000;

/**
 * Login sessions, saved with the data so a restart keeps people logged in. Only hashes of the ids are stored.
 * The data also keeps a salted scrypt check of the password: when it no longer matches, every session ends.
 */
function createSessions(store, password) {
  const auth = store.data.auth;
  const check = (salt) => scryptSync(password, Buffer.from(salt, 'base64'), 32);
  const same = typeof auth?.salt === 'string' && typeof auth.check === 'string' && timingSafeEqual(check(auth.salt), Buffer.from(auth.check, 'base64'));
  if (!same) {
    const salt = randomBytes(16).toString('base64');
    store.data.auth = { salt, check: check(salt).toString('base64'), sessions: {} };
    store.save();
  }
  const sessions = store.data.auth.sessions;
  const id = (value) => createHash('sha256').update(value).digest('base64url');
  return {
    create() {
      const now = Date.now();
      for (const [key, until] of Object.entries(sessions)) if (until <= now) delete sessions[key];
      const oldest = Object.entries(sessions).sort((a, b) => a[1] - b[1]);
      for (const [key] of oldest.slice(0, Math.max(0, oldest.length - MAX_SESSIONS + 1))) delete sessions[key];
      const value = randomBytes(32).toString('base64url');
      sessions[id(value)] = now + SESSION_DAYS * 86_400_000;
      store.save();
      return value;
    },
    has(value) {
      const key = value ? id(value) : null;
      return Boolean(key) && Object.hasOwn(sessions, key) && sessions[key] > Date.now();
    },
    remove(value) {
      if (!value || !Object.hasOwn(sessions, id(value))) return;
      delete sessions[id(value)];
      store.save();
    },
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

async function handleApi(req, res, url, store, mayCreate = () => true) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', 'couples', code, 'members', id, 'schedule']
  const { couples } = store.data;
  if (parts[1] !== 'couples') throw new HttpError(404, 'Nenalezeno.');

  const out = (c) => publicSpace(c, couples);

  // POST /api/couples  { name, kind?: 'couple' | 'group', title? }  or  { kind: 'double', from: coupleCode }
  if (parts.length === 2) {
    if (req.method !== 'POST') throw new HttpError(405, 'Tahle metoda tu není povolená.');
    if (!mayCreate()) throw new HttpError(429, 'Vytvořil(a) jsi toho teď moc. Zkus to znovu za hodinu.');
    const body = await readJson(req);
    const kind = body.kind ?? COUPLE;
    const base = { code: newCode(couples), createdAt: new Date().toISOString(), members: [], schedules: {}, ideas: [], votes: {}, plans: [] };
    if (kind === DOUBLE) {
      const from = coupleByCode(couples, body.from);
      if (!from || kindOf(from) !== COUPLE) throw new HttpError(404, 'Váš pár jsme nenašli.');
      actingMember(req, couples, from, body.memberId); // only someone of that couple starts one for it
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
    const { member, key } = addMember(couple, body.name);
    couples[couple.code] = couple;
    store.save();
    return sendJson(res, 201, { couple: out(couple), memberId: member.id, key });
  }

  const code = String(parts[2]).toUpperCase();
  const couple = Object.hasOwn(couples, code) ? couples[code] : null;
  if (!couple) throw new HttpError(404, 'Tenhle pár neexistuje. Zkontroluj kód nebo odkaz.');
  if (couple.kind === DOUBLE) syncDouble(couple, couples);

  // GET /api/couples/:code: everything for its own people (their key); for anyone else only what joining needs
  if (parts.length === 3 && req.method === 'GET') {
    if (!readerOf(req, couples, couple)) return sendJson(res, 200, { couple: preview(couple, couples) });
    ensureIdeas(couple);
    return sendJson(res, 200, { couple: out(couple) });
  }

  // POST /api/couples/:code/calendar-link  { memberId, planId? }: a calendar file link that works for a few minutes.
  // A plain link can't carry the key, and the phone has to open the file itself to offer adding it.
  if (parts.length === 4 && parts[3] === 'calendar-link' && req.method === 'POST') {
    const body = await readJson(req);
    actingMember(req, couples, couple, body.memberId);
    const file = body.planId === undefined
      ? `/api/couples/${couple.code}/calendar.ics`
      : `/api/couples/${couple.code}/plans/${encodeURIComponent(String(body.planId))}/calendar.ics`;
    const until = Date.now() + LINK_MS;
    return sendJson(res, 200, { url: `${file.slice(1)}?until=${until}&sig=${signLink(file, until)}` });
  }

  // POST /api/couples/:code/members  { name }
  if (parts.length === 4 && parts[3] === 'members' && req.method === 'POST') {
    if (couple.kind === DOUBLE) throw new HttpError(409, 'Do dvojitého rande se přidává celý pár, ne jednotlivci.');
    const max = MAX_MEMBERS[kindOf(couple)];
    if (couple.members.length >= max) {
      throw new HttpError(409, kindOf(couple) === GROUP ? `Skupina už je plná (${max} lidí).` : 'Tenhle pár už má oba členy.');
    }
    const body = await readJson(req);
    const { member, key } = addMember(couple, body.name);
    settlePlans(couple);
    store.save();
    return sendJson(res, 201, { couple: out(couple), memberId: member.id, key });
  }

  // POST /api/couples/:code/members/:id/key: someone who joined before keys existed takes theirs, once
  if (parts.length === 6 && parts[3] === 'members' && parts[5] === 'key' && req.method === 'POST') {
    const home = homeMember(couples, couple, memberOf(couple, parts[4]));
    if (!home) throw new HttpError(404, 'Tahle osoba v páru není.');
    if (home.keyHash) throw new HttpError(409, 'Tohle jméno už používá jiné zařízení. Otevři tu svůj osobní odkaz.');
    const key = newKey(home);
    store.save();
    return sendJson(res, 200, { key });
  }

  // POST /api/couples/:code/couples  { code }: the second couple joins a double date
  if (parts.length === 4 && parts[3] === 'couples' && req.method === 'POST') {
    if (couple.kind !== DOUBLE) throw new HttpError(404, 'Nenalezeno.');
    const body = await readJson(req);
    const other = coupleByCode(couples, body.code);
    if (!other || kindOf(other) !== COUPLE) throw new HttpError(404, 'Takový pár neexistuje. Zkontroluj kód.');
    actingMember(req, couples, other, body.memberId); // a couple is joined by one of its own people
    if (couple.links.includes(other.code)) throw new HttpError(409, 'Tenhle pár už tu je.');
    if (couple.links.length >= 2) throw new HttpError(409, 'Dvojité rande už má oba páry.');
    roomForDouble(other);
    couple.links.push(other.code);
    linkCouple(couple, other, couples);
    syncDouble(couple, couples);
    settlePlans(couple);
    store.save();
    return sendJson(res, 200, { couple: out(couple) });
  }

  // DELETE /api/couples/:code/couples  { memberId }: one's couple leaves the double date; the last one out ends it
  if (parts.length === 4 && parts[3] === 'couples' && req.method === 'DELETE') {
    if (couple.kind !== DOUBLE) throw new HttpError(404, 'Nenalezeno.');
    const body = await readJson(req);
    const member = actingMember(req, couples, couple, body.memberId);
    const home = couples[member.from];
    couple.links = couple.links.filter((c) => c !== member.from);
    if (home) home.doubles = (home.doubles ?? []).filter((c) => c !== couple.code);
    if (couple.links.length) syncDouble(couple, couples);
    else delete couples[couple.code];
    store.save();
    return sendJson(res, 200, { left: true });
  }

  // PUT /api/couples/:code/members/:id/schedule  { slots, weekly, notes }
  if (parts.length === 6 && parts[3] === 'members' && parts[5] === 'schedule' && req.method === 'PUT') {
    const member = actingMember(req, couples, couple, parts[4]);
    // in a double date, a week is still one's own: it is saved in one's couple
    const home = couple.kind === DOUBLE ? couples[member.from] : couple;
    home.schedules[member.id] = validateSchedule(await readJson(req));
    store.save();
    return sendJson(res, 200, { schedule: home.schedules[member.id] });
  }

  // POST /api/couples/:code/ideas  { memberId, text }: the author wants it, so it counts as their "yes"
  if (parts.length === 4 && parts[3] === 'ideas' && req.method === 'POST') {
    const body = await readJson(req);
    const member = actingMember(req, couples, couple, body.memberId);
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
  }

  // DELETE /api/couples/:code/ideas/:id  { memberId }: only whoever added it
  if (parts.length === 5 && parts[3] === 'ideas' && req.method === 'DELETE') {
    const member = actingMember(req, couples, couple, (await readJson(req)).memberId);
    ensureIdeas(couple);
    const idea = couple.ideas.find((i) => i.id === parts[4]);
    if (!idea) throw new HttpError(404, 'Tenhle nápad už tu není.');
    if (idea.by !== member.id) throw new HttpError(403, 'Smazat ho může jen ten, kdo ho přidal.');
    couple.ideas = couple.ideas.filter((i) => i !== idea);
    for (const votes of Object.values(couple.votes)) delete votes[idea.id];
    store.save();
    return sendJson(res, 200, { couple: out(couple) });
  }

  // POST /api/couples/:code/plans  { memberId, ideaId, date, time?, replaces? }: propose a matched idea for a date;
  // `replaces` answers the partner's proposal with another date
  if (parts.length === 4 && parts[3] === 'plans' && req.method === 'POST') {
    const body = await readJson(req);
    const member = actingMember(req, couples, couple, body.memberId);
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
  }

  // GET /api/couples/:code/calendar.ics: every agreed date night from today on, for a phone's calendar
  if (parts.length === 4 && parts[3] === 'calendar.ics' && req.method === 'GET') {
    mayReadCalendar(req, url, couples, couple);
    ensureIdeas(couple);
    const agreed = couple.plans
      .filter((p) => p.status === ACCEPTED && p.date >= dayKeyFromNow(-1))
      .sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? -1) - (b.time ?? -1));
    return sendCalendar(res, agreed, couple, 'rande.ics');
  }

  // GET /api/couples/:code/plans/:id/calendar.ics: one agreed date night (only agreed ones go to a calendar)
  if (parts.length === 6 && parts[3] === 'plans' && parts[5] === 'calendar.ics' && req.method === 'GET') {
    mayReadCalendar(req, url, couples, couple);
    ensureIdeas(couple);
    const plan = couple.plans.find((p) => p.id === parts[4]);
    if (!plan) throw new HttpError(404, 'Tenhle plán už tu není.');
    if (plan.status !== ACCEPTED) throw new HttpError(409, 'Do kalendáře jdou jen domluvená rande.');
    return sendCalendar(res, [plan], couple, `rande-${plan.date}.ics`);
  }

  // PUT /api/couples/:code/plans/:id  { memberId, answer: 'accepted' | 'declined' }: everyone but the proposer, once;
  // more than half saying yes settles it
  if (parts.length === 5 && parts[3] === 'plans' && req.method === 'PUT') {
    const body = await readJson(req);
    const member = actingMember(req, couples, couple, body.memberId);
    ensureIdeas(couple);
    const plan = couple.plans.find((p) => p.id === parts[4]);
    if (!plan) throw new HttpError(404, 'Tenhle návrh už tu není.');
    if (plan.by === member.id) throw new HttpError(403, 'Na vlastní návrh odpovídají ostatní.');
    if (plan.status !== PROPOSED || plan.answers?.[member.id]) throw new HttpError(409, 'Na tenhle návrh už je odpověď.');
    if (body.answer !== ACCEPTED && body.answer !== DECLINED) throw new HttpError(400, 'Neplatná odpověď.');
    answerPlan(couple, plan, member.id, body.answer);
    store.save();
    return sendJson(res, 200, { plan, couple: out(couple) });
  }

  // DELETE /api/couples/:code/plans/:id  { memberId }: either of them can take a plan off the calendar
  if (parts.length === 5 && parts[3] === 'plans' && req.method === 'DELETE') {
    actingMember(req, couples, couple, (await readJson(req)).memberId);
    ensureIdeas(couple);
    if (!couple.plans.some((p) => p.id === parts[4])) throw new HttpError(404, 'Tenhle plán už tu není.');
    couple.plans = couple.plans.filter((p) => p.id !== parts[4]);
    store.save();
    return sendJson(res, 200, { couple: out(couple) });
  }

  // PUT /api/couples/:code/members/:id/votes/:ideaId  { vote: 'yes' | 'no' | null }
  if (parts.length === 7 && parts[3] === 'members' && parts[5] === 'votes' && req.method === 'PUT') {
    const member = actingMember(req, couples, couple, parts[4]);
    ensureIdeas(couple);
    const ideaId = parts[6];
    if (!isStarterId(ideaId) && !couple.ideas.some((i) => i.id === ideaId)) throw new HttpError(404, 'Tenhle nápad už tu není.');
    const { vote } = await readJson(req);
    if (vote !== YES && vote !== NO && vote !== null) throw new HttpError(400, 'Neplatná volba.');
    setVote(couple, member.id, ideaId, vote);
    store.save();
    return sendJson(res, 200, { votes: couple.votes[member.id] });
  }

  throw new HttpError(404, 'Nenalezeno.');
}

// ---------------------------------------------------------------- dev tools (only with `npm run dev`)

const RESETS = ['mine', 'votes', 'ideas', 'plans', 'schedules', 'all'];

/**
 * GET  /api/dev                              { enabled, couples }
 * POST /api/dev/couples/:code/reset  { what, memberId? }  clears part of one space; members stay
 * POST /api/dev/couples/:code/others-yes  { memberId }  everyone else wants every idea (to try a match)
 * POST /api/dev/couples/:code/test-member              adds a member called "Test" (or "Test 2", …)
 * POST /api/dev/couples/:code/others-accept { memberId } everyone else says yes to every open proposal
 * POST /api/dev/wipe                                     deletes every space
 */
async function handleDev(req, res, url, store) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', 'dev', ...]
  const { couples } = store.data;
  if (parts.length === 2 && req.method === 'GET') return sendJson(res, 200, { enabled: true, couples: Object.keys(couples).length });
  if (parts.length === 3 && parts[2] === 'wipe' && req.method === 'POST') {
    for (const code of Object.keys(couples)) delete couples[code];
    store.save();
    return sendJson(res, 200, { ok: true });
  }
  if (parts.length === 5 && parts[2] === 'couples' && parts[4] === 'test-member' && req.method === 'POST') {
    const couple = couples[String(parts[3]).toUpperCase()];
    if (!couple) throw new HttpError(404, 'Tenhle prostor neexistuje.');
    if (couple.kind === DOUBLE) throw new HttpError(409, 'Do dvojitého rande se přidává celý pár.');
    if (couple.members.length >= MAX_MEMBERS[kindOf(couple)]) throw new HttpError(409, 'Prostor už je plný.');
    const taken = new Set(couple.members.map((m) => m.name.toLocaleLowerCase('cs')));
    let name = 'Test';
    for (let n = 2; taken.has(name.toLocaleLowerCase('cs')); n++) name = `Test ${n}`;
    const { member } = addMember(couple, name);
    settlePlans(couple);
    store.save();
    return sendJson(res, 201, { memberId: member.id, name });
  }
  if (parts.length === 5 && parts[2] === 'couples' && parts[4] === 'others-accept' && req.method === 'POST') {
    const couple = couples[String(parts[3]).toUpperCase()];
    if (!couple) throw new HttpError(404, 'Tenhle prostor neexistuje.');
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
  }
  if (parts.length === 5 && parts[2] === 'couples' && parts[4] === 'others-yes' && req.method === 'POST') {
    const couple = couples[String(parts[3]).toUpperCase()];
    if (!couple) throw new HttpError(404, 'Tenhle prostor neexistuje.');
    const { memberId } = await readJson(req);
    ensureIdeas(couple);
    for (const m of couple.members) {
      if (m.id === memberId) continue;
      for (const idea of allIdeas(couple)) setVote(couple, m.id, idea.id, YES);
    }
    store.save();
    return sendJson(res, 200, { ok: true });
  }
  if (parts.length === 5 && parts[2] === 'couples' && parts[4] === 'reset' && req.method === 'POST') {
    const couple = couples[String(parts[3]).toUpperCase()];
    if (!couple) throw new HttpError(404, 'Tenhle prostor neexistuje.');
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
  }
  throw new HttpError(404, 'Nenalezeno.');
}

function memberOf(couple, id) {
  const member = couple.members.find((m) => m.id === id);
  if (!member) throw new HttpError(404, 'Tahle osoba v páru není.');
  return member;
}

// ---------------------------------------------------------------- member keys
// Everyone who joins gets a secret key, kept in their browser and sent as X-Member-Key with every change made
// as them. Member ids are visible to everyone with the code; the key is what proves who you are. Only its hash
// is stored, and only on the person's own couple or group (a double date asks their couple).

const keyDigest = (key) => createHash('sha256').update(String(key)).digest();

function newKey(member) {
  const key = randomBytes(24).toString('base64url');
  member.keyHash = keyDigest(key).toString('base64url');
  return key;
}

/** Where a person really lives: themselves in a couple or group, their couple's record in a double date. */
function homeMember(couples, space, member) {
  const home = kindOf(space) === DOUBLE ? couples[member.from] : space;
  return home?.members.find((m) => m.id === member.id) ?? null;
}

/** The member a request acts as: the id it names, proven by that person's own key. */
function actingMember(req, couples, space, id) {
  const member = memberOf(space, id);
  const stored = homeMember(couples, space, member)?.keyHash;
  const given = req.headers['x-member-key'];
  const ok = Boolean(stored) && typeof given === 'string' && timingSafeEqual(keyDigest(given), Buffer.from(stored, 'base64url'));
  if (!ok) throw new HttpError(403, 'Za tuhle osobu tohle zařízení jednat nemůže. Otevři tu svůj osobní odkaz.');
  return member;
}

/** Whoever's key the request carries, if it is one of this space's people (no key: null). */
function readerOf(req, couples, space) {
  const given = req.headers['x-member-key'];
  if (typeof given !== 'string' || !given) return null;
  const digest = keyDigest(given);
  return space.members.find((m) => {
    const stored = homeMember(couples, space, m)?.keyHash;
    return Boolean(stored) && timingSafeEqual(digest, Buffer.from(stored, 'base64url'));
  }) ?? null;
}

/**
 * For someone with the link but no key: enough to join or say who they are (names, whether each has a key,
 * whether there is room), none of the weeks, ideas, votes or plans.
 */
function preview(c, couples) {
  const double = kindOf(c) === DOUBLE;
  return {
    code: c.code,
    kind: c.kind,
    title: c.title,
    preview: true,
    ...(double ? { pairs: c.links.length } : {}),
    members: c.members.map((m) => ({
      id: m.id,
      name: m.name,
      claimed: Boolean(homeMember(couples, c, m)?.keyHash),
      ...(double ? { pair: c.links.indexOf(m.from) } : {}),
    })),
  };
}

// Calendar file links are signed with a secret that lives only as long as the process: they last minutes anyway.
const LINK_SECRET = randomBytes(32);
const signLink = (pathname, until) => createHmac('sha256', LINK_SECRET).update(`${pathname}\n${until}`).digest('base64url');

/** A calendar file goes to the space's own people: by their key, or by a fresh link one of them asked for. */
function mayReadCalendar(req, url, couples, space) {
  if (readerOf(req, couples, space)) return;
  const until = Number(url.searchParams.get('until'));
  const sig = String(url.searchParams.get('sig') ?? '');
  const want = signLink(url.pathname, until);
  const ok = Number.isFinite(until) && until > Date.now() && sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want));
  if (!ok) throw new HttpError(403, 'Tenhle odkaz už neplatí. Otevři kalendář znovu z aplikace.');
}

/**
 * What the browser gets: never a key hash, only whether each person has a key yet. A double date never names its
 * couples' codes (they open each couple's own page): its people say only which couple they came with, as 0 or 1.
 */
function publicSpace(c, couples) {
  const claimed = (m) => Boolean(homeMember(couples, c, m)?.keyHash);
  if (kindOf(c) !== DOUBLE) return { ...c, members: c.members.map(({ keyHash, ...m }) => ({ ...m, claimed: claimed(m) })) };
  const { links, ...rest } = c;
  const members = c.members.map(({ keyHash, from, ...m }) => ({ ...m, pair: links.indexOf(from), claimed: claimed({ ...m, from }) }));
  return { ...rest, pairs: links.length, members, schedules: doubleSchedules(c, couples) };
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

const COUPLE = 'couple';
const GROUP = 'group';
const DOUBLE = 'double';
const MAX_MEMBERS = { [COUPLE]: 2, [GROUP]: 8 };
const MAX_TITLE = 60;

const kindOf = (c) => c.kind ?? COUPLE;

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
  const key = newKey(member);
  couple.members.push(member);
  couple.schedules[member.id] = { weekly: [], days: {}, weeklySet: false, curfew: { weekday: null, weekend: null } };
  return { member, key };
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
