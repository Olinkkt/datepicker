// Spotify and Apple Music: sign-in and reading what someone listens to. Nothing here keeps a token:
// each connection reads the library once, keeps a short list of songs and artists, and forgets the token.
import { createHash, createPrivateKey, randomBytes, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const LIKED_LIMIT = 1000; // saved songs read per person and service
const TIMEOUT_MS = 15_000;

export class MusicError extends Error {
  /** kind: 'access' (the service said no), 'denied' (the person cancelled), 'failed' */
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

/** Read the settings from the environment; a service without its settings is simply off. */
export function musicConfig(env = process.env) {
  const config = { spotify: null, apple: null };
  if (env.SPOTIFY_CLIENT_ID) {
    config.spotify = {
      clientId: env.SPOTIFY_CLIENT_ID,
      redirectUri: env.SPOTIFY_REDIRECT_URI || `http://127.0.0.1:${env.PORT || 3000}/api/music/spotify/callback`,
      accountsUrl: env.SPOTIFY_ACCOUNTS_URL || 'https://accounts.spotify.com',
      apiUrl: env.SPOTIFY_API_URL || 'https://api.spotify.com',
    };
  }
  if (env.APPLE_MUSIC_TEAM_ID && env.APPLE_MUSIC_KEY_ID && (env.APPLE_MUSIC_PRIVATE_KEY || env.APPLE_MUSIC_PRIVATE_KEY_FILE)) {
    const pem = env.APPLE_MUSIC_PRIVATE_KEY || readFileSync(env.APPLE_MUSIC_PRIVATE_KEY_FILE, 'utf8');
    config.apple = {
      teamId: env.APPLE_MUSIC_TEAM_ID,
      keyId: env.APPLE_MUSIC_KEY_ID,
      privateKey: createPrivateKey(pem.replace(/\\n/g, '\n')),
      apiUrl: env.APPLE_MUSIC_API_URL || 'https://api.music.apple.com',
    };
  }
  return config;
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');

async function getJson(url, headers, label) {
  let res;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 429) {
      // rate limited: wait once as asked (at most 5 s) and try again
      const wait = Math.min(5, Number(res.headers.get('retry-after')) || 1);
      await new Promise((r) => setTimeout(r, wait * 1000));
      res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    }
  } catch {
    throw new MusicError('failed', `${label} neodpovídá.`);
  }
  if (res.status === 401 || res.status === 403) throw new MusicError('access', `${label} nepovolil přístup.`);
  if (!res.ok) throw new MusicError('failed', `${label} vrátil chybu ${res.status}.`);
  return res.json();
}

// ---------------------------------------------------------------- Spotify (authorization code with PKCE)

export const SPOTIFY_SCOPES = 'user-top-read user-library-read';

/** A new sign-in: the verifier stays on the server, the challenge goes to Spotify. */
export function spotifySignIn(config) {
  const verifier = b64url(randomBytes(48));
  const state = b64url(randomBytes(24));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const url = new URL('/authorize', config.accountsUrl);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    response_type: 'code',
    redirect_uri: config.redirectUri,
    scope: SPOTIFY_SCOPES,
    state,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  });
  return { state, verifier, url: url.href };
}

