import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, createStore } from './src/app.js';

const root = path.dirname(fileURLToPath(import.meta.url));

// Settings that must not be in git (the password) live in .env; see .env.example.
try {
  process.loadEnvFile(path.join(root, '.env'));
} catch (err) {
  if (err.code !== 'ENOENT') throw err;
}
const port = Number(process.env.PORT) || 3000;
const dataFile = process.env.DATA_FILE || path.join(root, 'data', 'db.json');

const store = await createStore(dataFile);
const password = process.env.APP_PASSWORD || null;
const server = http.createServer(createApp(store, { password }));

server.listen(port, () => {
  console.log(`Kebábkův date picker běží na http://localhost:${port}`);
  if (!password) console.warn('Pozor: APP_PASSWORD není nastavené, aplikace je bez hesla (viz .env.example).');
});

async function shutdown() {
  server.close();
  await store.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
