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

test('the login page loads nothing else: inline style and script, allowed by their exact hashes', async () => {
  const page = await request('/');
  // no other file, font or site: the only addresses in it are the inline icon and the form's own /login
  const refs = [...page.text.matchAll(/(?:src|href|action)="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(refs.every((ref) => ref === '/login' || ref.startsWith('data:')), refs.join(' '));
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

test('a plain form post works too, and HTTPS gets a Secure cookie', async () => {
  const form = await request('/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-Proto': 'https' }, body: `password=${encodeURIComponent(PASSWORD)}` });
  assert.equal(form.status, 303);
  assert.equal(form.location, '/');
  assert.match(form.cookie, /; Secure$/);
});

test('guessing is cut off after 10 wrong tries', async () => {
  // (a successful login earlier in this file reset the count for this address)
  for (let i = 0; i < 10; i++) assert.equal((await login(`guess-${i}`)).status, 401);
  const blocked = await login(PASSWORD);
  assert.equal(blocked.status, 429, 'even the right password waits');
  assert.match(blocked.text, /Moc pokusů/);
});
