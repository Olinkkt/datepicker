import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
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
  return { status: res.status, text: await res.text(), cookie: res.headers.get('set-cookie'), location: res.headers.get('location') };
};
const login = (password, headers = {}) =>
  request('/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers }, body: JSON.stringify({ password }) });

test('without the password only the login page and what it needs are served', async () => {
  for (const path of ['/', '/index.html', '/anything']) {
    const page = await request(path);
    assert.equal(page.status, 200, path);
    assert.match(page.text, /id="login"/, path);
    assert.doesNotMatch(page.text, /app\.js/, path);
  }
  assert.match((await request('/app.js')).text, /id="login"/, 'the app code is not handed out, only the login page');
  assert.equal((await request('/api/couples', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"name":"Anna"}' })).status, 401);
  assert.equal((await request('/api/couples/ABCD2345')).status, 401);
  for (const path of ['/styles.css', '/login.js', '/favicon.svg']) assert.equal((await request(path)).status, 200, path);
  assert.deepEqual(JSON.parse((await request('/api/auth')).text), { protected: true, signedIn: false });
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
  assert.deepEqual(JSON.parse((await request('/api/auth', { headers: { Cookie: cookie } })).text), { protected: true, signedIn: true });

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
