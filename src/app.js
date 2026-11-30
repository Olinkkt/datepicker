import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomInt, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
const CODE_LENGTH = 8;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_ENTRIES = 6000;
const MAX_NAME = 40;
const MAX_NOTE = 140;
const KEEP_PAST_DAYS = 30;

const SLOT_KEY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3])$/;
const WEEKLY_KEY = /^[0-6]T([01]\d|2[0-3])$/;
const NOTE_KEY = /^(\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])|w[0-6])$/;
const SLOT_STATES = new Set(['busy', 'maybe', 'free']);
const WEEKLY_STATES = new Set(['busy', 'maybe']);

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

// The landing page (built with the taste-skill kit) needs Google Fonts, inline style attributes and
// two tiny inline scripts in <head>; those are allowed by hash only. test/app.test.js checks that every
// inline script in public/*.html has its hash here.
export const INLINE_SCRIPT_HASHES = [
  "'sha256-tLacyvDXM7iOBdrKicHZHGDOpIjXw5dTwO25l/lTFaI='", // hero entrance: html.m-enter
  "'sha256-1bYHHe3SE5ji7T/2HhIPPaOd3hoICy83QpaTDL+iRYk='", // moments guard: html.mo-js
];

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': [
    "default-src 'self'",
    `script-src 'self' ${INLINE_SCRIPT_HASHES.join(' ')}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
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
  if (file) {
    try {
      data = JSON.parse(await readFile(file, 'utf8'));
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

export function createApp(store) {
  return async function handle(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url, store);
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

async function handleApi(req, res, url, store) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', 'couples', code, 'members', id, 'schedule']
  const { couples } = store.data;
  if (parts[1] !== 'couples') throw new HttpError(404, 'Nenalezeno.');

  // POST /api/couples  { name }
  if (parts.length === 2) {
    if (req.method !== 'POST') throw new HttpError(405, 'Tahle metoda tu není povolená.');
    const body = await readJson(req);
    const couple = { code: newCode(couples), createdAt: new Date().toISOString(), members: [], schedules: {} };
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

  throw new HttpError(404, 'Nenalezeno.');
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
  couple.schedules[member.id] = { slots: {}, weekly: {}, notes: {} };
  return member;
}

function validateSchedule(body) {
  if (!isPlainObject(body)) throw new HttpError(400, 'Neplatný rozvrh.');
  const cutoff = new Date(Date.now() - KEEP_PAST_DAYS * 86_400_000).toISOString().slice(0, 10);
  const schedule = { slots: {}, weekly: {}, notes: {} };
  let entries = 0;

  for (const [field, keyPattern, isValid] of [
    ['slots', SLOT_KEY, (v) => SLOT_STATES.has(v)],
    ['weekly', WEEKLY_KEY, (v) => WEEKLY_STATES.has(v)],
    ['notes', NOTE_KEY, (v) => typeof v === 'string' && v.length <= MAX_NOTE],
  ]) {
    const value = body[field] ?? {};
    if (!isPlainObject(value)) throw new HttpError(400, 'Neplatný rozvrh.');
    for (const [key, v] of Object.entries(value)) {
      if (!keyPattern.test(key) || !isValid(v)) throw new HttpError(400, 'Neplatný rozvrh.');
      if (++entries > MAX_ENTRIES) throw new HttpError(413, 'Rozvrh je moc velký.');
      const isDated = field === 'slots' || (field === 'notes' && !key.startsWith('w'));
      if (isDated && key.slice(0, 10) < cutoff) continue; // drop entries for long-past dates
      if (field === 'notes') {
        const note = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
        if (note) schedule.notes[key] = note;
      } else {
        schedule[field][key] = v;
      }
    }
  }
  return schedule;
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
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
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
    ...SECURITY_HEADERS,
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}
