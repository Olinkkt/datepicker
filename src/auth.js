// Accounts: a username and password each, hashed with scrypt. Logging in starts a session: a random id in an
// HttpOnly cookie, stored only as a hash, so logging out ends it for good. Signing up needs the invite code
// (INVITE_CODE), so only friends who know it get in.
import { readFileSync } from 'node:fs';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);

export const SESSION_COOKIE = 'kdp_session';
const SESSION_DAYS = 180;
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_FAILS = 10;
const USERNAME = /^[a-z0-9._-]{3,32}$/;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 200;
const MAX_NAME = 40;
// the install files (manifest, home screen icons, service worker) hold only the name and the heart the login page
// shows anyway; phones fetch some of them without the cookie, so they go out to anyone
const PUBLIC_FILES = /^\/(manifest\.webmanifest|sw\.js|icons\/[\w-]+\.png)$/;
const CALENDAR_FILE = /^\/api\/couples\/[A-Za-z0-9]+\/(plans\/[\w-]+\/)?calendar\.ics$/;

/**
 * The login page is the only thing anyone gets without an account, and it is one self-contained response:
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

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 32);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function checkPassword(password, stored) {
  const [kind, salt, hash] = String(stored).split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const given = await scryptAsync(password, Buffer.from(salt, 'base64'), 32);
  return timingSafeEqual(given, Buffer.from(hash, 'base64'));
}

// an unknown username still costs one scrypt, so the answer time doesn't tell which usernames exist
const DUMMY_HASH = await hashPassword(randomBytes(16).toString('hex'));

const sessionHash = (value) => createHash('sha256').update(value).digest('base64url');
const digest = (value) => createHash('sha256').update(String(value)).digest();

function cleanName(value) {
  const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!name) return { error: 'Napiš prosím své jméno.' };
  if (name.length > MAX_NAME) return { error: `Jméno může mít nejvýš ${MAX_NAME} znaků.` };
  if (/[\u0000-\u001f\u007f]/.test(name)) return { error: 'Jméno obsahuje nepovolené znaky.' };
  return { name };
}

/**
 * Returns a handler that answers the request itself (true: the login page, an account endpoint, a refusal) or lets
 * it through (false), with `req.user` set and `req.memberships` (code -> memberId of the account's couples and
 * groups) filled in.
 *
 * `inviteCode`: what signing up asks for; null leaves signing up open (tests, or ALLOW_OPEN_SIGNUP=1).
 * `helpers`: { HttpError, sendJson, readForm, isHttps, clientIp, createLimiter } from app.js.
 */
