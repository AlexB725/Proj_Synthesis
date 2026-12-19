// Читает базу данных и сохраняет снимок web/archive-data.js, чтобы страницу
// можно было открыть напрямую как файл (file://), без запуска сервера.
// Запуск вручную: node web/export-data.mjs  (или npm run web:build)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

export const WEB_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(WEB_DIR, '..');

function loadDotEnv() {
  const values = {};
  const file = path.join(PROJECT_ROOT, '.env');
  if (!fs.existsSync(file)) return values;

  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!match) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value;
  }
  return values;
}

export function resolveDbPath() {
  const dotEnv = loadDotEnv();
  const raw = process.env.DB_PATH ?? dotEnv.DB_PATH ?? path.join('data', 'math.db');
  return path.resolve(PROJECT_ROOT, raw);
}

export function readProblems(dbPath) {
  if (!fs.existsSync(dbPath)) {
    throw new Error(`База данных не найдена: ${dbPath}`);
  }

  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch (error) {
    throw new Error(`Нет доступа к базе данных ${dbPath}: ${error.message}`);
  }

  try {
    return db.prepare(`
      SELECT
        p.id,
        p.statement,
        p.answer,
        p.solution,
        p.difficulty,
        p.source,
        p.document_id,
        p.page_from,
        p.page_to,
        p.task_number,
        p.confidence,
        p.created_at,
        p.updated_at,
        st.id   AS subtopic_id,
        st.name AS subtopic,
        t.id    AS topic_id,
        t.name  AS topic,
        s.id    AS section_id,
        s.name  AS section
      FROM problems p
      JOIN subtopics st ON st.id = p.subtopic_id
      JOIN topics    t  ON t.id  = st.topic_id
      JOIN sections  s  ON s.id  = t.section_id
      ORDER BY s.sort_order, s.name,
               t.sort_order, t.name,
               st.sort_order, st.name,
               p.id
    `).all();
  } finally {
    db.close();
  }
}

const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
};

function collectImageRefs(problemList) {
  const refs = new Set();
  const regex = /<\*([^*\n]+)\*>/g;
  for (const problem of problemList) {
    const text = String(problem.statement ?? '');
    regex.lastIndex = 0;
    let match;
    while ((match = regex.exec(text)) !== null) {
      const ref = match[1].trim();
      if (ref) refs.add(ref);
    }
  }
  return refs;
}

// Встраивает картинки задач в снимок как data URL, чтобы страница работала
// при открытии файла без сервера и без доступа к соседним папкам.
// Берутся только файлы из папки <файл базы>.images.
function readEmbeddedImages(dbPath, problemList) {
  const dbDir = path.dirname(dbPath);
  const imagesDir = path.resolve(`${dbPath}.images`);
  const images = {};

  for (const ref of collectImageRefs(problemList)) {
    if (ref.includes('\0')) continue;
    const candidate = path.resolve(dbDir, ref);
    const rel = path.relative(imagesDir, candidate);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;

    const mime = IMAGE_MIME[path.extname(candidate).toLowerCase()];
    if (!mime) continue;

    try {
      const stats = fs.statSync(candidate);
      if (!stats.isFile() || stats.size === 0) continue;
      const base64 = fs.readFileSync(candidate).toString('base64');
      images[ref] = `data:${mime};base64,${base64}`;
    } catch {
      // Файла нет — в офлайн-режиме кнопка покажет ошибку загрузки.
    }
  }

  return images;
}

// Пишет web/archive-data.js. imageBase — путь от web/ к папке с базой,
// а images — встроенные data URL картинок для автономного открытия файла.
export function writeArchiveData({
  dbPath = resolveDbPath(),
  webDir = WEB_DIR,
  problems = null,
  embedImages = true,
  generatedAt = new Date().toISOString(),
} = {}) {
  const problemList = problems ?? readProblems(dbPath);
  const dbDir = path.dirname(dbPath);
  const relative = path.relative(webDir, dbDir).split(path.sep).join('/');
  const imageBase = relative ? `${relative}/` : '';
  const images = embedImages ? readEmbeddedImages(dbPath, problemList) : {};

  const payload = {
    generatedAt,
    dbPath,
    imageBase,
    images,
    problems: problemList,
  };

  const json = JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

  const content = [
    '// Снимок базы данных для открытия web/index.html напрямую (без сервера).',
    '// Обновляется командой npm run web:build или автоматически при работе сервера.',
    `window.ARCHIVE_DATA = ${json};`,
    '',
  ].join('\n');

  fs.writeFileSync(path.join(webDir, 'archive-data.js'), content, 'utf8');
  return payload;
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  try {
    const dbPath = resolveDbPath();
    const data = writeArchiveData({ dbPath });
    console.log(`Снимок обновлён: ${path.join(WEB_DIR, 'archive-data.js')}`);
    console.log(`База данных: ${dbPath}`);
    console.log(`Задач в снимке: ${data.problems.length}, встроено картинок: ${Object.keys(data.images).length}`);
  } catch (error) {
    console.error(`Ошибка: ${error.message}`);
    process.exitCode = 1;
  }
}
