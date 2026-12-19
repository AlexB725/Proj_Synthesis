// Слой базы данных: миграции, категории, задачи, документы.
// SQLite из Node (node:sqlite), без внешних зависимостей.

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';
import { cleanCategoryName, collapse, hashStatement, normKey, similarity } from './text.js';

export function openDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(fs.readFileSync(path.join(ROOT, 'schema.sql'), 'utf8'));
  migrate(db);
  return db;
}

export function migrate(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version    TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);

  const dir = path.join(ROOT, 'migrations');
  if (!fs.existsSync(dir)) return;

  const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    db.exec('BEGIN');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(file);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* транзакция уже закрыта */ }
      throw new Error(`Не удалось применить миграцию ${file}: ${error.message}`);
    }
  }
}

export function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Категории
// ---------------------------------------------------------------------------

// Находит категорию по нормализованному имени, при необходимости создаёт.
// Похожие названия (Интеграл / Интегралы) не дублируются, а переиспользуются.
export class CategoryResolver {
  constructor(db, { create = true, log = () => {} } = {}) {
    this.db = db;
    this.create = create;
    this.log = log;
    this.created = [];
    this.warnings = [];
    this.#reload();
  }

  #reload() {
    this.sections = this.db.prepare('SELECT id, name FROM sections').all();
    this.topics = this.db.prepare('SELECT id, section_id, name FROM topics').all();
    this.subtopics = this.db.prepare('SELECT id, topic_id, name FROM subtopics').all();

