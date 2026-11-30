import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomInt, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { migrateData } from './migrate.js';
import { MusicError, appleDeveloperToken, appleLibrary, spotifyLibrary, spotifySignIn, spotifyToken } from './music.js';
import { SERVICES, compareMusic, mergeLibraries } from '../public/music.js';
import {
  ACCEPTED, DECLINED, MAX_IDEA, MAX_IDEAS, MAX_PLANS, NO, PROPOSED, YES, cleanIdea, hasIdea, isStarterId, matchesOf,
} from '../public/ideas.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
const CODE_LENGTH = 8;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_NAME = 40;
const MAX_NOTE = 140;
const KEEP_PAST_DAYS = 30;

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
};

// Everything comes from this server except the fonts (Instrument Sans, DM Mono from Google Fonts).
const SECURITY_HEADERS = securityHeaders(false);

/** Apple Music needs its MusicKit script and API; everything else stays on this server. */
function securityHeaders(apple) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': [
      "default-src 'self'",
      ...(apple ? ["script-src 'self' https://js-cdn.music.apple.com", "connect-src 'self' https://*.apple.com"] : []),
      "style-src 'self' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data:",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; '),
  };
}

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

export function createApp(store, { music = { spotify: null, apple: null } } = {}) {
  store.data.music ??= {}; // song lists, kept apart from the couples so polling stays small
  const ctx = { store, music, pending: new Map(), headers: securityHeaders(Boolean(music.apple)) };
  return async function handle(req, res) {
    res.securityHeaders = ctx.headers;
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url, ctx);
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

async function handleApi(req, res, url, ctx) {
  const { store } = ctx;
  const parts = url.pathname.split('/').filter(Boolean); // ['api', 'couples', code, 'members', id, 'schedule']
  const { couples } = store.data;
  if (parts[1] === 'music') return handleMusic(req, res, url, parts, ctx);
  if (parts[1] !== 'couples') throw new HttpError(404, 'Nenalezeno.');

  // POST /api/couples  { name }
  if (parts.length === 2) {
    if (req.method !== 'POST') throw new HttpError(405, 'Tahle metoda tu není povolená.');
    const body = await readJson(req);
    const couple = { code: newCode(couples), createdAt: new Date().toISOString(), members: [], schedules: {}, ideas: [], votes: {}, plans: [] };
    const member = addMember(couple, body.name);
    couples[couple.code] = couple;
    store.save();
    return sendJson(res, 201, { couple, memberId: member.id });
  }

  const code = String(parts[2]).toUpperCase();
  const couple = Object.hasOwn(couples, code) ? couples[code] : null;
  if (!couple) throw new HttpError(404, 'Tenhle pár neexistuje. Zkontroluj kód nebo odkaz.');

  // GET /api/couples/:code
  if (parts.length === 3 && req.method === 'GET') {
    return sendJson(res, 200, { couple });
  }

  // POST /api/couples/:code/members  { name }
  if (parts.length === 4 && parts[3] === 'members' && req.method === 'POST') {
    if (couple.members.length >= 2) throw new HttpError(409, 'Tenhle pár už má oba členy.');
    const body = await readJson(req);
    const member = addMember(couple, body.name);
    store.save();
    return sendJson(res, 201, { couple, memberId: member.id });
  }

  // PUT /api/couples/:code/members/:id/schedule  { slots, weekly, notes }
  if (parts.length === 6 && parts[3] === 'members' && parts[5] === 'schedule' && req.method === 'PUT') {
    const member = couple.members.find((m) => m.id === parts[4]);
    if (!member) throw new HttpError(404, 'Tahle osoba v páru není.');
    couple.schedules[member.id] = validateSchedule(await readJson(req));
    store.save();
    return sendJson(res, 200, { schedule: couple.schedules[member.id] });
  }

  // POST /api/couples/:code/ideas  { memberId, text }: the author wants it, so it counts as their "yes"
  if (parts.length === 4 && parts[3] === 'ideas' && req.method === 'POST') {
    const body = await readJson(req);
    const member = memberOf(couple, body.memberId);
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
    return sendJson(res, 201, { idea, couple });
  }

  // DELETE /api/couples/:code/ideas/:id  { memberId }: only whoever added it
  if (parts.length === 5 && parts[3] === 'ideas' && req.method === 'DELETE') {
    const member = memberOf(couple, (await readJson(req)).memberId);
    ensureIdeas(couple);
    const idea = couple.ideas.find((i) => i.id === parts[4]);
    if (!idea) throw new HttpError(404, 'Tenhle nápad už tu není.');
    if (idea.by !== member.id) throw new HttpError(403, 'Smazat ho může jen ten, kdo ho přidal.');
    couple.ideas = couple.ideas.filter((i) => i !== idea);
    for (const votes of Object.values(couple.votes)) delete votes[idea.id];
    store.save();
    return sendJson(res, 200, { couple });
  }

  // POST /api/couples/:code/plans  { memberId, ideaId, date, time?, replaces? }: propose a matched idea for a date;
  // `replaces` answers the partner's proposal with another date
  if (parts.length === 4 && parts[3] === 'plans' && req.method === 'POST') {
    const body = await readJson(req);
    const member = memberOf(couple, body.memberId);
    ensureIdeas(couple);
    const idea = matchesOf(couple).find((i) => i.id === body.ideaId);
    if (!idea) throw new HttpError(409, 'Tenhle nápad zatím nechcete oba.');
    if (typeof body.date !== 'string' || !DATE_KEY.test(body.date)) throw new HttpError(400, 'Vyber den.');
    if (body.date < dayKeyFromNow(-1)) throw new HttpError(400, 'Tenhle den už byl.');
    const time = body.time ?? null;
    if (time !== null && (!Number.isInteger(time) || time < 0 || time >= DAY_MINUTES)) throw new HttpError(400, 'Neplatný čas.');
    let replaced = null;
    if (body.replaces !== undefined) {
      replaced = couple.plans.find((p) => p.id === body.replaces);
      if (!replaced || replaced.status !== PROPOSED || replaced.by === member.id) throw new HttpError(409, 'Na tenhle návrh už odpovídat nejde.');
    }
    couple.plans = couple.plans.filter((p) => p.date >= dayKeyFromNow(-KEEP_PAST_DAYS)); // long-past plans go
    if (couple.plans.some((p) => p.ideaId === idea.id && p.date === body.date && p.status !== DECLINED && p !== replaced)) {
      throw new HttpError(409, 'Tohle už v kalendáři je.');
    }
    if (couple.plans.length >= MAX_PLANS) throw new HttpError(413, 'Plánů je už moc. Nějaké smaž.');
    if (replaced) Object.assign(replaced, { status: DECLINED, answeredAt: new Date().toISOString() });
    const plan = { id: randomUUID(), ideaId: idea.id, text: idea.text, date: body.date, time, by: member.id, status: PROPOSED, at: new Date().toISOString() };
    couple.plans.push(plan);
    store.save();
    return sendJson(res, 201, { plan, couple });
  }

  // PUT /api/couples/:code/plans/:id  { memberId, answer: 'accepted' | 'declined' }: only the one it was proposed to
  if (parts.length === 5 && parts[3] === 'plans' && req.method === 'PUT') {
    const body = await readJson(req);
    const member = memberOf(couple, body.memberId);
    ensureIdeas(couple);
    const plan = couple.plans.find((p) => p.id === parts[4]);
    if (!plan) throw new HttpError(404, 'Tenhle návrh už tu není.');
    if (plan.by === member.id) throw new HttpError(403, 'Na vlastní návrh odpovídá ten druhý.');
    if (plan.status !== PROPOSED) throw new HttpError(409, 'Na tenhle návrh už je odpověď.');
    if (body.answer !== ACCEPTED && body.answer !== DECLINED) throw new HttpError(400, 'Neplatná odpověď.');
    Object.assign(plan, { status: body.answer, answeredAt: new Date().toISOString() });
    store.save();
    return sendJson(res, 200, { plan, couple });
  }

  // DELETE /api/couples/:code/plans/:id  { memberId }: either of them can take a plan off the calendar
  if (parts.length === 5 && parts[3] === 'plans' && req.method === 'DELETE') {
    memberOf(couple, (await readJson(req)).memberId);
    ensureIdeas(couple);
    if (!couple.plans.some((p) => p.id === parts[4])) throw new HttpError(404, 'Tenhle plán už tu není.');
    couple.plans = couple.plans.filter((p) => p.id !== parts[4]);
    store.save();
    return sendJson(res, 200, { couple });
  }

  // GET /api/couples/:code/music: what the two have in common (never anyone's whole library)
  if (parts.length === 4 && parts[3] === 'music' && req.method === 'GET') {
    return sendJson(res, 200, { common: commonMusic(ctx, couple) });
  }

  // POST /api/couples/:code/members/:id/music/spotify/start  { returnTo }: where to send the browser
  if (parts.length === 8 && parts[3] === 'members' && parts[5] === 'music' && parts[6] === 'spotify' && parts[7] === 'start' && req.method === 'POST') {
    const member = memberOf(couple, parts[4]);
    if (!ctx.music.spotify) throw new HttpError(404, 'Spotify tu není zapnutý.');
    const returnTo = backAddress((await readJson(req)).returnTo, req.headers.origin);
    const { state, verifier, url: authorizeUrl } = spotifySignIn(ctx.music.spotify);
    for (const [key, p] of ctx.pending) if (Date.now() - p.at > SIGN_IN_MS || ctx.pending.size > 100) ctx.pending.delete(key);
    ctx.pending.set(state, { verifier, code: couple.code, memberId: member.id, returnTo, at: Date.now() });
    return sendJson(res, 200, { url: authorizeUrl });
  }

  // POST /api/couples/:code/members/:id/music/apple  { userToken }: read the library once with MusicKit's token
  if (parts.length === 7 && parts[3] === 'members' && parts[5] === 'music' && parts[6] === 'apple' && req.method === 'POST') {
    const member = memberOf(couple, parts[4]);
    if (!ctx.music.apple) throw new HttpError(404, 'Apple Music tu není zapnutý.');
    const { userToken } = await readJson(req);
    if (typeof userToken !== 'string' || !userToken || userToken.length > 4096) throw new HttpError(400, 'Chybí přístup k Apple Music.');
    try {
      saveLibrary(ctx, couple, member.id, 'apple', await appleLibrary(ctx.music.apple, userToken));
    } catch (err) {
      if (!(err instanceof MusicError)) throw err;
      throw new HttpError(err.kind === 'access' ? 403 : 502, err.kind === 'access' ? 'Apple Music nepovolil přístup ke knihovně.' : err.message);
    }
    return sendJson(res, 200, { couple });
  }

  // DELETE /api/couples/:code/members/:id/music/:service: forget that service's songs
  if (parts.length === 7 && parts[3] === 'members' && parts[5] === 'music' && req.method === 'DELETE') {
    const member = memberOf(couple, parts[4]);
    if (!SERVICES.includes(parts[6])) throw new HttpError(404, 'Nenalezeno.');
    delete ctx.store.data.music[couple.code]?.[member.id]?.[parts[6]];
    if (couple.musicStatus?.[member.id]) delete couple.musicStatus[member.id][parts[6]];
    store.save();
    return sendJson(res, 200, { couple });
  }

  // PUT /api/couples/:code/members/:id/votes/:ideaId  { vote: 'yes' | 'no' | null }
  if (parts.length === 7 && parts[3] === 'members' && parts[5] === 'votes' && req.method === 'PUT') {
    const member = memberOf(couple, parts[4]);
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

// ---------------------------------------------------------------- music

const SIGN_IN_MS = 15 * 60_000; // how long a started Spotify sign-in can come back

/** GET /api/music/... : what is switched on, Apple's developer token, Spotify's way back. */
async function handleMusic(req, res, url, parts, ctx) {
  const { music } = ctx;
  if (parts.length === 3 && parts[2] === 'config' && req.method === 'GET') {
    return sendJson(res, 200, { spotify: Boolean(music.spotify), apple: Boolean(music.apple) });
  }
  if (parts.length === 4 && parts[2] === 'apple' && parts[3] === 'token' && req.method === 'GET') {
    if (!music.apple) throw new HttpError(404, 'Apple Music tu není zapnutý.');
    return sendJson(res, 200, { token: appleDeveloperToken(music.apple) });
  }
  if (parts.length === 4 && parts[2] === 'spotify' && parts[3] === 'callback' && req.method === 'GET') {
    return spotifyCallback(res, url, ctx);
  }
  throw new HttpError(404, 'Nenalezeno.');
}

/** Spotify sends the browser back here; read the library, forget the token, return to the couple page. */
async function spotifyCallback(res, url, ctx) {
  const state = url.searchParams.get('state') ?? '';
  const pending = ctx.pending.get(state);
  ctx.pending.delete(state);
  if (!pending || Date.now() - pending.at > SIGN_IN_MS || !ctx.music.spotify) {
    return sendPage(res, 400, 'Tohle přihlášení vypršelo. Vrať se do aplikace a zkus to znovu.');
  }
  const back = (result) => redirect(res, `${pending.returnTo}#/p/${pending.code}/hudba/${result}`);
  if (url.searchParams.get('error')) return back(url.searchParams.get('error') === 'access_denied' ? 'zruseno' : 'chyba');
  const couple = Object.hasOwn(ctx.store.data.couples, pending.code) ? ctx.store.data.couples[pending.code] : null;
  if (!couple?.members.some((m) => m.id === pending.memberId)) return back('chyba');
  try {
    const token = await spotifyToken(ctx.music.spotify, url.searchParams.get('code') ?? '', pending.verifier);
    saveLibrary(ctx, couple, pending.memberId, 'spotify', await spotifyLibrary(ctx.music.spotify, token));
    return back('ok');
  } catch (err) {
    if (!(err instanceof MusicError)) console.error(err);
    return back(err.kind === 'access' ? 'pristup' : 'chyba');
  }
}

/** Only back to the page that started the sign-in (same origin), never anywhere else. */
function backAddress(value, origin) {
  let target;
  try {
    target = new URL(String(value));
  } catch {
    throw new HttpError(400, 'Neplatná adresa.');
  }
  if (!/^https?:$/.test(target.protocol) || !origin || target.origin !== origin) throw new HttpError(400, 'Neplatná adresa.');
  return target.origin + target.pathname;
}

function saveLibrary(ctx, couple, memberId, service, library) {
  const at = new Date().toISOString();
  const forCouple = (ctx.store.data.music[couple.code] ??= {});
  (forCouple[memberId] ??= {})[service] = { at, ...library };
  couple.musicStatus ??= {};
  (couple.musicStatus[memberId] ??= {})[service] = { at, tracks: library.tracks.length };
  ctx.store.save();
}

const MAX_SHOWN = { tracks: 200, artists: 60 };

function commonMusic(ctx, couple) {
  if (couple.members.length < 2) return null;
  const [a, b] = couple.members;
  const libraryOf = (m) => {
    const saved = ctx.store.data.music[couple.code]?.[m.id] ?? {};
    return SERVICES.some((s) => saved[s]) ? mergeLibraries(SERVICES.map((s) => saved[s])) : null;
  };
  const [libA, libB] = [libraryOf(a), libraryOf(b)];
  if (!libA || !libB) return null;
  const found = compareMusic(libA, libB);
  const who = (topA, topB) => [...(topA ? [a.id] : []), ...(topB ? [b.id] : [])];
  return {
    score: found.score,
    trackCount: found.tracks.length,
    artistCount: found.artists.length,
    tracks: found.tracks.slice(0, MAX_SHOWN.tracks).map((t) => ({
      title: t.title,
      artist: t.artist,
      urls: { [a.id]: t.urlA, [b.id]: t.urlB },
      topFor: who(t.topA, t.topB),
    })),
    artists: found.artists.slice(0, MAX_SHOWN.artists).map((x) => ({ name: x.name, topFor: who(x.topA, x.topB), songs: x.songs })),
  };
}

function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...(res.securityHeaders ?? SECURITY_HEADERS) });
  res.end();
}

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function sendPage(res, status, message) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...(res.securityHeaders ?? SECURITY_HEADERS) });
  res.end(`<!doctype html><html lang="cs"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Kebábkův date picker</title><link rel="stylesheet" href="/styles.css"><main class="app"><section class="card stack"><p>${escapeHtml(message)}</p><p><a href="/">Zpět do aplikace</a></p></section></main></html>`);
}

function memberOf(couple, id) {
  const member = couple.members.find((m) => m.id === id);
  if (!member) throw new HttpError(404, 'Tahle osoba v páru není.');
  return member;
}

/** Couples made before ideas existed get them on first use. */
function ensureIdeas(couple) {
  couple.ideas ??= [];
  couple.votes ??= {};
  couple.plans ??= [];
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
    throw new HttpError(409, 'Tohle jméno už v páru je. Zkus třeba přidat iniciálu.');
  }
  const member = { id: randomUUID(), name, joinedAt: new Date().toISOString() };
  couple.members.push(member);
  couple.schedules[member.id] = { weekly: [], days: {}, weeklySet: false, curfew: { weekday: null, weekend: null } };
  return member;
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

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Požadavek je moc velký.');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (!isPlainObject(body)) throw new Error('not an object');
    return body;
  } catch {
    throw new HttpError(400, 'Neplatná data.');
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(res.securityHeaders ?? SECURITY_HEADERS) });
  res.end(JSON.stringify(body));
}

async function serveStatic(req, res, pathname) {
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
  res.writeHead(200, {
    'Content-Type': CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream',
    'Cache-Control': 'no-cache',
    ...(res.securityHeaders ?? SECURITY_HEADERS),
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}
