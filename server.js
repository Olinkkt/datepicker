import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, createStore } from './src/app.js';

const root = path.dirname(fileURLToPath(import.meta.url));

// Settings that must not be in git (the invite code) live in .env; see .env.example. A .env.local (for a test
// invite code on your own computer) is read first, and a file never overrides what is already set, so it wins.
for (const file of ['.env.local', '.env']) {
  try {
    process.loadEnvFile(path.join(root, file));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}
const port = Number(process.env.PORT) || 3000;
const dataDir = process.env.DATA_DIR || path.join(root, 'data');
const dbFile = process.env.DATABASE_FILE || path.join(dataDir, 'datepicker.db');
// the JSON file older versions kept: read once into an empty database, then left alone as a backup
const oldFile = process.env.DATA_FILE || path.join(dataDir, 'db.json');

// signing up asks for this code (APP_PASSWORD was the shared password before accounts; it still works as the code)
const inviteCode = process.env.INVITE_CODE || process.env.APP_PASSWORD || null;
const trustProxy = process.env.TRUST_PROXY === '1';
// `npm run dev` (or DEV_TOOLS=1) turns on the dev menu's reset endpoints. Never on a real server.
const devTools = process.argv.includes('--dev') || process.env.DEV_TOOLS === '1';
if (!inviteCode && process.env.ALLOW_OPEN_SIGNUP !== '1') {
  console.error('INVITE_CODE není nastavený, takže se aplikace nespustí (viz .env.example).');
  console.error('Registraci bez kódu pustíš jen s ALLOW_OPEN_SIGNUP=1.');
  process.exit(1);
}

const store = await createStore(dbFile, { importFrom: oldFile });
const server = http.createServer(createApp(store, { inviteCode, trustProxy, devTools }));

server.listen(port, () => {
  console.log(`Kebábkův date picker běží na http://localhost:${port}`);
  if (devTools) console.warn('Dev nástroje jsou zapnuté (klávesa ` v aplikaci). Nespouštěj takhle ostrý server.');
  if (!inviteCode) console.warn('Pozor: registrace je otevřená komukoli (ALLOW_OPEN_SIGNUP=1).');
});

async function shutdown() {
  server.close();
  await store.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
