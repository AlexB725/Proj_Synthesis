// Необязательный помощник: создаёт data/math.db из schema.sql и seed.sql.
// Нужен только потому, что в системе может не быть sqlite3 CLI.
// Подойдёт любой другой клиент SQLite (DB Browser, DBeaver, Python и т.д.).
//
// Запуск:  node init_db.js
// Пересоздать с нуля: удалите data/math.db и запустите снова.

import fs from 'node:fs';
import path from 'node:path';
import { openDb } from './src/db.js';
import { ROOT } from './src/config.js';

const dbPath = path.join(ROOT, 'data', 'math.db');
const db = openDb(dbPath);
db.exec(fs.readFileSync(path.join(ROOT, 'seed.sql'), 'utf8'));

const stat = db
  .prepare(`SELECT
              (SELECT count(*) FROM sections)   AS sections,
              (SELECT count(*) FROM topics)     AS topics,
              (SELECT count(*) FROM subtopics)  AS subtopics,
              (SELECT count(*) FROM problems)   AS problems`)
  .get();

console.log(`Готово: ${dbPath}`);
console.log(`Разделов: ${stat.sections}, тем: ${stat.topics}, подтем: ${stat.subtopics}, задач: ${stat.problems}`);

db.close();
