import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp, createStore } from '../src/app.js';
import { createHash } from 'node:crypto';
import { call, cookies, signup } from './helpers.js';

let server;
let base;

before(async () => {
  server = http.createServer(createApp(await createStore(null)));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const api = (path, method = 'GET', body, options) => call(base, path, method, body, options);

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

test('a new member starts with an empty usual week', async () => {
  const { couple, memberId } = await createCouple();
  assert.deepEqual(couple.schedules[memberId], { weekly: [], days: {}, weeklySet: false, curfew: { weekday: null, weekend: null } });
});

test('save and read back a schedule', async () => {
  const { couple, memberId } = await createCouple();
  const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const schedule = {
    weekly: [{ day: 0, from: 480, to: 900, kind: 'busy', note: '  škola ' }],
    days: {
      [date]: { mode: 'custom', ranges: [{ from: 1080, to: 1320, kind: 'maybe', note: ' záleží na směně ' }, { from: 600, to: 720, kind: 'free' }] },
      '2020-01-01': { mode: 'busy' },
    },
    weeklySet: true,
    curfew: { weekday: 1320, weekend: 1440 },
  };
  const res = await api(`/api/couples/${couple.code}/members/${memberId}/schedule`, 'PUT', schedule);
  assert.equal(res.status, 200);

  const saved = (await (await api(`/api/couples/${couple.code}`, 'GET', undefined, { as: memberId })).json()).couple.schedules[memberId];
  assert.deepEqual(saved, {
    weekly: [{ day: 0, from: 480, to: 900, kind: 'busy', note: 'škola' }],
    days: {
      [date]: { mode: 'custom', ranges: [{ from: 1080, to: 1320, kind: 'maybe', note: 'záleží na směně' }, { from: 600, to: 720, kind: 'free', note: '' }] },
    }, // 2020 dropped as long past
    weeklySet: true,
    curfew: { weekday: 1320, weekend: null }, // 24:00 means no curfew
  });
});

test('invalid schedules are rejected', async () => {
  const { couple, memberId } = await createCouple();
  const url = `/api/couples/${couple.code}/members/${memberId}/schedule`;
  const range = { from: 480, to: 900, kind: 'busy' };
  for (const bad of [
    { weekly: { '0T08': 'busy' } }, // the old hour-slot format
    { weekly: [{ ...range, day: 7 }] },
    { weekly: [{ ...range, day: 0, from: 900, to: 480 }] },
    { weekly: [{ ...range, day: 0, to: 1441 }] },
    { weekly: [{ ...range, day: 0, kind: 'free' }] },
    { weekly: [{ ...range, day: 0, from: 8.5 }] },
    { weekly: [{ ...range, day: 0, note: 'x'.repeat(141) }] },
    { days: { '2026-13-01': { mode: 'busy' } } },
    { days: { '2026-12-01': { mode: 'later' } } },
    { days: { '2026-12-01': { mode: 'custom' } } },
    { days: { '2026-12-01': { mode: 'custom', ranges: [{ ...range, kind: 'later' }] } } },
    { days: [] },
    { weeklySet: 'yes' },
    { curfew: { weekday: 0 } },
    { curfew: { weekday: 1500 } },
    { curfew: { weekend: '22:00' } },
    { curfew: [] },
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

test('the app pages (a space, adding one) serve the app; anything else is still a 404', async () => {
  const root = await (await api('/')).text();
  for (const path of ['/p/ABCD2345', '/p/abcd2345/', '/novy']) {
    const res = await api(path);
    assert.equal(res.status, 200, path);
    assert.equal(await res.text(), root, path);
  }
  for (const path of ['/p/', '/p/ABCD2345/x', '/p/../app.js.map', '/novy/x']) assert.equal((await api(path)).status, 404, path);
});

test('serves the app at the root with a strict CSP', async () => {
  const res = await api('/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
});

test('only the person themselves can act as them: their account, and a person belongs to one account', async () => {
  const { couple, memberId } = await createCouple('Anna');
  const tomas = await (await api(`/api/couples/${couple.code}/members`, 'POST', { name: 'Tomáš' })).json();
  const url = `/api/couples/${couple.code}/members/${memberId}/schedule`;
  const week = { weekly: [], days: {}, weeklySet: true };

  // the partner, or anyone else signed in, can't rewrite Anna's week; without an account nothing works
  assert.equal((await api(url, 'PUT', week, { as: tomas.memberId })).status, 403);
  assert.equal((await api(url, 'PUT', week, { stranger: true })).status, 403);
  const bare = await fetch(base + url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(week) });
  assert.equal(bare.status, 401);
  assert.equal((await api(url, 'PUT', week)).status, 200, 'Anna herself');

  // the space says who the reader is, and whether each person has an account
  const seen = await (await api(`/api/couples/${couple.code}`, 'GET', undefined, { as: memberId })).json();
  assert.equal(seen.couple.me, memberId);
  assert.ok(!JSON.stringify(seen).includes('keyHash'));
  assert.deepEqual(seen.couple.members.map((m) => m.claimed), [true, true]);
  // nobody can take Anna over, and Anna can't join her own couple twice
  assert.equal((await api(`/api/couples/${couple.code}/members/${memberId}/claim`, 'POST', {}, { stranger: true })).status, 409);
  assert.equal((await api(`/api/couples/${couple.code}/members`, 'POST', { name: 'Anna 2' }, { as: memberId })).status, 409);
});

test('an account lists its spaces; people from before accounts are claimed with their old key', async () => {
  const store = await createStore(null);
  store.data.couples.OLDK2345 = {
    code: 'OLDK2345',
    members: [{ id: 'a', name: 'A', keyHash: createHash('sha256').update('klic-a').digest('base64url') }],
    schedules: {}, ideas: [], votes: {}, plans: [],
  };
  const other = http.createServer(createApp(store));
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${other.address().port}`;
    const cookie = await signup(url, 'A');
    const me = () => call(url, '/api/me', 'GET', undefined, { cookie }).then((r) => r.json());
    assert.deepEqual((await me()).spaces, []);
    const claim = (key) => call(url, '/api/me/claim', 'POST', { claims: [{ code: 'OLDK2345', memberId: 'a', key }] }, { cookie }).then((r) => r.json());
    assert.equal((await claim('spatny')).claimed, 0, 'a wrong key');
    assert.equal((await claim('klic-a')).claimed, 1);
    assert.deepEqual((await me()).spaces, [{ code: 'OLDK2345', memberId: 'a', kind: 'couple', name: 'A' }]);
    assert.equal((await me()).user.name, 'A');
    // and nobody else can claim A any more
    const someone = await signup(url, 'B');
    const again = await call(url, '/api/me/claim', 'POST', { claims: [{ code: 'OLDK2345', memberId: 'a', key: 'klic-a' }] }, { cookie: someone });
    assert.equal((await again.json()).claimed, 0);
  } finally {
    other.close();
  }
});

test('JSON endpoints take only JSON', async () => {
  const { couple, memberId } = await createCouple();
  const res = await fetch(`${base}/api/couples/${couple.code}/members/${memberId}/schedule`, {
    method: 'PUT', headers: { 'Content-Type': 'text/plain', Cookie: cookies.get(memberId) }, body: '{}',
  });
  assert.equal(res.status, 415);
});

test('one address can create only so much', async () => {
  const other = http.createServer(createApp(await createStore(null)));
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${other.address().port}`;
    const statuses = [];
    for (let i = 0; i < 31; i++) statuses.push((await call(url, '/api/couples', 'POST', { name: `Anna ${i}` })).status);
    assert.equal(statuses.filter((s) => s === 201).length, 30);
    assert.equal(statuses.at(-1), 429);
  } finally {
    other.close();
  }
});

test('to someone who is not one of its people, a couple shows only what joining needs', async () => {
  const { couple, memberId } = await createCouple('Anna');
  const week = { weekly: [{ day: 1, from: 480, to: 900, kind: 'busy', note: 'tajné' }], days: {}, weeklySet: true };
  await api(`/api/couples/${couple.code}/members/${memberId}/schedule`, 'PUT', week);

  const { couple: seen } = await (await api(`/api/couples/${couple.code}`, 'GET', undefined, { stranger: true })).json();
  assert.equal(seen.preview, true);
  assert.equal(seen.me, null);
  assert.deepEqual(seen.members, [{ id: memberId, name: 'Anna', claimed: true }]);
  for (const field of ['schedules', 'ideas', 'votes', 'plans', 'doubles']) assert.equal(seen[field], undefined, field);
  assert.equal((await fetch(`${base}/api/couples/${couple.code}`)).status, 401, 'nothing at all without an account');
  // someone signed in can still join while there is room, and then sees everything
  const tomas = await (await api(`/api/couples/${couple.code}/members`, 'POST', { name: 'Tomáš' })).json();
  assert.equal(tomas.couple.preview, undefined);
  assert.equal(tomas.couple.schedules[memberId].weekly[0].note, 'tajné');
});
