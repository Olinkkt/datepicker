import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createApp, createStore } from '../src/app.js';

const INVITE = 'test-pozvanka-123'; // a made-up one; the real invite code lives only in .env
const PASSWORD = 'moje-heslo-123';
let server;
let base;

before(async () => {
  server = http.createServer(createApp(await createStore(null), { inviteCode: INVITE }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

/** A second app for one test, with its own settings (and its own login limit). */
async function withServer({ store, ...options }, run) {
  const other = http.createServer(createApp(store ?? (await createStore(null)), options));
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${other.address().port}`);
  } finally {
    other.close();
  }
}

const request = async (path, { method = 'GET', body, headers = {} } = {}) => {
  const res = await fetch(base + path, { method, redirect: 'manual', headers, body });
  return { status: res.status, text: await res.text(), cookie: res.headers.get('set-cookie'), location: res.headers.get('location'), csp: res.headers.get('content-security-policy') };
};
const post = (path, body, headers = {}) =>
  request(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
let users = 0;
const register = (extra = {}, headers = {}) => post('/api/register', { username: `anna${++users}`, name: 'Anna', password: PASSWORD, invite: INVITE, ...extra }, headers);
const login = (username, password, headers = {}) => post('/api/login', { username, password }, headers);

test('without an account nothing but the one login page goes out', async () => {
  const login = await request('/');
  assert.equal(login.status, 200);
  assert.match(login.text, /id="login"/);
  // every address, files included, answers with exactly that page: no app code, styles, icons or data
  for (const path of ['/index.html', '/app.js', '/planner.js', '/ideas.js', '/styles.css', '/favicon.svg', '/login.js', '/login.html', '/login-page.html', '/anything']) {
    const page = await request(path);
    assert.equal(page.text, login.text, path);
  }
  for (const [path, method] of [['/api/couples', 'POST'], ['/api/couples/ABCD2345', 'GET'], ['/api/me', 'GET'], ['/api/couples/ABCD2345/calendar.ics', 'GET']]) {
    const res = await request(path, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'POST' ? '{"name":"Anna"}' : undefined });
    assert.equal(res.status, 401, path);
    assert.deepEqual(Object.keys(JSON.parse(res.text)), ['error'], path);
  }
});

test('the install files go out without an account, and nothing next to them does', async () => {
  const types = { '/manifest.webmanifest': /manifest\+json/, '/sw.js': /javascript/, '/icons/icon-192.png': /image\/png/, '/icons/apple-touch-icon.png': /image\/png/ };
  for (const [path, type] of Object.entries(types)) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type'), type, path);
  }
  const login = await request('/');
  for (const path of ['/icons/', '/icons/../app.js', '/icons/x.svg', '/manifest.json', '/sw.js.map']) {
    assert.equal((await request(path)).text, login.text, path);
  }
});

test('the login page loads nothing else: inline style and script, allowed by their exact hashes', async () => {
  const page = await request('/');
  // no other file, font or site: the only addresses in it are the inline icon and the install files (manifest,
  // home screen icon) that go out without an account
  const refs = [...page.text.matchAll(/(?:src|href|action)="([^"]*)"/g)].map((m) => m[1]);
  const install = ['/manifest.webmanifest', '/icons/apple-touch-icon.png'];
  assert.ok(refs.every((ref) => install.includes(ref) || ref.startsWith('data:')), refs.join(' '));
  assert.doesNotMatch(page.text, /fonts\.googleapis|<link rel="stylesheet"|<script [^>]*src=/);
  // what the browser hashes: line endings normalised to LF (a Windows checkout has CRLF in the file)
  assert.ok(!page.text.includes('\r'), 'served with LF line endings, so the hashes below are what the browser computes');
  const hash = (tag) => `'sha256-${createHash('sha256').update(page.text.replace(/\r\n?/g, '\n').match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))[1]).digest('base64')}'`;
  assert.match(page.csp, /^default-src 'none'/);
  assert.ok(page.csp.includes(`style-src ${hash('style')}`));
  assert.ok(page.csp.includes(`script-src ${hash('script')}`));
  assert.doesNotMatch(page.csp, /unsafe-inline|'self'; script|https:/);
});

test('signing up needs the invite code; the session opens everything; the cookie is not the password', async () => {
  assert.equal((await register({ invite: 'nope' })).status, 403);
  assert.equal((await register({ invite: undefined })).status, 403);
  const ok = await register();
  assert.equal(ok.status, 201);
  assert.match(ok.cookie, /^kdp_session=[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+$/);
  assert.ok(!ok.cookie.includes(PASSWORD));
  const cookie = ok.cookie.split(';')[0];

  const page = await request('/', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.text, /app\.js/);
  const me = JSON.parse((await request('/api/me', { headers: { Cookie: cookie } })).text);
  assert.deepEqual([me.user.name, me.user.username, me.spaces], ['Anna', `anna${users}`, []]);
  assert.equal((await post('/api/couples', {}, { Cookie: cookie })).status, 201, 'the name comes from the account');
  assert.equal(JSON.parse((await request('/api/me', { headers: { Cookie: cookie } })).text).spaces.length, 1);
  assert.equal((await request('/styles.css', { headers: { Cookie: cookie } })).status, 200, 'signed in, the app files come');

  assert.match((await request('/', { headers: { Cookie: 'kdp_session=forged' } })).text, /id="login"/);
  const out = await post('/api/logout', {}, { Cookie: cookie });
  assert.equal(out.status, 200);
  assert.match(out.cookie, /Max-Age=0/);
  assert.equal((await request('/api/me', { headers: { Cookie: cookie } })).status, 401, 'logging out ends it on the server');
});

test('usernames are checked and unique, whatever the case', async () => {
  for (const bad of [{ username: 'ab' }, { username: 'žofie' }, { username: 'a b c' }, { name: ' ' }, { password: 'kratke' }]) {
    assert.equal((await register(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await register({ username: 'Petra.N' })).status, 201);
  assert.equal((await register({ username: 'petra.n' })).status, 409);
  assert.equal((await login('PETRA.N', PASSWORD)).status, 200, 'logging in ignores case too');
});

test('every login is its own session; sessions and accounts survive a restart; no password is stored', async () => {
  const store = await createStore(null);
  let one;
  await withServer({ store }, async (url) => {
    const res = await fetch(`${url}/api/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'eva', name: 'Eva', password: PASSWORD }) });
    one = res.headers.get('set-cookie').split(';')[0];
  });
  const dump = JSON.stringify(store.db.prepare('SELECT * FROM users').all()) + JSON.stringify(store.db.prepare('SELECT * FROM sessions').all());
  assert.ok(!dump.includes(PASSWORD) && !dump.includes(one.split('=')[1]), 'only hashes are stored');
  await withServer({ store }, async (url) => {
    assert.equal((await fetch(`${url}/api/me`, { headers: { Cookie: one } })).status, 200);
    const res = await fetch(`${url}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'eva', password: PASSWORD }) });
    const two = res.headers.get('set-cookie').split(';')[0];
    assert.notEqual(one, two);
    await fetch(`${url}/api/logout`, { method: 'POST', headers: { Cookie: one } });
    assert.equal((await fetch(`${url}/api/me`, { headers: { Cookie: one } })).status, 401, 'a copied cookie stops working');
    assert.equal((await fetch(`${url}/api/me`, { headers: { Cookie: two } })).status, 200, 'other logins stay');
  });
});

test('X-Forwarded-Proto counts only behind a trusted proxy', async () => {
  const plain = await register({}, { 'X-Forwarded-Proto': 'https' });
  assert.doesNotMatch(plain.cookie, /Secure/, 'anyone can send that header');
  await withServer({ trustProxy: true }, async (other) => {
    const res = await fetch(`${other}/api/register`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' }, body: JSON.stringify({ username: 'petr', name: 'Petr', password: PASSWORD }) });
    assert.match(res.headers.get('set-cookie'), /; Secure$/);
    assert.match(res.headers.get('strict-transport-security'), /^max-age=\d+$/);
  });
});

test('guesses sent all at once still stop at 10', async () => {
  await withServer({}, async (url) => {
    const guess = (i) => fetch(`${url}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'anna', password: `guess-${i}` }) });
    const statuses = (await Promise.all(Array.from({ length: 30 }, (_, i) => guess(i)))).map((r) => r.status);
    assert.equal(statuses.filter((s) => s === 401).length, 10);
    assert.equal(statuses.filter((s) => s === 429).length, 20);
  });
});