    this.sectionMap = new Map(this.sections.map((r) => [normKey(r.name), r]));
    this.topicMap = new Map(this.topics.map((r) => [`${r.section_id}|${normKey(r.name)}`, r]));
    this.subtopicMap = new Map(this.subtopics.map((r) => [`${r.topic_id}|${normKey(r.name)}`, r]));
  }

  #similar(rows, key) {
    if (key.length < 6) return null;
    let best = null;
    let bestScore = 0;
    for (const row of rows) {
      const score = similarity(normKey(row.name), key);
      if (score > bestScore) {
        bestScore = score;
        best = row;
      }
    }
    return bestScore >= 0.88 ? best : null;
  }

  #warn(message) {
    this.warnings.push(message);
    this.log(`! ${message}`);
  }

  #getSection(name) {
    const key = normKey(name);
    const hit = this.sectionMap.get(key);
    if (hit) return hit;

    const similar = this.#similar(this.sections, key);
    if (similar) {
      this.#warn(`Раздел «${name}» похож на «${similar.name}» — использую существующий`);
      return similar;
    }
    if (!this.create) throw new Error(`Раздел «${name}» не найден, создание новых категорий отключено`);

    const info = this.db.prepare('INSERT INTO sections (name) VALUES (?)').run(name);
    const row = { id: Number(info.lastInsertRowid), name };
    this.sections.push(row);
    this.sectionMap.set(key, row);
    this.created.push({ level: 'section', name });
    this.log(`+ раздел «${name}»`);
    return row;
  }

  #getTopic(sectionId, name) {
    const key = `${sectionId}|${normKey(name)}`;
    const hit = this.topicMap.get(key);
    if (hit) return hit;

    const siblings = this.topics.filter((t) => t.section_id === sectionId);
    const similar = this.#similar(siblings, normKey(name));
    if (similar) {
      this.#warn(`Тема «${name}» похожа на «${similar.name}» — использую существующую`);
      return similar;
    }
    if (!this.create) throw new Error(`Тема «${name}» не найдена, создание новых категорий отключено`);

    const info = this.db.prepare('INSERT INTO topics (section_id, name) VALUES (?, ?)').run(sectionId, name);
    const row = { id: Number(info.lastInsertRowid), section_id: sectionId, name };
    this.topics.push(row);
    this.topicMap.set(key, row);
    this.created.push({ level: 'topic', name, parent: this.sections.find((s) => s.id === sectionId)?.name });
    this.log(`+ тема «${name}»`);
    return row;
  }

  #getSubtopic(topicId, name) {
    const key = `${topicId}|${normKey(name)}`;
    const hit = this.subtopicMap.get(key);
    if (hit) return hit;

    const siblings = this.subtopics.filter((s) => s.topic_id === topicId);
    const similar = this.#similar(siblings, normKey(name));
    if (similar) {
      this.#warn(`Подтема «${name}» похожа на «${similar.name}» — использую существующую`);
      return similar;
    }
    if (!this.create) throw new Error(`Подтема «${name}» не найдена, создание новых категорий отключено`);

    const info = this.db.prepare('INSERT INTO subtopics (topic_id, name) VALUES (?, ?)').run(topicId, name);
    const row = { id: Number(info.lastInsertRowid), topic_id: topicId, name };
    this.subtopics.push(row);
    this.subtopicMap.set(key, row);
    this.created.push({ level: 'subtopic', name, parent: this.topics.find((t) => t.id === topicId)?.name });
    this.log(`+ подтема «${name}»`);
    return row;
  }

  // { section, topic, subtopic } -> строки БД. Пустые названия заменяются
  // нейтральными, чтобы задача не потерялась. При createSubtopic: false
  // подтема не создаётся, если её не предложили (этап анализа структуры).
  resolve(parts, { createSubtopic = true } = {}) {
    const sectionName = cleanCategoryName(parts.section) || 'Разное';
    const topicName = cleanCategoryName(parts.topic) || 'Общие темы';
    const subtopicName = cleanCategoryName(parts.subtopic);

    const section = this.#getSection(sectionName);
    const topic = this.#getTopic(section.id, topicName);

    if (!subtopicName && !createSubtopic) {
      return { section, topic, subtopic: null };
    }

    const subtopic = this.#getSubtopic(topic.id, subtopicName || 'Общие задачи');
    return { section, topic, subtopic };
  }

  // Плоский список для промпта: Раздел > Тема > Подтема.
  list() {
    const sections = new Map(this.sections.map((s) => [s.id, s]));
    const topics = new Map(this.topics.map((t) => [t.id, t]));
    const rows = [];
    for (const st of this.subtopics) {
      const topic = topics.get(st.topic_id);
      const section = topic ? sections.get(topic.section_id) : null;
      if (!section || !topic) continue;
      rows.push({ section: section.name, topic: topic.name, subtopic: st.name });
    }
    return rows;
  }
}

// ---------------------------------------------------------------------------
// Задачи
// ---------------------------------------------------------------------------

function normalizeDifficulty(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}

// Список изображений задачи: строки-адреса или объекты с полем path.
export function normalizeProblemImages(images) {
  if (!Array.isArray(images)) return [];
  const seen = new Set();
  const result = [];

  for (const item of images) {
    const value = typeof item === 'string' ? { path: item } : item;
    const ref = String(value?.path ?? value?.filename ?? '').trim();
    if (!ref || /[\r\n]/.test(ref) || seen.has(ref)) continue;
    seen.add(ref);
    result.push({ ...value, path: ref });
  }
  return result;
}

// Адреса изображений добавляются после текста задачи, по одному на строку.
// Формат строго <*Адрес*> — по нему адреса легко найти в statement.
export function appendImageRefs(statement, images) {
  const base = collapse(statement);
  const list = normalizeProblemImages(images);
  if (!list.length) return base;
  return `${base}\n${list.map((image) => `<*${image.path}*>`).join('\n')}`;
}

