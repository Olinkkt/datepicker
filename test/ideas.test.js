import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp, createStore } from '../src/app.js';
import { STARTER_IDEAS, deckFor, matchesOf } from '../public/ideas.js';

let server;
let base;

before(async () => {
  server = http.createServer(createApp(await createStore(null)));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const api = async (path, method = 'GET', body) => {
  const res = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
};

async function pair() {
  const a = (await api('/api/couples', 'POST', { name: 'Anna' })).body;
  const b = (await api(`/api/couples/${a.couple.code}/members`, 'POST', { name: 'Tomáš' })).body;
  return { code: a.couple.code, anna: a.memberId, tomas: b.memberId };
}

const couple = async (code) => (await api(`/api/couples/${code}`)).body.couple;

test('an added idea counts as its author\'s yes and comes first in the partner\'s deck', async () => {
  const { code, anna, tomas } = await pair();
  const added = await api(`/api/couples/${code}/ideas`, 'POST', { memberId: anna, text: '  Lodičky   na Vltavě ' });
  assert.equal(added.status, 201);
  assert.equal(added.body.idea.text, 'Lodičky na Vltavě');

  const c = await couple(code);
  assert.equal(deckFor(c, tomas)[0].text, 'Lodičky na Vltavě');
  assert.ok(!deckFor(c, anna).some((i) => i.text === 'Lodičky na Vltavě'), 'nobody swipes on their own idea');
  assert.equal(deckFor(c, anna).length, STARTER_IDEAS.length);
  assert.deepEqual(matchesOf(c), []);
});

test('both saying yes makes a match; a vote can be taken back', async () => {
  const { code, anna, tomas } = await pair();
  const vote = (who, id, v) => api(`/api/couples/${code}/members/${who}/votes/${id}`, 'PUT', { vote: v });
  assert.equal((await vote(anna, 's03', 'yes')).status, 200);
  assert.equal((await vote(tomas, 's03', 'yes')).status, 200);
  assert.equal((await vote(tomas, 's05', 'no')).status, 200);
  assert.deepEqual(matchesOf(await couple(code)).map((i) => i.id), ['s03']);
  assert.ok(!deckFor(await couple(code), tomas).some((i) => i.id === 's05'));

  assert.equal((await vote(tomas, 's03', null)).status, 200);
  assert.deepEqual(matchesOf(await couple(code)), []);
  assert.ok(deckFor(await couple(code), tomas).some((i) => i.id === 's03'), 'undone, so it is back in the deck');
});

test('ideas and votes are checked', async () => {
  const { code, anna, tomas } = await pair();
  const add = (body) => api(`/api/couples/${code}/ideas`, 'POST', body);
  assert.equal((await add({ memberId: anna, text: '   ' })).status, 400);
  assert.equal((await add({ memberId: anna, text: 'x'.repeat(121) })).status, 400);
  assert.equal((await add({ memberId: 'nobody', text: 'Kino' })).status, 404);
  assert.equal((await add({ memberId: anna, text: 'KINO' })).status, 409, 'already a starter idea');

  const vote = (id, v) => api(`/api/couples/${code}/members/${anna}/votes/${id}`, 'PUT', { vote: v });
  assert.equal((await vote('s01', 'maybe')).status, 400);
  assert.equal((await vote('nothing-like-this', 'yes')).status, 404);
  assert.equal((await api(`/api/couples/${code}/members/nobody/votes/s01`, 'PUT', { vote: 'yes' })).status, 404);

  const { idea } = (await add({ memberId: anna, text: 'Večeře u řeky' })).body;
  assert.equal((await api(`/api/couples/${code}/ideas/${idea.id}`, 'DELETE', { memberId: tomas })).status, 403);
  await api(`/api/couples/${code}/members/${tomas}/votes/${idea.id}`, 'PUT', { vote: 'yes' });
  const removed = await api(`/api/couples/${code}/ideas/${idea.id}`, 'DELETE', { memberId: anna });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.couple.ideas, []);
  assert.equal(removed.body.couple.votes[tomas][idea.id], undefined, 'its votes go with it');
});

const dayKey = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function matched() {
  const p = await pair();
  for (const who of [p.anna, p.tomas]) await api(`/api/couples/${p.code}/members/${who}/votes/s03`, 'PUT', { vote: 'yes' });
  return p;
}

test('a matched idea can be proposed for a date and the partner answers it', async () => {
  const { code, anna, tomas } = await matched();
  const propose = (body) => api(`/api/couples/${code}/plans`, 'POST', body);

  assert.equal((await propose({ memberId: anna, ideaId: 's05', date: dayKey(3) })).status, 409, 'not a match');
  assert.equal((await propose({ memberId: anna, ideaId: 's03', date: dayKey(-3) })).status, 400, 'in the past');
  assert.equal((await propose({ memberId: anna, ideaId: 's03', date: '2026-02-30x' })).status, 400);
  assert.equal((await propose({ memberId: anna, ideaId: 's03', date: dayKey(3), time: 1440 })).status, 400);

  const made = await propose({ memberId: anna, ideaId: 's03', date: dayKey(3), time: 1080 });
  assert.equal(made.status, 201);
  const { plan } = made.body;
  assert.deepEqual([plan.text, plan.date, plan.time, plan.by, plan.status], ['Kino', dayKey(3), 1080, anna, 'proposed']);
  assert.equal((await propose({ memberId: tomas, ideaId: 's03', date: dayKey(3) })).status, 409, 'already there');

  const answer = (who, a) => api(`/api/couples/${code}/plans/${plan.id}`, 'PUT', { memberId: who, answer: a });
  assert.equal((await answer(anna, 'accepted')).status, 403, 'the proposer does not answer');
  assert.equal((await answer(tomas, 'maybe')).status, 400);
  const yes = await answer(tomas, 'accepted');
  assert.equal(yes.status, 200);
  assert.equal(yes.body.plan.status, 'accepted');
  assert.equal((await answer(tomas, 'declined')).status, 409, 'answered once');

  assert.equal((await api(`/api/couples/${code}/plans/${plan.id}`, 'DELETE', { memberId: tomas })).status, 200);
  assert.deepEqual((await couple(code)).plans, []);
});

test('the partner can answer with another date', async () => {
  const { code, anna, tomas } = await matched();
  const first = (await api(`/api/couples/${code}/plans`, 'POST', { memberId: anna, ideaId: 's03', date: dayKey(2) })).body.plan;
  assert.equal((await api(`/api/couples/${code}/plans`, 'POST', { memberId: anna, ideaId: 's03', date: dayKey(4), replaces: first.id })).status, 409, 'not your own');

  const counter = await api(`/api/couples/${code}/plans`, 'POST', { memberId: tomas, ideaId: 's03', date: dayKey(4), time: 1140, replaces: first.id });
  assert.equal(counter.status, 201);
  const plans = counter.body.couple.plans;
  assert.deepEqual(plans.map((p) => [p.date, p.by === tomas ? 'T' : 'A', p.status]), [[dayKey(2), 'A', 'declined'], [dayKey(4), 'T', 'proposed']]);
});
