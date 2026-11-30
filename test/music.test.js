import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { createApp, createStore } from '../src/app.js';
import { appleDeveloperToken, musicConfig } from '../src/music.js';
import { compareMusic, titleKey } from '../public/music.js';

// ---------------------------------------------------------------- matching

const track = (title, artist, extra = {}) => ({ isrc: null, title, artist, url: null, top: false, ...extra });

test('songs match by ISRC, or by title and artist written a bit differently', () => {
  assert.equal(titleKey('Song (feat. Someone) - Remastered 2011'), 'song');
  assert.equal(titleKey('Píseň'), 'pisen');
  const a = { tracks: [track('Yellow', 'Coldplay', { isrc: 'GBAYE0000351', top: true }), track('Bílá orchidej', 'Lucie'), track('Only Mine', 'X')], artists: [{ name: 'The Beatles', top: true }] };
  const b = {
    tracks: [
      track('Yellow - Remastered', 'Coldplay feat. nobody', { isrc: 'GBAYE0000351', top: true }), // same ISRC
      track('Bila orchidej (Live)', 'LUCIE'), // no ISRC, same song
      track('Yellow', 'Coldplay'), // the same song again
      track('Only Yours', 'Y'),
    ],
    artists: [{ name: 'Beatles', top: true }],
  };
  const found = compareMusic(a, b);
  assert.deepEqual(found.tracks.map((t) => [t.title, t.topA, t.topB]), [['Yellow', true, true], ['Bílá orchidej', false, false]]);
  assert.deepEqual(found.artists.map((x) => x.name), ['The Beatles', 'Coldplay', 'Lucie']);
  // 3 shared artists out of the smaller set (both have 4: "Coldplay feat. nobody" is Coldplay)
  assert.equal(found.score, 75);
});

// ---------------------------------------------------------------- a fake Spotify and Apple Music

let fake;
let fakeBase;
let server;
let base;
const seen = { verifier: null, challenge: null };
const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const SONGS = {
  anna: [['Yellow', 'Coldplay', 'GBAYE0000351'], ['Bílá orchidej', 'Lucie', null], ['Jen pro mě', 'Někdo', null]],
  tomas: [['Yellow', 'Coldplay', 'GBAYE0000351'], ['Bila orchidej', 'Lucie', null], ['Jen pro něj', 'Jiný', null]],
};

function spotifyTrack([title, artist, isrc]) {
  return { name: title, artists: [{ name: artist }], external_ids: isrc ? { isrc } : {}, external_urls: { spotify: `https://open.spotify.com/track/${encodeURIComponent(title)}` } };
}

