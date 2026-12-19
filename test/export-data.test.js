import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { insertProblem, openDb } from '../src/db.js';
import { writeArchiveData } from '../web/export-data.mjs';

function loadSnapshot(file) {
  const context = { window: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context);
  return context.window.ARCHIVE_DATA;
}

test('снимок для открытия файла содержит задачи и встроенные картинки', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'math-export-test-'));
  const dbPath = path.join(dir, 'data', 'test.db');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.mkdirSync(path.join(dir, 'web'), { recursive: true });
  const db = openDb(dbPath);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const sectionId = Number(db.prepare(
    "INSERT INTO sections (name) VALUES ('Геометрия')",
  ).run().lastInsertRowid);
  const topicId = Number(db.prepare(
    "INSERT INTO topics (section_id, name) VALUES (?, 'Планиметрия')",
  ).run(sectionId).lastInsertRowid);
  const subtopicId = Number(db.prepare(
    "INSERT INTO subtopics (topic_id, name) VALUES (?, 'Треугольники')",
  ).run(topicId).lastInsertRowid);

  const imageRef = 'test.db.images/d1-p0001-img1.png';
  const imageBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
  fs.mkdirSync(`${dbPath}.images`, { recursive: true });
  fs.writeFileSync(path.join(`${dbPath}.images`, 'd1-p0001-img1.png'), imageBytes);
  // Файл вне папки изображений не должен попасть в снимок.
  fs.writeFileSync(path.join(dir, 'data', 'secret.png'), imageBytes);

  insertProblem(db, {
    subtopicId,
    statement: `Найдите площадь.\n<*${imageRef}*>\n<*../secret.png*>`,
    images: [{ path: imageRef, page: 1, filename: 'd1-p0001-img1.png' }],
  });

  const webDir = path.join(dir, 'web');
  const payload = writeArchiveData({ dbPath, webDir });
  const snapshotFile = path.join(webDir, 'archive-data.js');
  const snapshot = loadSnapshot(snapshotFile);

  assert.equal(payload.problems.length, 1);
  assert.equal(snapshot.problems.length, 1);
  assert.equal(snapshot.problems[0].section, 'Геометрия');
  assert.equal(snapshot.imageBase, '../data/');
  assert.deepEqual(Object.keys(snapshot.images), [imageRef]);
  assert.equal(
    snapshot.images[imageRef],
    `data:image/png;base64,${imageBytes.toString('base64')}`,
  );

  // Снимок можно подключить как обычный скрипт, даже если в тексте есть HTML.
  assert.ok(!fs.readFileSync(snapshotFile, 'utf8').includes('</script>'));

  const withoutImages = writeArchiveData({ dbPath, webDir, embedImages: false });
  assert.deepEqual(withoutImages.images, {});
});
