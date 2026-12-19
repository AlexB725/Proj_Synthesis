import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, documentStats } from '../src/db.js';
import { processPdf } from '../src/pipeline.js';
import { MockProvider } from '../src/ai/mock.js';
import { ROOT } from '../src/config.js';

const sample = path.join(ROOT, 'samples', 'sample-textbook.pdf');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'math-pipeline-test-'));
  const db = openDb(path.join(dir, 'test.db'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return db;
}

const config = { chunkChars: 3500, contextChars: 900 };

test('полный конвейер: задачи, категории и сохранённый не-задачный текст', async (t) => {
  if (!fs.existsSync(sample)) {
    t.skip('нет samples/sample-textbook.pdf — запустите npm run sample');
    return;
  }

  const db = setup(t);
  const summary = await processPdf({
    filePath: sample,
    db,
    provider: new MockProvider(),
    config,
    options: {},
    log: () => {},
  });

  assert.equal(summary.inserted, 7);
  assert.equal(summary.tasksFound, 7);
  assert.equal(summary.duplicates, 0);
  assert.ok(summary.categoriesCreated.length >= 7);

  const rows = db.prepare('SELECT * FROM v_problems WHERE document_id = ?').all(summary.documentId);
  assert.equal(rows.length, 7);

  const paths = new Set(rows.map((r) => `${r.section} > ${r.topic} > ${r.subtopic}`));
  assert.ok(paths.has('Алгебра > Интегралы > Интегрирование рациональных дробей'));
  assert.ok(paths.has('Геометрия > Планиметрия > Треугольники'));

  for (const row of rows) {
    assert.ok(row.statement.length > 10);
    assert.ok(!/^\d+[.)]\s/.test(row.statement), 'номер задачи убран из условия');
    assert.notEqual(row.statement.trim(), '84', 'ответ не стал задачей');
  }

  const stats = documentStats(db, summary.documentId);
  assert.ok(stats.blocks.answers >= 5, 'ответы сохранены');
  assert.ok(stats.blocks.toc >= 5, 'оглавление сохранено');
  assert.ok(stats.blocks.text >= 5, 'теория сохранена');
  assert.ok(stats.blocks.heading >= 5);
});

test('повторный запуск не дублирует задачи', async (t) => {
  if (!fs.existsSync(sample)) {
    t.skip('нет samples/sample-textbook.pdf — запустите npm run sample');
    return;
  }

  const db = setup(t);
  const provider = new MockProvider();

  const first = await processPdf({ filePath: sample, db, provider, config, options: {}, log: () => {} });
  assert.equal(first.inserted, 7);

  const second = await processPdf({ filePath: sample, db, provider, config, options: {}, log: () => {} });
  assert.equal(second.inserted, 0);
  assert.equal(second.tasksFound, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM problems').get().n, 7);
});

test('--force переобрабатывает документ без дублей', async (t) => {
  if (!fs.existsSync(sample)) {
    t.skip('нет samples/sample-textbook.pdf — запустите npm run sample');
    return;
  }

  const db = setup(t);
  const provider = new MockProvider();

  await processPdf({ filePath: sample, db, provider, config, options: {}, log: () => {} });
  const forced = await processPdf({
    filePath: sample,
    db,
    provider,
    config,
    options: { force: true },
    log: () => {},
  });

  assert.equal(forced.inserted, 7);
  assert.equal(db.prepare('SELECT count(*) AS n FROM problems').get().n, 7);
});

test('без анализа структуры задачи всё равно классифицируются', async (t) => {
  if (!fs.existsSync(sample)) {
    t.skip('нет samples/sample-textbook.pdf — запустите npm run sample');
    return;
  }

  const db = setup(t);
  const summary = await processPdf({
    filePath: sample,
    db,
    provider: new MockProvider(),
    config,
    options: { skipAnalyze: true },
    log: () => {},
  });

  assert.equal(summary.inserted, 7);
  const rows = db.prepare('SELECT * FROM v_problems WHERE document_id = ?').all(summary.documentId);
  assert.ok(rows.every((r) => r.section && r.topic && r.subtopic));
});