before(async () => {
  fake = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/api/token') {
      let body = '';
      for await (const c of req) body += c;
      const form = new URLSearchParams(body);
      const ok = createHash('sha256').update(form.get('code_verifier')).digest('base64url') === seen.challenge;
      if (!ok || form.get('grant_type') !== 'authorization_code') return json(400, { error: 'invalid_grant' });
      return json(200, { access_token: `token-${form.get('code')}` });
    }
    const who = (req.headers.authorization ?? '').replace('Bearer token-', '');
    if (url.pathname.startsWith('/v1/me/') && req.headers.authorization?.startsWith('Bearer token-')) {
      if (who === 'stranger') return json(403, { error: { status: 403, message: 'User not registered in the Developer Dashboard' } });
      const songs = SONGS[who] ?? [];
      if (url.pathname === '/v1/me/top/tracks') return json(200, { items: url.searchParams.get('time_range') === 'short_term' ? [spotifyTrack(songs[0])] : [] });
      if (url.pathname === '/v1/me/top/artists') return json(200, { items: [{ name: 'Coldplay' }] });
      if (url.pathname === '/v1/me/tracks') return json(200, { items: songs.map((s) => ({ track: spotifyTrack(s) })), next: null });
    }
    if (url.pathname === '/v1/me/library/songs') {
      if (req.headers['music-user-token'] !== 'apple-user') return json(401, {});
      const [, , devToken] = [null, null, req.headers.authorization?.replace('Bearer ', '')];
      if (!devToken?.includes('.')) return json(401, {});
      return json(200, { data: SONGS.tomas.map(([title, artist, isrc]) => ({ attributes: { name: title, artistName: artist }, relationships: { catalog: { data: [{ attributes: { isrc, url: 'https://music.apple.com/x' } }] } } })) });
    }
    if (url.pathname === '/v1/me/recent/played/tracks') return json(200, { data: [] });
    if (url.pathname === '/v1/me/history/heavy-rotation') return json(200, { data: [{ attributes: { artistName: 'Lucie' } }] });
    json(404, {});
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  fakeBase = `http://127.0.0.1:${fake.address().port}`;

  const music = musicConfig({
    SPOTIFY_CLIENT_ID: 'client-123',
    SPOTIFY_REDIRECT_URI: 'http://127.0.0.1:9/api/music/spotify/callback',
    SPOTIFY_ACCOUNTS_URL: fakeBase,
    SPOTIFY_API_URL: fakeBase,
    APPLE_MUSIC_TEAM_ID: 'TEAM123456',
    APPLE_MUSIC_KEY_ID: 'KEY1234567',
    APPLE_MUSIC_PRIVATE_KEY: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    APPLE_MUSIC_API_URL: fakeBase,
  });
  server = http.createServer(createApp(await createStore(null), { music }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  fake.close();
});

const api = async (path, method = 'GET', body, headers = {}) => {
  const res = await fetch(base + path, { method, redirect: 'manual', headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* a page or a redirect */ }
  return { status: res.status, body: json, text, location: res.headers.get('location'), csp: res.headers.get('content-security-policy') };
};

async function pair() {
  const a = (await api('/api/couples', 'POST', { name: 'Anna' })).body;
  const b = (await api(`/api/couples/${a.couple.code}/members`, 'POST', { name: 'Tomáš' })).body;
  return { code: a.couple.code, anna: a.memberId, tomas: b.memberId };
}

/** Run the Spotify sign-in the way a browser would, with `who` as the code Spotify hands back. */
async function connectSpotify(code, memberId, who) {
  const start = await api(`/api/couples/${code}/members/${memberId}/music/spotify/start`, 'POST', { returnTo: 'http://localhost:3000/' }, { Origin: 'http://localhost:3000' });
  assert.equal(start.status, 200);
  const authorize = new URL(start.body.url);
  seen.challenge = authorize.searchParams.get('code_challenge');
  return api(`/api/music/spotify/callback?code=${who}&state=${authorize.searchParams.get('state')}`);
}

test('music settings are reported, and Apple Music lets its script in', async () => {
  const config = await api('/api/music/config');
  assert.deepEqual(config.body, { spotify: true, apple: true });
  assert.match(config.csp, /script-src 'self' https:\/\/js-cdn\.music\.apple\.com/);
  assert.doesNotMatch(config.csp, /unsafe-inline/);
});

test('the Apple developer token is a JWT signed with the MusicKit key', () => {
  const music = musicConfig({ APPLE_MUSIC_TEAM_ID: 'TEAM123456', APPLE_MUSIC_KEY_ID: 'KEY1234567', APPLE_MUSIC_PRIVATE_KEY: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }) });
  const token = appleDeveloperToken(music.apple, Date.UTC(2026, 0, 1));
  const [head, body, signature] = token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'ES256', kid: 'KEY1234567' });
  const claims = JSON.parse(Buffer.from(body, 'base64url'));
  assert.equal(claims.iss, 'TEAM123456');
  assert.equal(claims.exp - claims.iat, 12 * 3600);
  assert.ok(verify('sha256', Buffer.from(`${head}.${body}`), { key: keys.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
});

test('Spotify sign-in reads the songs and returns to the couple page; only what they share is shown', async () => {
  const { code, anna, tomas } = await pair();
  const start = await api(`/api/couples/${code}/members/${anna}/music/spotify/start`, 'POST', { returnTo: 'http://localhost:3000/' }, { Origin: 'http://localhost:3000' });
  const authorize = new URL(start.body.url);
  assert.equal(authorize.origin + authorize.pathname, `${fakeBase}/authorize`);
  assert.equal(authorize.searchParams.get('client_id'), 'client-123');
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authorize.searchParams.get('scope'), 'user-top-read user-library-read');

  const back = await connectSpotify(code, anna, 'anna');
  assert.equal(back.status, 302);
  assert.equal(back.location, `http://localhost:3000/#/p/${code}/hudba/ok`);

  const couple = (await api(`/api/couples/${code}`)).body.couple;
  assert.equal(couple.musicStatus[anna].spotify.tracks, 4); // 1 top + 3 liked
  assert.ok(!JSON.stringify(couple).includes('Jen pro mě'), 'the couple data never carries the song lists');
  assert.equal((await api(`/api/couples/${code}/music`)).body.common, null, 'nothing to compare yet');

  assert.equal((await connectSpotify(code, tomas, 'tomas')).location, `http://localhost:3000/#/p/${code}/hudba/ok`);
  const { common } = (await api(`/api/couples/${code}/music`)).body;
  assert.deepEqual(common.tracks.map((t) => t.title), ['Yellow', 'Bílá orchidej']);
  assert.deepEqual(common.tracks[0].topFor, [anna, tomas]);
  assert.match(common.tracks[0].urls[tomas], /open\.spotify\.com/);
  assert.ok(!JSON.stringify(common).includes('Jen pro'), 'songs only one of them has stay private');
  assert.deepEqual(common.artists.map((x) => x.name), ['Coldplay', 'Lucie']);
  assert.equal(common.score, 67); // Coldplay and Lucie, out of three artists each
});