// Вставляет задачу, если такой же текст ещё не встречался в этом документе.
export function insertProblem(db, problem) {
  const baseStatement = collapse(problem.statement);
  if (baseStatement.length < 3) return { inserted: false, reason: 'empty' };

  const images = normalizeProblemImages(problem.images);
  const statement = appendImageRefs(baseStatement, images);
  // Хэш считается по тексту условия, без адресов картинок: так дубликаты
  // не зависят от папки, в которой лежит база.
  const hash = hashStatement(baseStatement);

  if (problem.documentId != null) {
    const existing = db
      .prepare('SELECT id FROM problems WHERE document_id = ? AND content_hash = ?')
      .get(problem.documentId, hash);
    if (existing) return { inserted: false, duplicate: true, id: existing.id };
  }

  return tx(db, () => {
    const info = db.prepare(`
      INSERT INTO problems (
        subtopic_id, statement, answer, solution, difficulty, source,
        document_id, page_from, page_to, task_number, content_hash, confidence
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      problem.subtopicId,
      statement,
      problem.answer ? collapse(problem.answer) : null,
      problem.solution ? collapse(problem.solution) : null,
      normalizeDifficulty(problem.difficulty),
      problem.source ?? null,
      problem.documentId ?? null,
      problem.pageFrom ?? null,
      problem.pageTo ?? null,
      problem.taskNumber ?? null,
      hash,
      Number.isFinite(Number(problem.confidence)) ? Number(problem.confidence) : null,
    );

    const id = Number(info.lastInsertRowid);
    if (images.length) {
      const insertImage = db.prepare(`
        INSERT OR IGNORE INTO problem_images
          (problem_id, document_id, page, filename, path, width, height, sha256)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const image of images) {
        insertImage.run(
          id,
          problem.documentId ?? null,
          image.page ?? null,
          image.filename ?? null,
          image.path,
          image.width ?? null,
          image.height ?? null,
          image.sha256 ?? null,
        );
      }
    }

    return { inserted: true, id };
  });
}

export function getProblemImages(db, problemId) {
  return db.prepare('SELECT * FROM problem_images WHERE problem_id = ? ORDER BY id').all(problemId);
}

// ---------------------------------------------------------------------------
// Документы
// ---------------------------------------------------------------------------

export function findDocumentByHash(db, sha256) {
  return db.prepare('SELECT * FROM documents WHERE sha256 = ?').get(sha256) ?? null;
}

export function getDocument(db, id) {
  return db.prepare('SELECT * FROM documents WHERE id = ?').get(id) ?? null;
}

export function listDocuments(db) {
  return db.prepare(`
    SELECT d.*,
           (SELECT count(*) FROM problems p WHERE p.document_id = d.id) AS problems,
           (SELECT count(*) FROM doc_blocks b WHERE b.document_id = d.id) AS blocks,
           (SELECT count(*) FROM doc_chunks c WHERE c.document_id = d.id AND c.status = 'done') AS chunks_done,
           (SELECT count(*) FROM doc_chunks c WHERE c.document_id = d.id) AS chunks_total
    FROM documents d
    ORDER BY d.id DESC
  `).all();
}

export function createDocument(db, { sha256, filename, title, pages = null }) {
  const info = db.prepare(
    'INSERT INTO documents (sha256, filename, title, pages) VALUES (?, ?, ?, ?)'
  ).run(sha256, filename, title, pages);
  return getDocument(db, Number(info.lastInsertRowid));
}

const DOCUMENT_FIELDS = new Set(['title', 'pages', 'status', 'analyzed_at', 'meta']);

export function updateDocument(db, id, fields) {
  const keys = Object.keys(fields).filter((k) => DOCUMENT_FIELDS.has(k));
  if (!keys.length) return;
  const assignments = keys.map((k) => `${k} = ?`).join(', ');
  db.prepare(`UPDATE documents SET ${assignments}, updated_at = datetime('now') WHERE id = ?`)
    .run(...keys.map((k) => fields[k]), id);
}

