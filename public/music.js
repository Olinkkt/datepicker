// Matching two people's music: shared songs and artists. Shared by the server and the Node tests.
// A library is { tracks: [{ isrc, title, artist, url, top }], artists: [{ name, top }] }; `top` marks what
// someone plays most, not just has saved.

export const SERVICES = ['spotify', 'apple'];
export const SERVICE_NAMES = { spotify: 'Spotify', apple: 'Apple Music' };

const fold = (s) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
const words = (s) => s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** "Song (feat. X) - Remastered 2011" and "song" are the same song. */
export function titleKey(title) {
  const plain = fold(title);
  const core = words(plain.replace(/\s*[([].*?[)\]]/g, '').replace(/\s+-\s+.*$/, ''));
  return core || words(plain);
}

/** "The Beatles", "Beatles" and "beatles" are the same artist; "X feat. Y" is X. */
export function artistKey(name) {
  return words(fold(name).replace(/^the\s+/, '').replace(/\s+(feat\.?|ft\.?|featuring)\s.*$/, ''));
}

export const trackKey = (t) => `${titleKey(t.title)}|${artistKey(t.artist)}`;

/** Put one person's libraries (one per service) together. */
export function mergeLibraries(libraries) {
  const list = libraries.filter(Boolean);
  return { tracks: list.flatMap((l) => l.tracks ?? []), artists: list.flatMap((l) => l.artists ?? []) };
}

function artistsOf(lib) {
  const out = new Map(); // key -> { name, top }
  const add = (name, top) => {
    const key = artistKey(name);
    if (!key) return;
    const known = out.get(key);
    if (known) known.top ||= top;
    else out.set(key, { name, top });
  };
  for (const a of lib.artists ?? []) add(a.name, Boolean(a.top));
  for (const t of lib.tracks ?? []) add(t.artist, false);
  return out;
}

/**
 * What two libraries have in common: songs (by ISRC, else by title and artist), artists, and a rough
 * taste score in percent (shared artists out of the smaller collection).
 */
export function compareMusic(a, b) {
  const index = new Map();
  for (const t of a.tracks ?? []) {
    const key = `k:${trackKey(t)}`;
    if (!index.has(key)) index.set(key, t);
    if (t.isrc && !index.has(`i:${t.isrc}`)) index.set(`i:${t.isrc}`, t);
  }
  const seen = new Map();
  for (const t of b.tracks ?? []) {
    const mine = (t.isrc && index.get(`i:${t.isrc}`)) || index.get(`k:${trackKey(t)}`);
    if (!mine) continue;
    const key = trackKey(mine);
    const known = seen.get(key);
    if (known) {
      known.topA ||= Boolean(mine.top);
      known.topB ||= Boolean(t.top);
      known.urlB ||= t.url ?? null;
      continue;
    }
    seen.set(key, { title: mine.title, artist: mine.artist, urlA: mine.url ?? null, urlB: t.url ?? null, topA: Boolean(mine.top), topB: Boolean(t.top) });
  }
  const rank = (t) => (t.topA && t.topB ? 0 : t.topA || t.topB ? 1 : 2);
  const tracks = [...seen.values()].sort((x, y) => rank(x) - rank(y) || x.title.localeCompare(y.title, 'cs'));

  const artistsA = artistsOf(a);
  const artistsB = artistsOf(b);
  const songsBy = new Map();
  for (const t of tracks) songsBy.set(artistKey(t.artist), (songsBy.get(artistKey(t.artist)) ?? 0) + 1);
  const artists = [...artistsA]
    .filter(([key]) => artistsB.has(key))
    .map(([key, x]) => ({ name: x.name, topA: x.top, topB: artistsB.get(key).top, songs: songsBy.get(key) ?? 0 }))
    .sort((x, y) => Number(y.topA && y.topB) - Number(x.topA && x.topB) || y.songs - x.songs || x.name.localeCompare(y.name, 'cs'));

  const smaller = Math.min(artistsA.size, artistsB.size);
  const score = smaller ? Math.round((100 * artists.length) / smaller) : 0;
  return { tracks, artists, score };
}
