import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp, createStore } from '../src/app.js';
import { call, signup } from './helpers.js';
import { matchesOf, needed, planStatusFor } from '../public/ideas.js';

let server;
let base;

before(async () => {
  server = http.createServer(createApp(await createStore(null)));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const api = async (path, method = 'GET', body, options) => {
  const res = await call(base, path, method, body, options);
  return { status: res.status, body: await res.json() };
};
const dayKey = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function group(names, title = 'Holky z gymplu') {
  const first = (await api('/api/couples', 'POST', { name: names[0], kind: 'group', title })).body;
  const ids = [first.memberId];
  for (const name of names.slice(1)) ids.push((await api(`/api/couples/${first.couple.code}/members`, 'POST', { name })).body.memberId);
  return { code: first.couple.code, ids };
}

test('more than half decides: both of a couple, 3 of 4, 3 of 5', () => {
  assert.deepEqual([2, 3, 4, 5, 8].map(needed), [2, 2, 3, 3, 5]);
  const members = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  const plan = (answers) => ({ by: 'a', answers });
  assert.equal(planStatusFor(plan({ b: 'accepted' }), members), 'proposed', '2 of 4 is not enough');
  assert.equal(planStatusFor(plan({ b: 'accepted', c: 'accepted' }), members), 'accepted');
  assert.equal(planStatusFor(plan({ b: 'declined', c: 'declined' }), members), 'declined', 'a majority can no longer happen');
  assert.equal(planStatusFor(plan({ b: 'declined' }), members.slice(0, 2)), 'declined', 'a couple: the other one says no');
  const couple = { members: members.slice(0, 3), ideas: [], votes: { a: { s01: 'yes' }, b: { s01: 'yes' }, c: { s02: 'yes' } } };
  assert.deepEqual(matchesOf(couple).map((i) => i.id), ['s01']);
});

test('a friend group has a name and room for 8', async () => {
  const names = ['Anna', 'Bára', 'Cyril', 'Dan', 'Eva', 'Filip', 'Gábina', 'Honza'];
  const { code, ids } = await group(names);
  const c = (await api(`/api/couples/${code}`, 'GET', undefined, { as: ids[0] })).body.couple;
  assert.equal(c.kind, 'group');
  assert.equal(c.title, 'Holky z gymplu');
  assert.equal(c.members.length, 8);
  const ninth = await api(`/api/couples/${code}/members`, 'POST', { name: 'Ivan' });
  assert.equal(ninth.status, 409);
  assert.match(ninth.body.error, /plná/);
  assert.equal((await api('/api/couples', 'POST', { name: 'X', kind: 'group', title: 'x'.repeat(61) })).status, 400);
  assert.equal((await api('/api/couples', 'POST', { name: 'X', kind: 'party' })).status, 400);
});

test('in a group, ideas match and dates settle by majority', async () => {
  const { code, ids } = await group(['Anna', 'Bára', 'Cyril', 'Dan']);
  const vote = (who, idea) => api(`/api/couples/${code}/members/${who}/votes/${idea}`, 'PUT', { vote: 'yes' });
  await vote(ids[0], 's03');
  await vote(ids[1], 's03');
  const propose = () => api(`/api/couples/${code}/plans`, 'POST', { memberId: ids[0], ideaId: 's03', date: dayKey(3), time: 1080 });
  assert.equal((await propose()).status, 409, 'two of four do not make a match');
  await vote(ids[2], 's03');
  const { plan } = (await propose()).body;
  assert.equal(plan.status, 'proposed');

  const answer = (who, a) => api(`/api/couples/${code}/plans/${plan.id}`, 'PUT', { memberId: who, answer: a });
  assert.equal((await answer(ids[0], 'accepted')).status, 403, 'the proposer does not answer');
  assert.equal((await answer(ids[1], 'accepted')).body.plan.status, 'proposed', '2 of 4');
  assert.equal((await answer(ids[1], 'declined')).status, 409, 'one answer each');
  const settled = await answer(ids[3], 'accepted');
  assert.equal(settled.body.plan.status, 'accepted', '3 of 4');
  assert.equal((await answer(ids[2], 'accepted')).status, 409, 'settled');

  // another one turned down by a blocking minority
  const second = (await api(`/api/couples/${code}/plans`, 'POST', { memberId: ids[1], ideaId: 's03', date: dayKey(5) })).body.plan;
  await api(`/api/couples/${code}/plans/${second.id}`, 'PUT', { memberId: ids[0], answer: 'declined' });
  const off = await api(`/api/couples/${code}/plans/${second.id}`, 'PUT', { memberId: ids[2], answer: 'declined' });
  assert.equal(off.body.plan.status, 'declined');
});

test('a double date links two couples; each week stays in its own couple', async () => {
  const a = (await api('/api/couples', 'POST', { name: 'Anna' })).body;
  const tomas = (await api(`/api/couples/${a.couple.code}/members`, 'POST', { name: 'Tomáš' })).body.memberId;
  const b = (await api('/api/couples', 'POST', { name: 'Eva' })).body;
  const petr = (await api(`/api/couples/${b.couple.code}/members`, 'POST', { name: 'Petr' })).body.memberId;
  const week = { weeklySet: true, days: {}, weekly: [{ day: 0, from: 480, to: 900, kind: 'busy', note: 'škola' }] };
  await api(`/api/couples/${a.couple.code}/members/${a.memberId}/schedule`, 'PUT', week);

  assert.equal((await api('/api/couples', 'POST', { kind: 'double', from: 'NOPE2345', memberId: a.memberId })).status, 404);
  assert.equal((await api('/api/couples', 'POST', { kind: 'double', from: a.couple.code, memberId: b.memberId })).status, 404, 'only for your own couple');
  const made = await api('/api/couples', 'POST', { kind: 'double', from: a.couple.code, memberId: a.memberId });
  assert.equal(made.status, 201);
  const code = made.body.couple.code;
  assert.equal(made.body.couple.kind, 'double');
  assert.deepEqual(made.body.couple.members.map((m) => m.name), ['Anna', 'Tomáš']);

  assert.equal((await api(`/api/couples/${code}/couples`, 'POST', { code: a.couple.code, memberId: tomas })).status, 409, 'already in');
  assert.equal((await api(`/api/couples/${code}/couples`, 'POST', { code: b.couple.code, memberId: b.memberId }, { stranger: true })).status, 403, 'joined only by its own people');
  const linked = await api(`/api/couples/${code}/couples`, 'POST', { code: b.couple.code.toLowerCase(), memberId: b.memberId });
  assert.equal(linked.status, 200);
  const d = linked.body.couple;
  assert.deepEqual(d.members.map((m) => [m.name, m.pair]), [['Anna', 0], ['Tomáš', 0], ['Eva', 1], ['Petr', 1]]);
  assert.equal(d.pairs, 2);
  // the couples' own codes would open their private pages: a double date never shows them
  const seen = JSON.stringify([(await api(`/api/couples/${code}`, 'GET', undefined, { as: petr })).body, (await api(`/api/couples/${code}`)).body]);
  assert.ok(!seen.includes(a.couple.code) && !seen.includes(b.couple.code), 'no couple codes in a double date');
  assert.deepEqual(d.schedules[a.memberId].weekly.map((r) => r.note), ['škola'], "Anna's week comes from her couple");

  const zoe = (await api('/api/couples', 'POST', { name: 'Zoe' })).body;
  assert.equal((await api(`/api/couples/${code}/couples`, 'POST', { code: zoe.couple.code, memberId: zoe.memberId })).status, 409, 'two couples at most');
  assert.equal((await api(`/api/couples/${code}/members`, 'POST', { name: 'Zoe' })).status, 409, 'no single people');

  // a week saved from the double date lands in the couple
  await api(`/api/couples/${code}/members/${petr}/schedule`, 'PUT', { ...week, weekly: [{ day: 4, from: 1080, to: 1440, kind: 'busy', note: 'směna' }] });
  assert.equal((await api(`/api/couples/${b.couple.code}`, 'GET', undefined, { as: petr })).body.couple.schedules[petr].weekly[0].note, 'směna');
  assert.deepEqual((await api(`/api/couples/${a.couple.code}`, 'GET', undefined, { as: tomas })).body.couple.doubles, [code], 'a couple lists its double dates');

  // four people: three must want it, three must agree
  for (const who of [a.memberId, tomas, b.memberId]) await api(`/api/couples/${code}/members/${who}/votes/s07`, 'PUT', { vote: 'yes' });
  const { plan } = (await api(`/api/couples/${code}/plans`, 'POST', { memberId: a.memberId, ideaId: 's07', date: dayKey(4) })).body;
  await api(`/api/couples/${code}/plans/${plan.id}`, 'PUT', { memberId: petr, answer: 'accepted' });
  const done = await api(`/api/couples/${code}/plans/${plan.id}`, 'PUT', { memberId: tomas, answer: 'accepted' });
  assert.equal(done.body.plan.status, 'accepted');
  assert.equal(done.body.couple.schedules[petr].weekly[0].note, 'směna', 'answers carry the schedules too');

  // one double date at a time: leaving it frees the couple, and the last couple out ends it
  assert.equal((await api('/api/couples', 'POST', { kind: 'double', from: a.couple.code, memberId: a.memberId })).status, 409, 'one at a time');
  assert.equal((await api(`/api/couples/${code}/couples`, 'DELETE', { memberId: petr })).status, 200);
  assert.deepEqual((await api(`/api/couples/${b.couple.code}`, 'GET', undefined, { as: petr })).body.couple.doubles, [], 'the couple that left is free');
  assert.equal((await api(`/api/couples/${code}`, 'GET', undefined, { as: tomas })).body.couple.pairs, 1);
  assert.equal((await api(`/api/couples/${code}/couples`, 'DELETE', { memberId: tomas })).status, 200);
  assert.equal((await api(`/api/couples/${code}`)).status, 404, 'the last couple out ends it');
  assert.equal((await api('/api/couples', 'POST', { kind: 'double', from: a.couple.code, memberId: a.memberId })).status, 201, 'then a new one can start');
});

test('plans made before groups keep their answers', async () => {
  const { createStore: make } = await import('../src/app.js');
  const store = await make(null);
  store.data.couples.OLDC2345 = {
    code: 'OLDC2345',
    members: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
    schedules: {},
    ideas: [],
    votes: { a: { s03: 'yes' }, b: { s03: 'yes' } },
    plans: [{ id: 'p1', ideaId: 's03', text: 'Kino', date: dayKey(2), time: null, by: 'a', status: 'proposed' }],
  };
  const app = http.createServer(createApp(store));
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  try {
    const old = `http://127.0.0.1:${app.address().port}`;
    // people from before keys existed have no key: an account just claims them
    const cookie = await signup(old, 'B');
    assert.equal((await call(old, '/api/couples/OLDC2345/members/b/claim', 'POST', {}, { cookie })).status, 200);
    const res = await call(old, '/api/couples/OLDC2345/plans/p1', 'PUT', { memberId: 'b', answer: 'accepted' }, { cookie });
    assert.equal((await res.json()).plan.status, 'accepted');
  } finally {
    app.close();
  }
});

/** Sends the headers now and the JSON body a moment later, so several requests are open at once. */
function slowPost(path, body, cookie) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(base + path, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.flushHeaders();
    setTimeout(() => req.end(data), 100);
  });
}

test('people joining at the same time never overfill a couple', async () => {
  const { body } = await api('/api/couples', 'POST', { name: 'Anna' });
  const cookies = await Promise.all([1, 2, 3].map(() => signup(base)));
  const statuses = await Promise.all(cookies.map((c, i) => slowPost(`/api/couples/${body.couple.code}/members`, { name: `J${i}` }, c)));
  assert.deepEqual(statuses.toSorted(), [201, 409, 409]);
  const after = await api(`/api/couples/${body.couple.code}`, 'GET', undefined, { as: body.memberId });
  assert.equal(after.body.couple.members.length, 2);
});

test('one account joining twice at once becomes one person, with nobody left unclaimed', async () => {
  const { code, ids } = await group(['Eva']);
  const cookie = await signup(base);
  const statuses = await Promise.all(['Dup A', 'Dup B'].map((name) => slowPost(`/api/couples/${code}/members`, { name }, cookie)));
  assert.deepEqual(statuses.toSorted(), [201, 409]);
  const after = await api(`/api/couples/${code}`, 'GET', undefined, { as: ids[0] });
  assert.equal(after.body.couple.members.length, 2);
  assert.ok(after.body.couple.members.every((m) => m.claimed));
});
