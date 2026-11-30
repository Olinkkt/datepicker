import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, createStore } from './src/app.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT) || 3000;
const dataFile = process.env.DATA_FILE || path.join(root, 'data', 'db.json');

const store = await createStore(dataFile);
const server = http.createServer(createApp(store));

server.listen(port, () => {
  console.log(`Kebábkův date picker běží na http://localhost:${port}`);
});

async function shutdown() {
  server.close();
  await store.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
