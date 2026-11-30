import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createApp, createStore } from '../src/app.js';

let server;
let base;

before(async () => {
  server = http.createServer(createApp(await createStore(null)));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const api = (path, method = 'GET', body) =>
  fetch(base + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });

async function createCouple(name = 'Anna') {
  const res = await api('/api/couples', 'POST', { name });
  assert.equal(res.status, 201);
  return res.json();
}

test('create a couple, join it, and refuse a third person', async () => {
  const { couple, memberId } = await createCouple();
  assert.match(couple.code, /^[A-Z2-9]{8}$/);
  assert.equal(couple.members[0].id, memberId);

  const joined = await api(`/api/couples/${couple.code.toLowerCase()}/members`, 'POST', { name: '  Tomáš ' });
  assert.equal(joined.status, 201);
  assert.equal((await joined.json()).couple.members[1].name, 'Tomáš');

  const third = await api(`/api/couples/${couple.code}/members`, 'POST', { name: 'Petra' });
  assert.equal(third.status, 409);
});

test('names are required, limited and unique within a couple', async () => {
  assert.equal((await api('/api/couples', 'POST', { name: '   ' })).status, 400);
  assert.equal((await api('/api/couples', 'POST', { name: 'x'.repeat(41) })).status, 400);
  const { couple } = await createCouple('Eva');
  assert.equal((await api(`/api/couples/${couple.code}/members`, 'POST', { name: 'eva' })).status, 409);
});

test('save and read back a schedule', async () => {
  const { couple, memberId } = await createCouple();
  const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const schedule = {
    slots: { [`${date}T18`]: 'maybe', [`${date}T19`]: 'busy', '2020-01-01T10': 'busy' },
    weekly: { '0T08': 'busy' },
    notes: { [date]: '  záleží na práci ', w0: 'škola', w1: '   ' },
  };
  const res = await api(`/api/couples/${couple.code}/members/${memberId}/schedule`, 'PUT', schedule);
  assert.equal(res.status, 200);

  const saved = (await (await api(`/api/couples/${couple.code}`)).json()).couple.schedules[memberId];
  assert.deepEqual(saved, {
    slots: { [`${date}T18`]: 'maybe', [`${date}T19`]: 'busy' }, // the 2020 entry is dropped as long past
    weekly: { '0T08': 'busy' },
    notes: { [date]: 'záleží na práci', w0: 'škola' },
  });
});

test('invalid schedules are rejected', async () => {
  const { couple, memberId } = await createCouple();
  const url = `/api/couples/${couple.code}/members/${memberId}/schedule`;
  for (const bad of [
    { slots: { '2026-13-01T10': 'busy' } },
    { slots: { '2026-12-01T10': 'nope' } },
    { weekly: { '7T10': 'busy' } },
    { weekly: { '0T10': 'free' } },
    { notes: { w0: 'x'.repeat(141) } },
    { slots: ['busy'] },
  ]) {
    assert.equal((await api(url, 'PUT', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await api(`/api/couples/${couple.code}/members/nobody/schedule`, 'PUT', {})).status, 404);
});

test('unknown couples return 404', async () => {
  assert.equal((await api('/api/couples/NOPE2345')).status, 404);
  assert.equal((await api('/api/couples/__proto__')).status, 404);
});

test('serves the app but not files outside public/', async () => {
  const script = await api('/planner.js');
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /text\/javascript/);
  assert.equal((await api('/%2e%2e/package.json')).status, 404);
  assert.equal((await api('/..%5cpackage.json')).status, 404);
});

test('never serves dotfiles or dot-folders', async () => {
  assert.equal((await api('/.taste-skill/gate.json')).status, 404);
  assert.equal((await api('/.env')).status, 404);
  assert.equal((await api('/assets/.hidden/x.js')).status, 404);
});

test('the landing page and the app are both served', async () => {
  for (const page of ['/', '/app.html']) {
    const res = await api(page);
    assert.equal(res.status, 200, page);
    assert.match(res.headers.get('content-type'), /text\/html/);
  }
});

test('every inline script in public/*.html is allowed by its hash in the CSP', async () => {
  const csp = (await api('/')).headers.get('content-security-policy');
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
  const pages = (await readdir(dir)).filter((f) => f.endsWith('.html'));
  assert.ok(pages.length >= 2);
  for (const page of pages) {
    const html = await readFile(path.join(dir, page), 'utf8');
    for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      const hash = `'sha256-${createHash('sha256').update(code, 'utf8').digest('base64')}'`;
      assert.ok(csp.includes(hash), `${page}: inline script ${code.slice(0, 40)}… needs ${hash} in the CSP`);
    }
  }
});
