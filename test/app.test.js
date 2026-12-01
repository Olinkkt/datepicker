import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp, createStore } from '../src/app.js';
import { call, keys } from './helpers.js';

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

test('serves the app at the root with a strict CSP', async () => {
  const res = await api('/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
});

test('only the person themselves can act as them: their key, never shown to others', async () => {
  const { couple, memberId } = await createCouple('Anna');
  const tomas = await (await api(`/api/couples/${couple.code}/members`, 'POST', { name: 'Tomáš' })).json();
  const url = `/api/couples/${couple.code}/members/${memberId}/schedule`;
  const week = { weekly: [], days: {}, weeklySet: true };

  // the partner, or anyone else with the code, can't rewrite Anna's week
  assert.equal((await api(url, 'PUT', week, { key: tomas.key })).status, 403);
  const bare = await fetch(base + url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(week) });
  assert.equal(bare.status, 403);
  assert.equal((await api(url, 'PUT', week)).status, 200, 'Anna with her own key');

  // what everyone with the code reads has no keys, only whether a person has one
  const text = await (await api(`/api/couples/${couple.code}`, 'GET', undefined, { as: memberId })).text();
  assert.ok(!text.includes(tomas.key) && !text.includes('keyHash'));
  assert.deepEqual(JSON.parse(text).couple.members.map((m) => m.claimed), [true, true]);
  // a key is handed out once: nobody can take Anna's over
  assert.equal((await api(`/api/couples/${couple.code}/members/${memberId}/key`, 'POST', {})).status, 409);
});

test('JSON endpoints take only JSON', async () => {
  const { couple, memberId } = await createCouple();
  const res = await fetch(`${base}/api/couples/${couple.code}/members/${memberId}/schedule`, {
    method: 'PUT', headers: { 'Content-Type': 'text/plain', 'X-Member-Key': keys.get(memberId) }, body: '{}',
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

test('without a member key, a couple shows only what joining needs', async () => {
  const { couple, memberId } = await createCouple('Anna');
  const week = { weekly: [{ day: 1, from: 480, to: 900, kind: 'busy', note: 'tajné' }], days: {}, weeklySet: true };
  await api(`/api/couples/${couple.code}/members/${memberId}/schedule`, 'PUT', week);

  for (const key of [undefined, 'guessed']) {
    const res = await fetch(`${base}/api/couples/${couple.code}`, { headers: key ? { 'X-Member-Key': key } : {} });
    const { couple: seen } = await res.json();
    assert.equal(seen.preview, true);
    assert.deepEqual(seen.members, [{ id: memberId, name: 'Anna', claimed: true }]);
    for (const field of ['schedules', 'ideas', 'votes', 'plans', 'doubles']) assert.equal(seen[field], undefined, field);
  }
  // a stranger can still join while there is room, and then sees everything
  const tomas = await (await api(`/api/couples/${couple.code}/members`, 'POST', { name: 'Tomáš' })).json();
  assert.equal(tomas.couple.preview, undefined);
  assert.equal(tomas.couple.schedules[memberId].weekly[0].note, 'tajné');
});