export function createAuth(store, { inviteCode = null, trustProxy = false }, helpers) {
  const { HttpError, sendJson, readForm, isHttps, clientIp, createLimiter, parseCookies, spacesOf, claim } = helpers;
  const fails = createLimiter(LOGIN_MAX_FAILS, LOGIN_WINDOW_MS);

  const cookie = (req, value, maxAge) =>
    `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(req, trustProxy) ? '; Secure' : ''}`;
  const sessionOf = (req) => parseCookies(req.headers.cookie)[SESSION_COOKIE] ?? '';

  function startSession(req, res, user, status) {
    const value = randomBytes(32).toString('base64url');
    store.sessions.add(sessionHash(value), user.id, Date.now() + SESSION_DAYS * 86_400_000);
    sendJson(res, status, { user: publicUser(user) }, { 'Set-Cookie': cookie(req, value, SESSION_DAYS * 86_400) });
  }

  /** The try counts before anything is checked, so many guesses sent at once can't all slip past the limit. */
  function countTry(req) {
    const ip = clientIp(req, trustProxy);
    if (!fails(ip)) throw new HttpError(429, 'Moc pokusů. Zkus to znovu za čtvrt hodiny.');
    return ip;
  }

  async function register(req, res) {
    const ip = countTry(req);
    const body = await readForm(req);
    if (inviteCode !== null && (typeof body.invite !== 'string' || !timingSafeEqual(digest(body.invite.trim()), digest(inviteCode)))) {
      throw new HttpError(403, 'Tenhle kód pozvánky nesedí.');
    }
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    if (!USERNAME.test(username)) throw new HttpError(400, 'Přihlašovací jméno: 3 až 32 znaků, jen písmena bez diakritiky, čísla, tečka, pomlčka.');
    const { name, error } = cleanName(body.name);
    if (error) throw new HttpError(400, error);
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < MIN_PASSWORD) throw new HttpError(400, `Heslo musí mít aspoň ${MIN_PASSWORD} znaků.`);
    if (password.length > MAX_PASSWORD) throw new HttpError(400, 'Heslo je moc dlouhé.');
    if (store.users.byUsername(username)) throw new HttpError(409, 'Tohle přihlašovací jméno už někdo má.');
    const user = { id: randomUUID(), username, name, passwordHash: await hashPassword(password) };
    try {
      store.users.add(user);
    } catch {
      throw new HttpError(409, 'Tohle přihlašovací jméno už někdo má.'); // taken meanwhile
    }
    fails.reset(ip);
    startSession(req, res, user, 201);
  }

  async function login(req, res) {
    const ip = countTry(req);
    const body = await readForm(req);
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password.slice(0, MAX_PASSWORD) : '';
    const user = username ? store.users.byUsername(username) : null;
    const ok = await checkPassword(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) throw new HttpError(401, 'Špatné jméno nebo heslo.');
    fails.reset(ip);
    startSession(req, res, user, 200);
  }

  return async (req, res, url) => {
    const { pathname } = url;
    const post = req.method === 'POST';
    if (post && pathname === '/api/register') return register(req, res).then(() => true);
    if (post && pathname === '/api/login') return login(req, res).then(() => true);
    if (post && (pathname === '/api/logout' || pathname === '/logout')) {
      const value = sessionOf(req);
      if (value) store.sessions.remove(sessionHash(value));
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie(req, '', 0) });
      return true;
    }

    const value = sessionOf(req);
    const userId = value ? store.sessions.userOf(sessionHash(value)) : null;
    const user = userId ? store.users.byId(userId) : null;
    if (user) {
      req.user = user;
      req.memberships = new Map(store.memberships.of(user.id).map((m) => [m.code, m.memberId]));
      if (pathname === '/api/me' && req.method === 'GET') {
        sendJson(res, 200, { user: publicUser(user), spaces: spacesOf(req) });
        return true;
      }
      // POST /api/me/claim  { claims: [{ code, memberId, key }] }: people from before accounts bring the keys their
      // browser kept, and become those people in their account
      if (pathname === '/api/me/claim' && post) {
        const body = await readForm(req);
        const claims = Array.isArray(body.claims) ? body.claims.slice(0, 50) : [];
        const claimed = claims.filter((c) => claim(req, c));
        sendJson(res, 200, { claimed: claimed.length, spaces: spacesOf(req) });
        return true;
      }
      return false;
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && PUBLIC_FILES.test(pathname)) return false;
    // a calendar file link signed for a few minutes (app.js checks the signature): the phone's calendar opens it
    // on its own, without the cookie
    if (req.method === 'GET' && CALENDAR_FILE.test(pathname) && url.searchParams.has('sig')) return false;
    // not signed in: nothing of the app goes out. Data requests get a bare 401, any other address the login page
    // (the same page whatever was asked for, so nothing tells which files exist; the address, like /p/CODE, stays)
    const reading = req.method === 'GET' || req.method === 'HEAD';
    if (pathname.startsWith('/api/') || !reading) throw new HttpError(401, 'Nejdřív se přihlas.');
    sendLoginPage(req, res);
    return true;
  };
}

function publicUser(user) {
  return { id: user.id, username: user.username, name: user.name };
}