export function saveBlocks(db, documentId, blocks) {
  tx(db, () => {
    db.prepare('DELETE FROM doc_blocks WHERE document_id = ?').run(documentId);
    const insert = db.prepare(`
      INSERT INTO doc_blocks (document_id, block_index, page, kind, level, text, heading_path)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    blocks.forEach((block, index) => {
      insert.run(
        documentId,
        index,
        block.page,
        block.kind,
        block.level ?? null,
        block.text,
        JSON.stringify(block.path ?? []),
      );
    });
  });
}

export function getBlocks(db, documentId) {
  return db.prepare('SELECT * FROM doc_blocks WHERE document_id = ? ORDER BY block_index').all(documentId)
    .map((row) => ({
      ...row,
      path: row.heading_path ? JSON.parse(row.heading_path) : [],
    }));
}

export function countBlocks(db, documentId) {
  return db.prepare('SELECT count(*) AS n FROM doc_blocks WHERE document_id = ?').get(documentId).n;
}

export function saveChunks(db, documentId, chunks) {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO doc_chunks
      (document_id, chunk_index, page_from, page_to, text, heading_path, context_before)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  tx(db, () => {
    for (const chunk of chunks) {
      insert.run(
        documentId,
        chunk.index,
        chunk.pageFrom,
        chunk.pageTo,
        chunk.text,
        JSON.stringify(chunk.headingPath ?? []),
        chunk.contextBefore ?? null,
      );
    }
  });
}

export function getChunks(db, documentId, { status = null } = {}) {
  const sql = status
    ? 'SELECT * FROM doc_chunks WHERE document_id = ? AND status = ? ORDER BY chunk_index'
    : 'SELECT * FROM doc_chunks WHERE document_id = ? ORDER BY chunk_index';
  const rows = status ? db.prepare(sql).all(documentId, status) : db.prepare(sql).all(documentId);
  return rows.map((row) => ({
    ...row,
    headingPath: row.heading_path ? JSON.parse(row.heading_path) : [],
    contextBefore: row.context_before ?? '',
  }));
}

export function updateChunk(db, id, fields) {
  const allowed = new Set(['status', 'attempts', 'tasks_found', 'tasks_inserted', 'raw_response', 'error']);
  const keys = Object.keys(fields).filter((k) => allowed.has(k));
  if (!keys.length) return;
  const assignments = keys.map((k) => `${k} = ?`).join(', ');
  db.prepare(`UPDATE doc_chunks SET ${assignments}, updated_at = datetime('now') WHERE id = ?`)
    .run(...keys.map((k) => fields[k]), id);
}

// Изображения, извлечённые из документа (ещё до привязки к задачам).
export function saveDocumentImages(db, documentId, images) {
  tx(db, () => {
    db.prepare('DELETE FROM document_images WHERE document_id = ?').run(documentId);
    const insert = db.prepare(`
      INSERT INTO document_images
        (document_id, page, image_index, filename, path, width, height, bbox_top, bbox_bottom, sha256)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const image of images) {
      insert.run(
        documentId,
        image.page,
        image.index,
        image.filename,
        image.path,
        image.width ?? null,
        image.height ?? null,
        image.bbox?.top ?? image.bbox_top ?? null,
        image.bbox?.bottom ?? image.bbox_bottom ?? null,
        image.sha256 ?? null,
      );
    }
  });
}

export function getDocumentImages(db, documentId) {
  return db.prepare(
    'SELECT * FROM document_images WHERE document_id = ? ORDER BY page, image_index',
  ).all(documentId).map((row) => ({
    ...row,
    index: row.image_index,
    bbox: row.bbox_top != null ? { top: row.bbox_top, bottom: row.bbox_bottom } : null,
  }));
}

export function resetDocumentData(db, documentId) {
  tx(db, () => {
    db.prepare('DELETE FROM problems WHERE document_id = ?').run(documentId);
    db.prepare('DELETE FROM doc_chunks WHERE document_id = ?').run(documentId);
    db.prepare('DELETE FROM doc_blocks WHERE document_id = ?').run(documentId);
    db.prepare('DELETE FROM document_images WHERE document_id = ?').run(documentId);
    db.prepare('DELETE FROM category_proposals WHERE document_id = ?').run(documentId);
    db.prepare(`UPDATE documents
                   SET status = 'new', analyzed_at = NULL, updated_at = datetime('now')
                 WHERE id = ?`).run(documentId);
  });
}

