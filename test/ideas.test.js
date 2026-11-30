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
