import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import PDFDocument from 'pdfkit';
import { createCanvas } from '@napi-rs/canvas';
import { openDb } from '../src/db.js';
import { processPdf } from '../src/pipeline.js';
import { extractPdfImages, buildTaskImageMap, pickTaskImages } from '../src/pdf/images.js';
import { MockProvider } from '../src/ai/mock.js';

async function makePng(file, color, width = 120, height = 80) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = color;
  ctx.lineWidth = 5;
  ctx.strokeRect(12, 12, width - 24, height - 24);
  ctx.beginPath();
  ctx.moveTo(12, height - 12);
  ctx.lineTo(width - 12, 12);
  ctx.stroke();
  fs.writeFileSync(file, await canvas.encode('png'));
}

async function makeFigurePdf(dir) {
  const png1 = path.join(dir, 'figure1.png');
  const png2 = path.join(dir, 'figure2.png');
  await makePng(png1, '#111111');
  await makePng(png2, '#333333');

  const pdfPath = path.join(dir, 'figures.pdf');
  const doc = new PDFDocument({ size: 'A4', margin: 56, autoFirstPage: true });
  const stream = fs.createWriteStream(pdfPath);
  doc.pipe(stream);
  doc.fontSize(14);

  doc.text('1. Find the area of the first figure.');
  doc.moveDown(0.5);
  doc.image(png1, { width: 160 });
  doc.moveDown(1.2);
  doc.image(png2, { width: 100 });
  doc.moveDown(2);
  doc.text('2. Find the perimeter of the second task.');

  doc.addPage();
  doc.text('3. Find the volume of the third solid.');
  doc.moveDown(0.5);
  doc.image(png1, { width: 140 });

  doc.end();
  await once(stream, 'finish');
  return pdfPath;
}

function tagsOf(statement) {
  return [...statement.matchAll(/<\*([^*\n]+)\*>/g)].map((match) => match[1]);
}

function extractTagText(statement) {
  return statement.replace(/\n?<\*[^*\n]+\*>/g, '').trim();
}

test('картинки из PDF сохраняются рядом с базой и привязываются к задачам', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'math-images-test-'));
  const dbPath = path.join(dir, 'test.db');
  const db = openDb(dbPath);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const pdfPath = await makeFigurePdf(dir);
  const config = { chunkChars: 3500, contextChars: 900, dbPath };
  const summary = await processPdf({
    filePath: pdfPath,
    db,
    provider: new MockProvider(),
    config,
    options: {},
    log: () => {},
  });

  assert.equal(summary.inserted, 3);
  assert.equal(summary.images, 3);
  assert.equal(summary.imagesAttached, 3);

  const imagesDir = `${dbPath}.images`;
  assert.ok(fs.existsSync(imagesDir), 'папка с картинками создана рядом с базой');
  const files = fs.readdirSync(imagesDir).filter((name) => name.endsWith('.png'));
  assert.equal(files.length, 3);
  for (const file of files) {
    const bytes = fs.readFileSync(path.join(imagesDir, file));
    assert.deepEqual([...bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'PNG-сигнатура');
  }

  const rows = db.prepare(`
    SELECT id, task_number, statement FROM problems
    WHERE document_id = ? ORDER BY CAST(task_number AS INTEGER)
  `).all(summary.documentId);
  assert.equal(rows.length, 3);

  const byNumber = new Map(rows.map((row) => [row.task_number, row]));
  const first = byNumber.get('1');
  const second = byNumber.get('2');
  const third = byNumber.get('3');

  const firstTags = tagsOf(first.statement);
  assert.equal(firstTags.length, 2, 'к задаче с двумя рисунками добавлены два адреса');
  assert.equal(firstTags[0], 'test.db.images/d1-p0001-img1.png');
  assert.equal(firstTags[1], 'test.db.images/d1-p0001-img2.png');
  assert.equal(extractTagText(first.statement), 'Find the area of the first figure.');
  assert.match(first.statement, /\n<\*test\.db\.images\/d1-p0001-img1\.png\*>\n<\*test\.db\.images\/d1-p0001-img2\.png\*>$/);
  for (const ref of firstTags) {
    assert.ok(fs.existsSync(path.join(dir, ref)), `файл по адресу ${ref} существует`);
  }

  assert.equal(tagsOf(second.statement).length, 0, 'задаче без рисунка адреса не добавляются');

  const thirdTags = tagsOf(third.statement);
  assert.equal(thirdTags.length, 1);
  assert.equal(thirdTags[0], 'test.db.images/d1-p0002-img1.png');
  assert.ok(fs.existsSync(path.join(dir, thirdTags[0])));

  const imageRows = db.prepare('SELECT * FROM problem_images WHERE document_id = ? ORDER BY id').all(summary.documentId);
  assert.equal(imageRows.length, 3);
  assert.deepEqual(imageRows.map((row) => row.problem_id).sort(), [first.id, first.id, third.id].sort());
  for (const row of imageRows) {
    assert.ok(row.path.startsWith('test.db.images/'));
    assert.ok(fs.existsSync(path.join(dir, row.path)));
  }

  const docImages = db.prepare('SELECT * FROM document_images WHERE document_id = ? ORDER BY page, image_index').all(summary.documentId);
  assert.equal(docImages.length, 3);

  // Повторный запуск не дублирует ни задачи, ни картинки.
  const again = await processPdf({ filePath: pdfPath, db, provider: new MockProvider(), config, options: {}, log: () => {} });
  assert.equal(again.inserted, 0);
  assert.equal(again.images, 3);
  assert.equal(db.prepare('SELECT count(*) AS n FROM problem_images').get().n, 3);

  // --force пересобирает задачи и картинки без дублей и старых файлов.
  const forced = await processPdf({
    filePath: pdfPath,
    db,
    provider: new MockProvider(),
    config,
    options: { force: true },
    log: () => {},
  });
  assert.equal(forced.inserted, 3);
  assert.equal(forced.imagesAttached, 3);
  assert.equal(db.prepare('SELECT count(*) AS n FROM problems').get().n, 3);
  assert.equal(db.prepare('SELECT count(*) AS n FROM problem_images').get().n, 3);
  assert.equal(fs.readdirSync(imagesDir).filter((name) => name.endsWith('.png')).length, 3);
});

