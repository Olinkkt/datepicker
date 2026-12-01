import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, createStore } from './src/app.js';

const root = path.dirname(fileURLToPath(import.meta.url));

// Settings that must not be in git (the password) live in .env; see .env.example. A .env.local (for a test
// password on your own computer) is read first, and a file never overrides what is already set, so it wins.
for (const file of ['.env.local', '.env']) {
  try {
    process.loadEnvFile(path.join(root, file));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}
const port = Number(process.env.PORT) || 3000;
const dataFile = process.env.DATA_FILE || path.join(root, 'data', 'db.json');

const password = process.env.APP_PASSWORD || null;
const trustProxy = process.env.TRUST_PROXY === '1';
// `npm run dev` (or DEV_TOOLS=1) turns on the dev menu's reset endpoints. Never on a real server.
const devTools = process.argv.includes('--dev') || process.env.DEV_TOOLS === '1';
if (!password && process.env.ALLOW_NO_PASSWORD !== '1') {
  console.error('APP_PASSWORD není nastavené, takže se aplikace nespustí (viz .env.example).');
  console.error('Bez hesla ji spustíš jen s ALLOW_NO_PASSWORD=1.');
  process.exit(1);
}

const store = await createStore(dataFile);
const server = http.createServer(createApp(store, { password, trustProxy, devTools }));

server.listen(port, () => {
  console.log(`Kebábkův date picker běží na http://localhost:${port}`);
  if (devTools) console.warn('Dev nástroje jsou zapnuté (klávesa ` v aplikaci). Nespouštěj takhle ostrý server.');
  if (!password) console.warn('Pozor: aplikace běží bez hesla (ALLOW_NO_PASSWORD=1).');
});

async function shutdown() {
  server.close();
  await store.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
