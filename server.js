import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, createStore } from './src/app.js';
import { musicConfig } from './src/music.js';

const root = path.dirname(fileURLToPath(import.meta.url));

// Settings that must not be in git (Spotify / Apple Music) live in .env; see .env.example.
try {
  process.loadEnvFile(path.join(root, '.env'));
} catch (err) {
  if (err.code !== 'ENOENT') throw err;
}
const port = Number(process.env.PORT) || 3000;
const dataFile = process.env.DATA_FILE || path.join(root, 'data', 'db.json');

const store = await createStore(dataFile);
const music = musicConfig(process.env);
const server = http.createServer(createApp(store, { music }));

server.listen(port, () => {
  console.log(`Kebábkův date picker běží na http://localhost:${port}`);
  const on = [music.spotify && 'Spotify', music.apple && 'Apple Music'].filter(Boolean);
  console.log(on.length ? `Hudba: ${on.join(' a ')} zapnuto.` : 'Hudba: Spotify ani Apple Music nejsou nastavené (viz .env.example).');
});

async function shutdown() {
  server.close();
  await store.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
