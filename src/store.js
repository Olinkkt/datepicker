// The data lives in one SQLite file (node:sqlite, built into Node). Each couple, group or double date is one row
// holding its JSON, kept in memory as store.data.couples and written back on every save. Accounts, login sessions
// and who is who in which space are real tables.
// Only one process may use a database file: another one would hold its own copy of the spaces and overwrite them.
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateData } from './migrate.js';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS spaces (
    code TEXT PRIMARY KEY,
    data TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
  -- which person (member) of a couple or group an account is; double dates go through the account's couple
  CREATE TABLE IF NOT EXISTS memberships (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    member_id TEXT NOT NULL,
    PRIMARY KEY (user_id, code),
    UNIQUE (code, member_id)
  );
`;

/**
 * `file`: the SQLite file, or null for an in-memory database (tests).
 * `importFrom`: the JSON file older versions kept; read once into an empty database and left where it is.
 */
export async function createStore(file, { importFrom = null } = {}) {
  if (file) await mkdir(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file ?? ':memory:');
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);

  const data = { couples: {} };
  const written = new Map(); // code -> the JSON last written, so a save writes only what changed
  for (const row of db.prepare('SELECT code, data FROM spaces').all()) {
    data.couples[row.code] = JSON.parse(row.data);
    written.set(row.code, row.data);
  }

  let imported = 0;
  if (!written.size && importFrom) {
    try {
      const old = JSON.parse(await readFile(importFrom, 'utf8'));
      Object.assign(data.couples, old.couples ?? {});
      imported = Object.keys(data.couples).length;
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  const upsert = db.prepare('INSERT INTO spaces (code, data) VALUES (?, ?) ON CONFLICT(code) DO UPDATE SET data = excluded.data');
  const remove = db.prepare('DELETE FROM spaces WHERE code = ?');
  const dropMemberships = db.prepare('DELETE FROM memberships WHERE code = ?');

  function flush() {
    db.exec('BEGIN');
    try {
      for (const [code, space] of Object.entries(data.couples)) {
        const json = JSON.stringify(space);
        if (written.get(code) === json) continue;
        upsert.run(code, json);
        written.set(code, json);
      }
      for (const code of written.keys()) {
        if (Object.hasOwn(data.couples, code)) continue;
        remove.run(code);
        dropMemberships.run(code);
        written.delete(code);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  // schedules saved by the first version (hour slots) are converted to time ranges once
  const converted = migrateData(data);
  if (imported || converted) flush();
  if (imported) console.log(`Načteno ${imported} párů a skupin z ${path.basename(importFrom)} (soubor zůstává jako záloha).`);
  if (converted) console.log(`Převedeno ${converted} rozvrhů na nový formát.`);

  const q = {
    userById: db.prepare('SELECT id, username, name, password_hash AS passwordHash FROM users WHERE id = ?'),
    userByName: db.prepare('SELECT id, username, name, password_hash AS passwordHash FROM users WHERE username = ?'),
    addUser: db.prepare('INSERT INTO users (id, username, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)'),
    addSession: db.prepare('INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)'),
    session: db.prepare('SELECT user_id AS userId FROM sessions WHERE id_hash = ? AND expires_at > ?'),
    dropSession: db.prepare('DELETE FROM sessions WHERE id_hash = ?'),
    pruneSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
    membershipsOf: db.prepare('SELECT code, member_id AS memberId FROM memberships WHERE user_id = ? ORDER BY code'),
    owner: db.prepare('SELECT user_id AS userId FROM memberships WHERE code = ? AND member_id = ?'),
    link: db.prepare('INSERT INTO memberships (user_id, code, member_id) VALUES (?, ?, ?)'),
    unlink: db.prepare('DELETE FROM memberships WHERE user_id = ? AND code = ?'),
  };

  return {
    data,
    db,
    /** Writes every space that changed since the last save, in one transaction. */
    save: flush,
    users: {
      byId: (id) => q.userById.get(id) ?? null,
      byUsername: (username) => q.userByName.get(username) ?? null,
      add: ({ id, username, name, passwordHash }) => q.addUser.run(id, username, name, passwordHash, new Date().toISOString()),
    },
    sessions: {
      add(idHash, userId, expiresAt) {
        q.pruneSessions.run(Date.now());
        q.addSession.run(idHash, userId, expiresAt);
      },
      userOf: (idHash) => q.session.get(idHash, Date.now())?.userId ?? null,
      remove: (idHash) => q.dropSession.run(idHash),
    },
    memberships: {
      /** [{ code, memberId }] for the account's couples and groups. */
      of: (userId) => q.membershipsOf.all(userId).map((r) => ({ ...r })),
      owner: (code, memberId) => q.owner.get(code, memberId)?.userId ?? null,
      link: (userId, code, memberId) => q.link.run(userId, code, memberId),
      unlink: (userId, code) => q.unlink.run(userId, code),
    },
    async close() {
      flush();
      db.close();
    },
  };
}