export function recordProposal(db, documentId, { section, topic, subtopic, status, source }) {
  db.prepare(`
    INSERT INTO category_proposals (document_id, section, topic, subtopic, status, source)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(documentId, section, topic ?? null, subtopic ?? null, status, source ?? null);
}

export function documentStats(db, documentId) {
  const problems = db.prepare('SELECT count(*) AS n FROM problems WHERE document_id = ?').get(documentId).n;
  const kinds = db.prepare(`
    SELECT kind, count(*) AS n FROM doc_blocks WHERE document_id = ? GROUP BY kind
  `).all(documentId);
  const chunks = db.prepare(`
    SELECT status, count(*) AS n FROM doc_chunks WHERE document_id = ? GROUP BY status
  `).all(documentId);
  return {
    problems,
    blocks: Object.fromEntries(kinds.map((r) => [r.kind, r.n])),
    chunks: Object.fromEntries(chunks.map((r) => [r.status, r.n])),
  };
}

// ---------------------------------------------------------------------------
// Полная очистка данных
// ---------------------------------------------------------------------------

function categoryKey(name) {
  const key = normKey(name);
  // Если от названия не осталось букв/цифр, не сливаем разные странные имена.
  return key || `raw:${String(name ?? '').trim().toLocaleLowerCase('ru-RU')}`;
}

// Объединяет непустые описания дубликатов без повторов, сохраняя порядок.
function mergeDescriptions(rows) {
  const seen = new Set();
  const parts = [];
  for (const row of rows) {
    const raw = typeof row.description === 'string' ? row.description.trim() : '';
    if (!raw) continue;
    const key = categoryKey(raw);
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(raw);
  }
  return parts.length ? parts.join('\n') : null;
}

// Склеивает дубликаты категорий на каждом уровне по нормализованному имени:
// регистр, ё/е, пробелы и пунктуация не считают категории разными.
// Возвращает число удалённых дубликатов по уровням.
function dedupeCategories(db) {
  const sections = db.prepare('SELECT id, name, description, sort_order FROM sections ORDER BY id').all();
  const topics = db.prepare('SELECT id, section_id, name, description, sort_order FROM topics ORDER BY id').all();
  const subtopics = db.prepare('SELECT id, topic_id, name, description, sort_order FROM subtopics ORDER BY id').all();

  const groupBy = (rows, keyOf) => {
    const groups = new Map();
    for (const row of rows) {
      const key = keyOf(row);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    return groups;
  };

  const sectionGroups = groupBy(sections, (row) => categoryKey(row.name));
  const keptSections = [];
  const sectionIdMap = new Map();
  for (const group of sectionGroups.values()) {
    const canonical = { ...group[0], description: mergeDescriptions(group) };
    keptSections.push(canonical);
    for (const row of group) sectionIdMap.set(row.id, canonical.id);
  }

  const topicGroups = groupBy(
    topics.map((row) => ({ ...row, section_id: sectionIdMap.get(row.section_id) ?? row.section_id })),
    (row) => `${row.section_id}|${categoryKey(row.name)}`,
  );
  const keptTopics = [];
  const topicIdMap = new Map();
  for (const group of topicGroups.values()) {
    const canonical = { ...group[0], description: mergeDescriptions(group) };
    keptTopics.push(canonical);
    for (const row of group) topicIdMap.set(row.id, canonical.id);
  }

  const subtopicGroups = groupBy(
    subtopics.map((row) => ({ ...row, topic_id: topicIdMap.get(row.topic_id) ?? row.topic_id })),
    (row) => `${row.topic_id}|${categoryKey(row.name)}`,
  );
  const keptSubtopics = [];
  for (const group of subtopicGroups.values()) {
    keptSubtopics.push({ ...group[0], description: mergeDescriptions(group) });
  }

  const updateSection = db.prepare('UPDATE sections SET description = ? WHERE id = ?');
  for (const row of keptSections) updateSection.run(row.description, row.id);

  const updateTopic = db.prepare('UPDATE topics SET section_id = ?, description = ? WHERE id = ?');
  for (const row of keptTopics) updateTopic.run(row.section_id, row.description, row.id);

  const updateSubtopic = db.prepare('UPDATE subtopics SET topic_id = ?, description = ? WHERE id = ?');
  for (const row of keptSubtopics) updateSubtopic.run(row.topic_id, row.description, row.id);

  const deleteRows = (table, rows, kept) => {
    const keepIds = new Set(kept.map((row) => row.id));
    const statement = db.prepare(`DELETE FROM ${table} WHERE id = ?`);
    let removed = 0;
    for (const row of rows) {
      if (!keepIds.has(row.id)) {
        statement.run(row.id);
        removed++;
      }
    }
    return removed;
  };

  // Удаляем от листьев к корню: на parents висят FK ON DELETE RESTRICT.
  const merged = {
    subtopics: deleteRows('subtopics', subtopics, keptSubtopics),
    topics: deleteRows('topics', topics, keptTopics),
    sections: deleteRows('sections', sections, keptSections),
  };

  return {
    sections: keptSections.length,
    topics: keptTopics.length,
    subtopics: keptSubtopics.length,
    merged,
  };
}

function removeDirectoryContents(dir) {
  let removed = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      removed += removeDirectoryContents(full);
      fs.rmSync(full, { recursive: true, force: true });
    } else {
      fs.rmSync(full, { force: true });
      removed++;
    }
  }
  return removed;
}

function dbFilePath(db) {
  try {
    const rows = db.prepare('PRAGMA database_list').all();
    return rows.find((row) => row.name === 'main')?.file || null;
  } catch {
    return null;
  }
}

// Полная очистка данных одним вызовом:
// - удаляет все задачи, документы, блоки, фрагменты, предложения категорий и
//   привязки изображений;
// - оставляет только каталог категорий (разделы → темы → подтемы) с их
//   описаниями, склеивая дубликаты по нормализованному имени;
// - полностью очищает папку изображений <файл базы>.images;
// - сжимает файл базы (VACUUM).
//
// imagesDir можно передать явно; иначе он вычисляется из пути базы
// (dbPath или PRAGMA database_list).
export function clearAllData(db, { dbPath = null, imagesDir = null, vacuum = true } = {}) {
  const counts = tx(db, () => {
    const removeAll = (table) => Number(db.prepare(`DELETE FROM ${table}`).run().changes);
    // Сначала зависимые таблицы, потом documents — иначе CASCADE удалит
    // их сам и счётчики удалённых строк будут нулевыми.
    const removed = {
      problemImages: removeAll('problem_images'),
      problems: removeAll('problems'),
      documentImages: removeAll('document_images'),
      blocks: removeAll('doc_blocks'),
      chunks: removeAll('doc_chunks'),
      categoryProposals: removeAll('category_proposals'),
      documents: removeAll('documents'),
    };

    const hasSequence = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'",
    ).get();
    if (hasSequence) db.exec('DELETE FROM sqlite_sequence');

    const categories = dedupeCategories(db);
    return { removed, categories };
  });

  const basePath = dbPath ?? dbFilePath(db);
  const resolvedImagesDir = imagesDir ?? (basePath ? `${basePath}.images` : null);
  let imagesRemoved = 0;
  if (resolvedImagesDir && fs.existsSync(resolvedImagesDir)) {
    imagesRemoved = removeDirectoryContents(resolvedImagesDir);
  }

  if (vacuum) db.exec('VACUUM');

  return {
    removed: counts.removed,
    categories: counts.categories,
    imagesDir: resolvedImagesDir,
    imagesRemoved,
    vacuumed: Boolean(vacuum),
  };
}
