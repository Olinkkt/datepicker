import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createApp, createStore } from '../src/app.js';

const PASSWORD = 'test-heslo-123'; // a made-up one; the real password lives only in .env
let server;
let base;

before(async () => {
  server = http.createServer(createApp(await createStore(null), { password: PASSWORD }));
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
const login = (password, headers = {}) =>
  request('/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers }, body: JSON.stringify({ password }) });

test('without the password nothing but the one login page goes out', async () => {
  const login = await request('/');
  assert.equal(login.status, 200);
  assert.match(login.text, /id="login"/);
  // every address, files included, answers with exactly that page: no app code, styles, icons or data
  for (const path of ['/index.html', '/app.js', '/planner.js', '/ideas.js', '/styles.css', '/favicon.svg', '/login.js', '/login.html', '/login-page.html', '/anything']) {
    const page = await request(path);
    assert.equal(page.text, login.text, path);
  }
  for (const [path, method] of [['/api/couples', 'POST'], ['/api/couples/ABCD2345', 'GET'], ['/api/auth', 'GET'], ['/api/couples/ABCD2345/calendar.ics', 'GET']]) {
    const res = await request(path, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'POST' ? '{"name":"Anna"}' : undefined });
    assert.equal(res.status, 401, path);
    assert.deepEqual(Object.keys(JSON.parse(res.text)), ['error'], path);
  }
});

test('the install files go out without the password, and nothing next to them does', async () => {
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
  // no other file, font or site: the only addresses in it are the inline icon, the form's own /login and the
  // install files (manifest, home screen icon) that go out without the password
  const refs = [...page.text.matchAll(/(?:src|href|action)="([^"]*)"/g)].map((m) => m[1]);
  const install = ['/manifest.webmanifest', '/icons/apple-touch-icon.png'];
  assert.ok(refs.every((ref) => ref === '/login' || install.includes(ref) || ref.startsWith('data:')), refs.join(' '));
  assert.doesNotMatch(page.text, /fonts\.googleapis|<link rel="stylesheet"|<script [^>]*src=/);
  // what the browser hashes: line endings normalised to LF (a Windows checkout has CRLF in the file)
  assert.ok(!page.text.includes('\r'), 'served with LF line endings, so the hashes below are what the browser computes');
  const hash = (tag) => `'sha256-${createHash('sha256').update(page.text.replace(/\r\n?/g, '\n').match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))[1]).digest('base64')}'`;
  assert.match(page.csp, /^default-src 'none'/);
  assert.ok(page.csp.includes(`style-src ${hash('style')}`));
  assert.ok(page.csp.includes(`script-src ${hash('script')}`));
  assert.doesNotMatch(page.csp, /unsafe-inline|'self'; script|https:/);
});

test('the right password opens everything; the cookie is not the password', async () => {
  const wrong = await login('nope');
  assert.equal(wrong.status, 401);
  assert.equal(wrong.cookie, null);

  const ok = await login(PASSWORD);
  assert.equal(ok.status, 200);
  assert.match(ok.cookie, /^kdp_session=[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+$/);
  assert.ok(!ok.cookie.includes(PASSWORD));
  const cookie = ok.cookie.split(';')[0];

  const page = await request('/', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.text, /app\.js/);
  const created = await request('/api/couples', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{"name":"Anna"}' });
  assert.equal(created.status, 201);
  assert.deepEqual(JSON.parse((await request('/api/auth', { headers: { Cookie: cookie } })).text), { protected: true });
  assert.equal((await request('/styles.css', { headers: { Cookie: cookie } })).status, 200, 'after the password, the app files come');

  assert.match((await request('/', { headers: { Cookie: 'kdp_session=forged' } })).text, /id="login"/);
  const out = await request('/logout', { method: 'POST', headers: { Cookie: cookie } });
  assert.equal(out.status, 303);
  assert.match(out.cookie, /Max-Age=0/);
});

test('a plain form post works too; X-Forwarded-Proto counts only behind a trusted proxy', async () => {
  const form = await request('/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-Proto': 'https' }, body: `password=${encodeURIComponent(PASSWORD)}` });
  assert.equal(form.status, 303);
  assert.equal(form.location, '/');
  assert.doesNotMatch(form.cookie, /Secure/, 'anyone can send that header');

  await withServer({ password: PASSWORD, trustProxy: true }, async (other) => {
    const res = await fetch(`${other}/login`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-Proto': 'https' }, body: `password=${PASSWORD}` });
    assert.match(res.headers.get('set-cookie'), /; Secure$/);
    assert.match(res.headers.get('strict-transport-security'), /^max-age=\d+$/);
  });
});

test('every login is its own session; logging out ends it on the server', async () => {
  const one = (await login(PASSWORD)).cookie.split(';')[0];
  const two = (await login(PASSWORD)).cookie.split(';')[0];
  assert.notEqual(one, two);
  await request('/logout', { method: 'POST', headers: { Cookie: one } });
  assert.equal((await request('/api/auth', { headers: { Cookie: one } })).status, 401, 'a copied cookie stops working');
  assert.equal((await request('/api/auth', { headers: { Cookie: two } })).status, 200, 'other logins stay');
});

test('a new password ends every session; the same one keeps them across restarts', async () => {
  const store = await createStore(null);
  let cookie;
  await withServer({ password: 'stare-heslo', store }, async (url) => {
    const res = await fetch(`${url}/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: '{"password":"stare-heslo"}' });
    cookie = res.headers.get('set-cookie').split(';')[0];
  });
  assert.ok(!JSON.stringify(store.data).includes('stare-heslo'), 'the password is not stored');
  await withServer({ password: 'stare-heslo', store }, async (url) => {
    assert.equal((await fetch(`${url}/api/auth`, { headers: { Cookie: cookie } })).status, 200);
  });
  await withServer({ password: 'nove-heslo', store }, async (url) => {
    assert.equal((await fetch(`${url}/api/auth`, { headers: { Cookie: cookie } })).status, 401);
  });
});

test('guesses sent all at once still stop at 10', async () => {
  await withServer({ password: PASSWORD }, async (url) => {
    const guess = (i) => fetch(`${url}/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ password: `guess-${i}` }) });
    const statuses = (await Promise.all(Array.from({ length: 30 }, (_, i) => guess(i)))).map((r) => r.status);
    assert.equal(statuses.filter((s) => s === 401).length, 10);
    assert.equal(statuses.filter((s) => s === 429).length, 20);
  });
});

test('behind a trusted proxy each visitor is limited on their own', async () => {
  await withServer({ password: PASSWORD, trustProxy: true }, async (url) => {
    const guess = (ip) => fetch(`${url}/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Forwarded-For': ip }, body: '{"password":"nope"}' });
    for (let i = 0; i < 10; i++) await guess('203.0.113.7');
    assert.equal((await guess('203.0.113.7')).status, 429);
    assert.equal((await guess('198.51.100.2')).status, 401, 'someone else can still try');
  });
});

test('guessing is cut off after 10 wrong tries', async () => {
  // (a successful login earlier in this file reset the count for this address)
  for (let i = 0; i < 10; i++) assert.equal((await login(`guess-${i}`)).status, 401);
  const blocked = await login(PASSWORD);
  assert.equal(blocked.status, 429, 'even the right password waits');
  assert.match(blocked.text, /Moc pokusů/);
});