test('полностраничный скан не сохраняется как картинка задачи', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'math-scan-image-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const png = path.join(dir, 'scan.png');
  await makePng(png, '#000000', 800, 1100);
  const pdfPath = path.join(dir, 'scan.pdf');
  const doc = new PDFDocument({ size: 'A4', autoFirstPage: true, margin: 0 });
  const stream = fs.createWriteStream(pdfPath);
  doc.pipe(stream);
  doc.image(png, 0, 0, { width: 595.28, height: 841.89 });
  doc.end();
  await once(stream, 'finish');

  const outDir = path.join(dir, 'images');
  const images = await extractPdfImages(pdfPath, { outDir, prefix: 'd1-' });
  assert.equal(images.length, 0);
  assert.equal(fs.existsSync(outDir) ? fs.readdirSync(outDir).length : 0, 0);
});

test('один и тот же рисунок, использованный дважды на странице, сохраняется дважды', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'math-reuse-image-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const png = path.join(dir, 'figure.png');
  await makePng(png, '#222222');
  const pdfPath = path.join(dir, 'reuse.pdf');
  const doc = new PDFDocument({ size: 'A4', autoFirstPage: true, margin: 56 });
  const stream = fs.createWriteStream(pdfPath);
  doc.pipe(stream);
  doc.fontSize(14).text('1. First task with a figure.');
  doc.moveDown(0.5);
  doc.image(png, { width: 120 });
  doc.moveDown(1);
  doc.text('2. Second task with the same figure.');
  doc.moveDown(0.5);
  doc.image(png, { width: 120 });
  doc.end();
  await once(stream, 'finish');

  const images = await extractPdfImages(pdfPath);
  assert.equal(images.length, 2);
  assert.ok(images[0].bbox.top < images[1].bbox.top);
  assert.deepEqual([images[0].index, images[1].index], [1, 2]);
});

test('привязка картинок не раздаёт один чертёж всем задачам фрагмента', () => {
  const image = {
    path: 'test.db.images/d1-p0001-img1.png',
    page: 1,
    index: 1,
    bbox: { top: 300, bottom: 420 },
  };
  // Без координат у задач (как после OCR) и без точного совпадения номера.
  const blocks = [
    { index: 0, page: 1, kind: 'text', text: 'Задание без номера' },
    { index: 1, page: 1, kind: 'text', text: 'Ещё одно задание' },
  ];
  const map = buildTaskImageMap(blocks, [image]);
  assert.equal(map.size, 0);

  const chunk = { page_from: 1, page_to: 1 };
  assert.deepEqual(
    pickTaskImages({ task: { number: '7' }, chunk, images: [image], taskImageMap: map, taskCountInChunk: 2 }),
    [],
  );
  assert.deepEqual(
    pickTaskImages({ task: { number: '7' }, chunk, images: [image], taskImageMap: map, taskCountInChunk: 1 }),
    [image],
  );
});

test('картинка на странице с текстом не считается сканом', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'math-mixed-image-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const png = path.join(dir, 'diagram.png');
  await makePng(png, '#000000', 800, 1100);
  const pdfPath = path.join(dir, 'mixed.pdf');
  const doc = new PDFDocument({ size: 'A4', autoFirstPage: true, margin: 0 });
  const stream = fs.createWriteStream(pdfPath);
  doc.pipe(stream);
  doc.image(png, 0, 0, { width: 595.28, height: 841.89 });
  doc.fontSize(14).text(
    '1. Найдите площадь фигуры, изображённой на чертеже, если известны все стороны.',
    50,
    20,
    { width: 480 },
  );
  doc.end();
  await once(stream, 'finish');

  const outDir = path.join(dir, 'images');
  const images = await extractPdfImages(pdfPath, { outDir, prefix: 'd1-' });
  assert.equal(images.length, 1);
  assert.equal(images[0].path, 'images/d1-p0001-img1.png');
  assert.ok(fs.existsSync(images[0].file));
});
