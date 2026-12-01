import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp, createStore } from '../src/app.js';
import { call } from './helpers.js';

const servers = [];
async function start(options) {
  const store = await createStore(null);
  const server = http.createServer(createApp(store, options));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { store, base: `http://127.0.0.1:${server.address().port}` };
}
after(() => servers.forEach((s) => s.close()));

let off;
let on;
before(async () => {
  off = await start();
  on = await start({ devTools: true });
});

const json = async (base, path, method, body, options) => {
  const res = await call(base, path, method, body, options);
  return { status: res.status, body: await res.json() };
};

async function pairWithData(base) {
  const a = (await json(base, '/api/couples', 'POST', { name: 'Anna' })).body;
  const code = a.couple.code;
  const b = (await json(base, `/api/couples/${code}/members`, 'POST', { name: 'Tomáš' })).body;
  await json(base, `/api/couples/${code}/ideas`, 'POST', { memberId: a.memberId, text: 'Lodičky' });
  await json(base, `/api/couples/${code}/members/${b.memberId}/votes/s01`, 'PUT', { vote: 'yes' });
  await json(base, `/api/couples/${code}/members/${a.memberId}/votes/s01`, 'PUT', { vote: 'yes' });
  return { code, anna: a.memberId, tomas: b.memberId };
}

test('the dev endpoints do not exist unless dev tools are on', async () => {
  assert.equal((await json(off.base, '/api/dev', 'GET')).status, 404);
  assert.equal((await json(off.base, '/api/dev/wipe', 'POST', {})).status, 404);
});

test('"mine" clears only my swipes; "all" clears ideas, votes, plans and schedules but keeps members', async () => {
  const { code, anna, tomas } = await pairWithData(on.base);
  const c = on.store.data.couples[code];

  assert.equal((await json(on.base, `/api/dev/couples/${code}/reset`, 'POST', { what: 'mine', memberId: anna })).status, 200);
  assert.equal(c.votes[anna], undefined);
  assert.equal(c.votes[tomas].s01, 'yes');

  c.schedules[anna].weeklySet = true;
  assert.equal((await json(on.base, `/api/dev/couples/${code}/reset`, 'POST', { what: 'all' })).status, 200);
  assert.deepEqual(c.votes, {});
  assert.deepEqual(c.ideas, []);
  assert.deepEqual(c.plans, []);
  assert.equal(c.schedules[anna].weeklySet, false);
  assert.equal(c.members.length, 2);
});

test('an unknown reset is refused and wipe removes every space', async () => {
  const { code } = await pairWithData(on.base);
  assert.equal((await json(on.base, `/api/dev/couples/${code}/reset`, 'POST', { what: 'nope' })).status, 400);
  assert.equal((await json(on.base, '/api/dev/wipe', 'POST', {})).status, 200);
  assert.deepEqual(on.store.data.couples, {});
  assert.equal((await json(on.base, '/api/dev', 'GET')).body.couples, 0);
});

test('others-yes makes everyone else want every idea, so my next yes is a match', async () => {
  const { code, anna, tomas } = await pairWithData(on.base);
  assert.equal((await json(on.base, `/api/dev/couples/${code}/others-yes`, 'POST', { memberId: anna })).status, 200);
  const c = on.store.data.couples[code];
  assert.equal(c.votes[tomas].s05, 'yes');
  assert.equal(c.votes[anna].s05, undefined);
});

test('a test member fills the couple, and others-accept agrees to my open proposals', async () => {
  const a = (await json(on.base, '/api/couples', 'POST', { name: 'Anna' })).body;
  const code = a.couple.code;
  const added = await json(on.base, `/api/dev/couples/${code}/test-member`, 'POST', {});
  assert.equal(added.status, 201);
  assert.equal(added.body.name, 'Test');
  assert.equal((await json(on.base, `/api/dev/couples/${code}/test-member`, 'POST', {})).status, 409, 'a couple has room for two');

  await json(on.base, `/api/dev/couples/${code}/others-yes`, 'POST', { memberId: a.memberId });
  await json(on.base, `/api/couples/${code}/members/${a.memberId}/votes/s03`, 'PUT', { vote: 'yes' });
  const date = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const proposed = await json(on.base, `/api/couples/${code}/plans`, 'POST', { memberId: a.memberId, ideaId: 's03', date, time: 1080 });
  assert.equal(proposed.status, 201);

  const res = await json(on.base, `/api/dev/couples/${code}/others-accept`, 'POST', { memberId: a.memberId });
  assert.equal(res.body.accepted, 1);
  assert.equal(on.store.data.couples[code].plans[0].status, 'accepted');
});

test('switching person moves the account to the test member and back', async () => {
  const a = (await json(on.base, '/api/couples', 'POST', { name: 'Anna' })).body;
  const code = a.couple.code;
  const test = (await json(on.base, `/api/dev/couples/${code}/test-member`, 'POST', {})).body;
  const switched = await json(on.base, `/api/dev/couples/${code}/switch`, 'POST', { memberId: test.memberId }, { as: a.memberId });
  assert.equal(switched.status, 200);
  assert.equal(switched.body.couple.me, test.memberId);
  assert.equal((await json(on.base, `/api/dev/couples/${code}/switch`, 'POST', { memberId: a.memberId }, { as: a.memberId })).body.couple.me, a.memberId);
  assert.equal((await json(off.base, `/api/dev/couples/${code}/switch`, 'POST', { memberId: a.memberId }, { stranger: true })).status, 404, 'not without dev tools');
});