test('a refused or expired Spotify sign-in goes back with the reason', async () => {
  const { code, anna } = await pair();
  assert.equal((await connectSpotify(code, anna, 'stranger')).location, `http://localhost:3000/#/p/${code}/hudba/pristup`);

  const start = await api(`/api/couples/${code}/members/${anna}/music/spotify/start`, 'POST', { returnTo: 'http://localhost:3000/' }, { Origin: 'http://localhost:3000' });
  const state = new URL(start.body.url).searchParams.get('state');
  assert.equal((await api(`/api/music/spotify/callback?error=access_denied&state=${state}`)).location, `http://localhost:3000/#/p/${code}/hudba/zruseno`);
  const reused = await api(`/api/music/spotify/callback?code=anna&state=${state}`);
  assert.equal(reused.status, 400, 'a sign-in comes back once');
  assert.match(reused.text, /vypršelo/);

  const evil = await api(`/api/couples/${code}/members/${anna}/music/spotify/start`, 'POST', { returnTo: 'https://evil.example/' }, { Origin: 'http://localhost:3000' });
  assert.equal(evil.status, 400, 'never sends the browser somewhere else');
});

test('Apple Music reads the library with the MusicKit user token; a service can be disconnected', async () => {
  const { code, anna, tomas } = await pair();
  await connectSpotify(code, anna, 'anna');
  assert.equal((await api(`/api/couples/${code}/members/${tomas}/music/apple`, 'POST', { userToken: 'wrong' })).status, 403);
  const ok = await api(`/api/couples/${code}/members/${tomas}/music/apple`, 'POST', { userToken: 'apple-user' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.couple.musicStatus[tomas].apple.tracks, 3);
  const { common } = (await api(`/api/couples/${code}/music`)).body;
  assert.deepEqual(common.tracks.map((t) => t.title), ['Yellow', 'Bílá orchidej'], 'Spotify and Apple Music compare');

  const gone = await api(`/api/couples/${code}/members/${tomas}/music/apple`, 'DELETE');
  assert.equal(gone.status, 200);
  assert.equal(gone.body.couple.musicStatus[tomas].apple, undefined);
  assert.equal((await api(`/api/couples/${code}/music`)).body.common, null);
});