export async function spotifyToken(config, code, verifier) {
  let res;
  try {
    res = await fetch(new URL('/api/token', config.accountsUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: config.redirectUri, client_id: config.clientId, code_verifier: verifier }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new MusicError('failed', 'Spotify neodpovídá.');
  }
  if (!res.ok) throw new MusicError(res.status === 400 ? 'access' : 'failed', 'Spotify přihlášení nepřijal.');
  const { access_token: token } = await res.json();
  if (!token) throw new MusicError('failed', 'Spotify neposlal přístup.');
  return token;
}

const spotifyTrack = (t, top) =>
  t && t.name && t.artists?.length
    ? { isrc: t.external_ids?.isrc ?? null, title: t.name, artist: t.artists[0].name, url: t.external_urls?.spotify ?? null, top }
    : null;

/** Top songs and artists (three time ranges) and up to LIKED_LIMIT liked songs. */
export async function spotifyLibrary(config, token) {
  const headers = { Authorization: `Bearer ${token}` };
  const get = (path) => getJson(new URL(path, config.apiUrl), headers, 'Spotify');
  const tracks = [];
  const artists = [];
  for (const range of ['short_term', 'medium_term', 'long_term']) {
    const top = await get(`/v1/me/top/tracks?time_range=${range}&limit=50`);
    for (const t of top.items ?? []) tracks.push(spotifyTrack(t, true));
  }
  for (const range of ['medium_term', 'long_term']) {
    const top = await get(`/v1/me/top/artists?time_range=${range}&limit=50`);
    for (const a of top.items ?? []) if (a?.name) artists.push({ name: a.name, top: true });
  }
  for (let offset = 0; offset < LIKED_LIMIT; offset += 50) {
    const page = await get(`/v1/me/tracks?limit=50&offset=${offset}`);
    for (const item of page.items ?? []) tracks.push(spotifyTrack(item.track, false));
    if (!page.next) break;
  }
  return compact({ tracks: tracks.filter(Boolean), artists });
}

// ---------------------------------------------------------------- Apple Music (MusicKit)

let appleCache = null;

/** The developer token MusicKit needs in the browser: a JWT signed with the MusicKit key, valid 12 hours. */
export function appleDeveloperToken(config, now = Date.now()) {
  if (appleCache && appleCache.config === config && appleCache.expires - now > 3_600_000) return appleCache.token;
  const iat = Math.floor(now / 1000);
  const exp = iat + 12 * 3600;
  const head = b64url(JSON.stringify({ alg: 'ES256', kid: config.keyId }));
  const body = b64url(JSON.stringify({ iss: config.teamId, iat, exp }));
  const signature = sign('sha256', Buffer.from(`${head}.${body}`), { key: config.privateKey, dsaEncoding: 'ieee-p1363' });
  const token = `${head}.${body}.${b64url(signature)}`;
  appleCache = { config, token, expires: exp * 1000 };
  return token;
}

const appleSong = (song, top) => {
  const attrs = song?.attributes;
  if (!attrs?.name || !attrs.artistName) return null;
  const catalog = song.relationships?.catalog?.data?.[0]?.attributes;
  return { isrc: attrs.isrc ?? catalog?.isrc ?? null, title: attrs.name, artist: attrs.artistName, url: attrs.url ?? catalog?.url ?? null, top };
};

/** Library songs (up to LIKED_LIMIT), recently played songs and the artists of heavy rotation. */
export async function appleLibrary(config, userToken) {
  const headers = { Authorization: `Bearer ${appleDeveloperToken(config)}`, 'Music-User-Token': userToken };
  const get = (path) => getJson(new URL(path, config.apiUrl), headers, 'Apple Music');
  const tracks = [];
  const artists = [];
  for (let offset = 0; offset < LIKED_LIMIT; offset += 100) {
    const page = await get(`/v1/me/library/songs?limit=100&offset=${offset}&include=catalog`);
    for (const song of page.data ?? []) tracks.push(appleSong(song, false));
    if (!page.next) break;
  }
  const recent = await get('/v1/me/recent/played/tracks?limit=30').catch(() => ({ data: [] }));
  for (const song of recent.data ?? []) tracks.push(appleSong(song, true));
  const heavy = await get('/v1/me/history/heavy-rotation?limit=10').catch(() => ({ data: [] }));
  for (const item of heavy.data ?? []) if (item.attributes?.artistName) artists.push({ name: item.attributes.artistName, top: true });
  return compact({ tracks: tracks.filter(Boolean), artists });
}

/** Keep only what matching needs, with each text cut to a sane length. */
function compact({ tracks, artists }) {
  const cut = (s, n) => String(s).slice(0, n);
  return {
    tracks: tracks.map((t) => ({ isrc: t.isrc ? cut(t.isrc, 20) : null, title: cut(t.title, 200), artist: cut(t.artist, 200), url: t.url ? cut(t.url, 300) : null, top: t.top })),
    artists: artists.map((a) => ({ name: cut(a.name, 200), top: a.top })),
  };
}
