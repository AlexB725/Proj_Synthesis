import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CategoryResolver,
  createDocument,
  insertProblem,
  openDb,
} from '../src/db.js';

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'math-db-test-'));
  return { dir, db: openDb(path.join(dir, 'test.db')) };
}

test('категории создаются и переиспользуются без учёта регистра', (t) => {
  const { dir, db } = tempDb();
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const resolver = new CategoryResolver(db, { log: () => {} });
  const first = resolver.resolve({ section: 'Алгебра', topic: 'Интегралы', subtopic: 'Замены' });

  assert.ok(first.section.id && first.topic.id && first.subtopic.id);
  assert.equal(resolver.created.length, 3);

  const second = resolver.resolve({ section: 'АЛГЕБРА', topic: 'ИНТЕГРАЛ', subtopic: 'ЗАМЕНЫ' });
  assert.equal(second.section.id, first.section.id);
  assert.equal(second.topic.id, first.topic.id, '«Интеграл» переиспользует «Интегралы»');
  assert.equal(second.subtopic.id, first.subtopic.id);
  assert.equal(resolver.created.length, 3, 'новых категорий не появилось');

  const third = resolver.resolve({ section: 'Геометрия', topic: 'Интегралы', subtopic: 'Замены' });
  assert.notEqual(third.section.id, first.section.id);
  assert.notEqual(third.topic.id, first.topic.id, 'одноимённая тема в другом разделе — отдельная');
});

test('задачи дедуплицируются в пределах документа, но не между документами', (t) => {
  const { dir, db } = tempDb();
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const resolver = new CategoryResolver(db, { log: () => {} });
  const { subtopic } = resolver.resolve({ section: 'Алгебра', topic: 'Интегралы', subtopic: 'Замены' });

  const docA = createDocument(db, { sha256: 'a'.repeat(64), filename: 'a.pdf', title: 'Книга A' });
  const docB = createDocument(db, { sha256: 'b'.repeat(64), filename: 'b.pdf', title: 'Книга B' });

  const base = {
    subtopicId: subtopic.id,
    statement: 'Вычислите интеграл: ∫ (x² − 4) dx',
    documentId: docA.id,
  };

  const one = insertProblem(db, base);
  assert.equal(one.inserted, true);

  const twice = insertProblem(db, { ...base, statement: 'Вычислите интеграл: ∫(x²−4)dx' });
  assert.equal(twice.inserted, false);
  assert.equal(twice.duplicate, true);

  const otherBook = insertProblem(db, { ...base, documentId: docB.id });
  assert.equal(otherBook.inserted, true, 'в другом документе та же задача допустима');

  assert.equal(db.prepare('SELECT count(*) AS n FROM problems').get().n, 2);
});

test('ручные задачи без документа не ломают дедупликацию', (t) => {
  const { dir, db } = tempDb();
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const resolver = new CategoryResolver(db, { log: () => {} });
  const { subtopic } = resolver.resolve({ section: 'Алгебра', topic: 'Пределы', subtopic: 'Замечательные пределы' });

  const one = insertProblem(db, { subtopicId: subtopic.id, statement: 'Найдите lim x→0 sin(x)/x' });
  const two = insertProblem(db, { subtopicId: subtopic.id, statement: 'Найдите lim x→0 sin(x)/x' });
  assert.equal(one.inserted, true);
  assert.equal(two.inserted, true, 'без document_id дедупликация не применяется');
});
