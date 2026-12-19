import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  clearAllData,
  createDocument,
  insertProblem,
  openDb,
  recordProposal,
  saveBlocks,
  saveChunks,
  saveDocumentImages,
} from '../src/db.js';

function count(db, table) {
  return db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
}

test('clearAllData очищает задачи, документы и картинки, оставляя только категории без дубликатов', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'math-clear-test-'));
  const dbPath = path.join(dir, 'test.db');
  const db = openDb(dbPath);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  // Разделы: три записи, которые после нормализации — один «Алгебра».
  const secAlg = Number(db.prepare("INSERT INTO sections (name, sort_order) VALUES ('Алгебра', 1)").run().lastInsertRowid);
  const secAlgDup = Number(db.prepare(
    "INSERT INTO sections (name, description, sort_order) VALUES ('алгебра', 'Раздел алгебры', 5)",
  ).run().lastInsertRowid);
  const secAlgDup2 = Number(db.prepare(
    "INSERT INTO sections (name, description, sort_order) VALUES ('Алгебра.', 'Основной раздел', 9)",
  ).run().lastInsertRowid);
  const secGeom = Number(db.prepare(
    "INSERT INTO sections (name, description, sort_order) VALUES ('Геометрия', 'Геометрия', 2)",
  ).run().lastInsertRowid);

  // Темы: дубликаты под разными записями одного раздела должны склеиться.
  const topicInt = Number(db.prepare(
    "INSERT INTO topics (section_id, name) VALUES (?, 'Интегралы')",
  ).run(secAlg).lastInsertRowid);
  const topicIntDup = Number(db.prepare(
    "INSERT INTO topics (section_id, name, description) VALUES (?, 'интегралы', 'Тема интегралов')",
  ).run(secAlgDup).lastInsertRowid);
  const topicEq = Number(db.prepare(
    "INSERT INTO topics (section_id, name) VALUES (?, 'Уравнения')",
  ).run(secAlg).lastInsertRowid);
  const topicEqDup = Number(db.prepare(
    "INSERT INTO topics (section_id, name) VALUES (?, 'уравнения.')",
  ).run(secAlgDup2).lastInsertRowid);
  // Одноимённая тема в другом разделе — не дубликат.
  const topicGeomInt = Number(db.prepare(
    "INSERT INTO topics (section_id, name) VALUES (?, 'Интегралы')",
  ).run(secGeom).lastInsertRowid);
  const topicPlan = Number(db.prepare(
    "INSERT INTO topics (section_id, name) VALUES (?, 'Планиметрия')",
  ).run(secGeom).lastInsertRowid);

  // Подтемы: дубликаты под склеиваемыми темами, но не под одноимённой темой другого раздела.
  const suba = Number(db.prepare(
    "INSERT INTO subtopics (topic_id, name, description) VALUES (?, 'Замена переменной', 'Метод замены')",
  ).run(topicInt).lastInsertRowid);
  const subDup = Number(db.prepare(
    "INSERT INTO subtopics (topic_id, name, description) VALUES (?, 'замена переменной', 'Ещё описание')",
  ).run(topicIntDup).lastInsertRowid);
  const subParts = Number(db.prepare(
    "INSERT INTO subtopics (topic_id, name) VALUES (?, 'Интегрирование по частям')",
  ).run(topicIntDup).lastInsertRowid);
  const subEq = Number(db.prepare(
    "INSERT INTO subtopics (topic_id, name) VALUES (?, 'Квадратные уравнения')",
  ).run(topicEq).lastInsertRowid);
  const subEqDup = Number(db.prepare(
    "INSERT INTO subtopics (topic_id, name) VALUES (?, 'квадратные уравнения')",
  ).run(topicEqDup).lastInsertRowid);
  const subGeom = Number(db.prepare(
    "INSERT INTO subtopics (topic_id, name) VALUES (?, 'Треугольники')",
  ).run(topicPlan).lastInsertRowid);
  const subGeomInt = Number(db.prepare(
    "INSERT INTO subtopics (topic_id, name) VALUES (?, 'Замена переменной')",
  ).run(topicGeomInt).lastInsertRowid);

  const doc = createDocument(db, { sha256: 'a'.repeat(64), filename: 'book.pdf', title: 'Book' });
  saveBlocks(db, doc.id, [{ page: 1, kind: 'text', text: '1. Test problem', path: [] }]);
  saveChunks(db, doc.id, [{
    index: 0, pageFrom: 1, pageTo: 1, text: '1. Test problem', headingPath: [], contextBefore: '',
  }]);
  saveDocumentImages(db, doc.id, [{
    page: 1,
    index: 1,
    filename: 'd1-p0001-img1.png',
    path: 'test.db.images/d1-p0001-img1.png',
    width: 10,
    height: 10,
    bbox: { top: 1, bottom: 2 },
    sha256: 'x',
  }]);
  recordProposal(db, doc.id, {
    section: 'Алгебра', topic: 'Интегралы', subtopic: 'Замена переменной', status: 'matched', source: 'test',
  });
  const inserted = insertProblem(db, {
    subtopicId: suba,
    statement: '1. Test problem',
    documentId: doc.id,
    taskNumber: '1',
    images: [{ path: 'test.db.images/d1-p0001-img1.png', page: 1, filename: 'd1-p0001-img1.png' }],
  });
  assert.equal(inserted.inserted, true);
  assert.equal(count(db, 'problems'), 1);
  assert.equal(count(db, 'problem_images'), 1);

  const imagesDir = `${dbPath}.images`;
  fs.mkdirSync(path.join(imagesDir, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(imagesDir, 'a.png'), 'a');
  fs.writeFileSync(path.join(imagesDir, 'nested', 'b.png'), 'b');

  const result = clearAllData(db);

  assert.equal(result.removed.problems, 1);
  assert.equal(result.removed.documents, 1);
  assert.equal(result.removed.blocks, 1);
  assert.equal(result.removed.chunks, 1);
  assert.equal(result.removed.categoryProposals, 1);
  assert.equal(result.removed.documentImages, 1);
  assert.equal(result.removed.problemImages, 1);
  assert.equal(result.vacuumed, true);

  for (const table of [
    'problems', 'problem_images', 'documents', 'doc_blocks', 'doc_chunks',
    'category_proposals', 'document_images',
  ]) {
    assert.equal(count(db, table), 0, `таблица ${table} пуста`);
  }

  // В базе остались только категории трёх уровней.
  assert.equal(count(db, 'sections'), 2);
  assert.equal(count(db, 'topics'), 4);
  assert.equal(count(db, 'subtopics'), 5);
  assert.ok(count(db, 'schema_migrations') >= 3, 'служебные миграции не удалены');

  const sections = db.prepare('SELECT * FROM sections ORDER BY id').all();
  const algebra = sections.find((row) => row.id === secAlg);
  assert.ok(algebra, 'оставлена первая запись раздела');
  assert.equal(algebra.description, 'Раздел алгебры\nОсновной раздел');
  assert.ok(!sections.some((row) => [secAlgDup, secAlgDup2].includes(row.id)));

  const topics = db.prepare('SELECT * FROM topics ORDER BY id').all();
  const integrals = topics.find((row) => row.id === topicInt);
  assert.equal(integrals.section_id, secAlg);
  assert.equal(integrals.description, 'Тема интегралов');
  assert.ok(!topics.some((row) => [topicIntDup, topicEqDup].includes(row.id)));
  assert.equal(topics.filter((row) => row.section_id === secAlg).length, 2);
  assert.equal(topics.filter((row) => row.section_id === secGeom).length, 2);
  assert.ok(topics.some((row) => row.id === topicGeomInt && row.section_id === secGeom));

  const subtopics = db.prepare('SELECT * FROM subtopics ORDER BY id').all();
  const replacement = subtopics.find((row) => row.id === suba);
  assert.equal(replacement.topic_id, topicInt);
  assert.equal(replacement.description, 'Метод замены\nЕщё описание');
  assert.ok(!subtopics.some((row) => [subDup, subEqDup].includes(row.id)));
  assert.ok(subtopics.some((row) => row.id === subParts && row.topic_id === topicInt));
  assert.ok(subtopics.some((row) => row.id === subEq && row.topic_id === topicEq));
  assert.ok(subtopics.some((row) => row.id === subGeom && row.topic_id === topicPlan));
  assert.ok(subtopics.some((row) => row.id === subGeomInt && row.topic_id === topicGeomInt));

  assert.deepEqual(result.categories, {
    sections: 2,
    topics: 4,
    subtopics: 5,
    merged: { subtopics: 2, topics: 2, sections: 2 },
  });

  // Папка изображений полностью очищена, но осталась на месте.
  assert.ok(fs.existsSync(imagesDir));
  assert.deepEqual(fs.readdirSync(imagesDir), []);
  assert.equal(result.imagesRemoved, 2);

  // Повторный вызов безопасен и ничего не портит.
  const again = clearAllData(db);
  assert.equal(again.imagesRemoved, 0);
  assert.equal(again.removed.problems, 0);
  assert.deepEqual(again.categories.merged, { subtopics: 0, topics: 0, sections: 0 });
  assert.equal(count(db, 'sections'), 2);
  assert.equal(count(db, 'topics'), 4);
  assert.equal(count(db, 'subtopics'), 5);
});
