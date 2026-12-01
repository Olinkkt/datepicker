// A consistent copy of the database while the app runs: node src/backup.js [target]
// (in Docker: docker compose exec app node src/backup.js, then docker compose cp app:/data/backup.db .)
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dataDir = process.env.DATA_DIR || path.resolve(import.meta.dirname, '..', 'data');
const source = process.env.DATABASE_FILE || path.join(dataDir, 'datepicker.db');
const target = path.resolve(process.argv[2] || path.join(dataDir, 'backup.db'));

const db = new DatabaseSync(source, { readOnly: true });
db.prepare('VACUUM INTO ?').run(target);
db.close();
console.log(`Záloha: ${target}`);