test('wrong invite codes count as guesses too', async () => {
  await withServer({ inviteCode: INVITE }, async (url) => {
    const guess = (i) => fetch(`${url}/api/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: `x${i}xx`, name: 'X', password: PASSWORD, invite: `guess-${i}` }) });
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await guess(i)).status);
    assert.deepEqual([statuses.filter((s) => s === 403).length, statuses.at(-1)], [10, 429]);
  });
});

test('behind a trusted proxy each visitor is limited on their own', async () => {
  await withServer({ trustProxy: true }, async (url) => {
    const guess = (ip) => fetch(`${url}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: '{"username":"anna","password":"nope"}' });
    for (let i = 0; i < 10; i++) await guess('203.0.113.7');
    assert.equal((await guess('203.0.113.7')).status, 429);
    assert.equal((await guess('198.51.100.2')).status, 401, 'someone else can still try');
  });
});

test('guessing is cut off after 10 wrong tries', async () => {
  // (a successful login earlier in this file reset the count for this address)
  assert.equal((await register({ username: 'zuzana' })).status, 201);
  for (let i = 0; i < 10; i++) assert.equal((await login('zuzana', `guess-${i}`)).status, 401);
  const blocked = await login('zuzana', PASSWORD);
  assert.equal(blocked.status, 429, 'even the right password waits');
  assert.match(blocked.text, /Moc pokusů/);
});
