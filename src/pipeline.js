// Конвейер обработки PDF:
// извлечение блоков -> анализ структуры -> нарезка -> извлечение задач -> запись в БД.
// Все текстовые блоки сохраняются, включая теорию, оглавление и ответы.

import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';
import { extractPdf } from './pdf/extract.js';
import { buildChunks } from './pdf/chunk.js';
import { blocksFromTextPages } from './pdf/from-text.js';
import { parseToc, applyTocStructure } from './pdf/toc.js';
import { extractPdfImages, buildTaskImageMap, pickTaskImages } from './pdf/images.js';
import { recognizePdf } from './ocr/index.js';
import {
  CategoryResolver,
  createDocument,
  documentStats,
  findDocumentByHash,
  getBlocks,
  getChunks,
  getDocument,
  getDocumentImages,
  insertProblem,
  recordProposal,
  resetDocumentData,
  saveBlocks,
  saveChunks,
  saveDocumentImages,
  updateChunk,
  updateDocument,
} from './db.js';
import { hashFile } from './text.js';

function cleanupDocumentImages(imagesDir, prefix) {
  if (!fs.existsSync(imagesDir)) return;
  for (const name of fs.readdirSync(imagesDir)) {
    if (name.startsWith(prefix) && name.endsWith('.png')) {
      fs.rmSync(path.join(imagesDir, name), { force: true });
    }
  }
}

function buildOutline(blocks) {
  const outline = [];
  let current = null;

  for (const block of blocks) {
    if (block.kind === 'heading') {
      current = { level: block.level ?? 1, text: block.text, excerpt: '' };
      outline.push(current);
    } else if (block.kind === 'text' && current && current.excerpt.length < 400) {
      current.excerpt = `${current.excerpt} ${block.text}`.trim().slice(0, 400);
    }
  }

  const result = [];
  let budget = 8000;
  for (const item of outline) {
    const cost = item.text.length + item.excerpt.length + 16;
    if (cost > budget) break;
    budget -= cost;
    result.push(item);
  }
  return result;
}

export async function processPdf({
  filePath,
  db,
  provider,
  config,
  options = {},
  log = () => {},
}) {
  const buffer = fs.readFileSync(filePath);
  const sha256 = hashFile(buffer);

  const summary = {
    documentId: null,
    title: '',
    pages: 0,
    blocks: 0,
    chunks: 0,
    tasksFound: 0,
    inserted: 0,
    duplicates: 0,
    failedChunks: 0,
    categoriesCreated: [],
    blocksByKind: {},
    chunksByStatus: {},
    problemsTotal: 0,
    images: null,
    imagesAttached: 0,
  };

  const dbPath = config.dbPath ?? path.join(ROOT, 'data', 'math.db');
  const imagesDir = options.imagesDir ?? `${dbPath}.images`;
  const shouldExtractImages = options.images !== false;

  let doc = findDocumentByHash(db, sha256);

  if (doc && options.force) {
    log(`Переобрабатываю документ #${doc.id} с нуля`);
    // Старые файлы картинок удаляем всегда: resetDocumentData очищает и
    // привязки в БД, поэтому при --no-images они стали бы сиротами.
    cleanupDocumentImages(imagesDir, `d${doc.id}-`);
    resetDocumentData(db, doc.id);
    doc = getDocument(db, doc.id);
  }

  if (!doc) {
    const fallbackTitle = options.title || path.basename(filePath, path.extname(filePath));
    doc = createDocument(db, {
      sha256,
      filename: path.basename(filePath),
      title: fallbackTitle,
    });
    log(`Новый документ #${doc.id}: «${doc.title}»`);
  } else if (options.title && options.title !== doc.title) {
    updateDocument(db, doc.id, { title: options.title });
    doc = getDocument(db, doc.id);
  }

  // 1. Текст и структура -----------------------------------------------------
  let blocks = getBlocks(db, doc.id);
  let documentImages = getDocumentImages(db, doc.id);

  if (!blocks.length) {
    let extracted;
    let imageRange = { fromPage: 1, toPage: null, maxPages: options.maxPages ?? null };

    if (options.ocr) {
      const ocr = await recognizePdf({
        filePath,
        engine: options.ocr.engine ?? 'auto',
        from: options.ocr.from ?? 1,
        to: options.ocr.to ?? null,
        batchSize: options.ocr.batchSize ?? 20,
        dpi: options.ocr.dpi ?? 300,
        cacheDir: options.ocr.cacheDir ?? null,
        apiKey: options.ocr.apiKey ?? config.apiKey,
        baseUrl: config.baseUrl,
        timeoutMs: options.ocr.timeoutMs ?? 240_000,
        log,
      });

      let textBlocks = blocksFromTextPages(ocr.pages);
      const toc = parseToc(ocr.pages);
      if (toc.entries.length) {
        const structured = applyTocStructure(textBlocks, toc);
        if (structured.length) {
          textBlocks = structured;
          log(`Оглавление: структура восстановлена, пунктов ${toc.entries.length}`);
        }
      }

      blocks = textBlocks;
      extracted = {
        blocks,
        processedPages: ocr.pages.length,
        metadata: {},
        lowTextPages: [],
      };
      summary.ocr = { engine: ocr.engine, from: ocr.from, to: ocr.to, pages: ocr.pages.length };
      imageRange = { fromPage: ocr.from, toPage: ocr.to, maxPages: null };
    } else {
      log('Извлекаю текст и структуру PDF…');
      extracted = await extractPdf(filePath, { maxPages: options.maxPages });
      blocks = extracted.blocks;
    }

    saveBlocks(db, doc.id, blocks);

    const metadataTitle = extracted.metadata.title;
    const title = options.title
      || (metadataTitle && metadataTitle.length > 3 ? metadataTitle : doc.title);

    updateDocument(db, doc.id, {
      pages: extracted.processedPages,
      title,
      status: 'extracted',
    });
    doc = getDocument(db, doc.id);
    summary.pages = extracted.processedPages;

    if (extracted.lowTextPages.length) {
      const ratio = extracted.lowTextPages.length / extracted.processedPages;
      const preview = extracted.lowTextPages.slice(0, 10).join(', ');
      log(`! Страниц почти без текста: ${extracted.lowTextPages.length} (${preview}${extracted.lowTextPages.length > 10 ? '…' : ''})`);
      if (ratio >= 0.3) {
        log('! Похоже, документ состоит из сканов. Запустите с --ocr, чтобы распознать текст.');
      }
    }

    if (shouldExtractImages) {
      try {
        documentImages = await extractPdfImages(filePath, {
          ...imageRange,
          outDir: imagesDir,
          prefix: `d${doc.id}-`,
          relativeToDir: path.dirname(dbPath),
          log,
        });
        saveDocumentImages(db, doc.id, documentImages);
        summary.images = documentImages.length;
      } catch (error) {
        documentImages = [];
        log(`! Не удалось извлечь изображения: ${error.message}`);
      }
    }
  } else {
    log(`Текст уже извлечён: ${blocks.length} блоков`);
    summary.pages = doc.pages ?? 0;
    summary.images = shouldExtractImages ? documentImages.length : null;
  }

  summary.title = doc.title;
  summary.blocks = blocks.length;

  // 2. Категории по структуре документа --------------------------------------
  const resolver = new CategoryResolver(db, { create: true, log });
  const created = [];

  if (!options.skipAnalyze && !doc.analyzed_at) {
    const outline = buildOutline(blocks);
    if (outline.length) {
      log('Анализирую оглавление и структуру документа…');
      const proposed = await provider.analyzeCatalog({
        title: doc.title,
        outline,
        catalog: resolver.list(),
      });

      let matched = 0;
      let added = 0;
      for (const item of proposed) {
        const before = resolver.created.length;
        const resolved = resolver.resolve(item, { createSubtopic: false });
        const status = resolver.created.length > before ? 'created' : 'matched';
        if (status === 'created') added++; else matched++;

        recordProposal(db, doc.id, {
          section: resolved.section.name,
          topic: resolved.topic.name,
          subtopic: resolved.subtopic?.name ?? null,
          status,
          source: 'analyze',
        });
      }

      updateDocument(db, doc.id, {
        analyzed_at: new Date().toISOString(),
        status: 'analyzed',
      });
      doc = getDocument(db, doc.id);

      created.push(...resolver.created);
      log(`Категорий предложено: ${proposed.length}, новых: ${added}, уже было: ${matched}`);
    }
  }

  // 3. Нарезка на фрагменты ---------------------------------------------------
  let chunks = getChunks(db, doc.id);

  if (!chunks.length) {
    chunks = buildChunks(blocks, {
      chunkChars: config.chunkChars,
      contextChars: config.contextChars,
    });
    saveChunks(db, doc.id, chunks);
    chunks = getChunks(db, doc.id);
    log(`Фрагментов для модели: ${chunks.length}`);
  } else {
    log(`Фрагменты уже нарезаны: ${chunks.length}`);
  }

  summary.chunks = chunks.length;

  // 4. Извлечение задач -------------------------------------------------------
  let pending = getChunks(db, doc.id, { status: 'pending' });
  if (options.retryErrors) {
    pending = [...pending, ...getChunks(db, doc.id, { status: 'error' })]
      .sort((a, b) => a.chunk_index - b.chunk_index);
  }

  if (!pending.length) log('Новых фрагментов нет — всё уже обработано.');

  const taskImageMap = buildTaskImageMap(blocks, documentImages);

  for (const chunk of pending) {
    const position = `${chunk.chunk_index + 1}/${chunks.length}`;
    log(`Фрагмент ${position} (стр. ${chunk.page_from}–${chunk.page_to})…`);

    const before = resolver.created.length;
    let found = 0;
    let inserted = 0;
    let duplicates = 0;

    try {
      const tasks = await provider.extractTasks({
        title: doc.title,
        chunk: {
          text: chunk.text,
          pageFrom: chunk.page_from,
          pageTo: chunk.page_to,
        },
        headingPath: chunk.headingPath,
        contextBefore: chunk.contextBefore,
        catalog: resolver.list(),
      });

      for (const task of tasks) {
        found++;
        const category = resolver.resolve(task);
        const taskImages = pickTaskImages({
          task,
          chunk,
          images: documentImages,
          taskImageMap,
          taskCountInChunk: tasks.length,
        });

        const result = insertProblem(db, {
          subtopicId: category.subtopic.id,
          statement: task.statement,
          answer: task.answer,
          solution: task.solution,
          difficulty: task.difficulty,
          source: doc.title,
          documentId: doc.id,
          pageFrom: chunk.page_from,
          pageTo: chunk.page_to,
          taskNumber: task.number,
          confidence: task.confidence,
          images: taskImages,
        });

        if (result.inserted) {
          inserted++;
          summary.imagesAttached += taskImages.length;
        } else if (result.duplicate) {
          duplicates++;
        }
      }

      updateChunk(db, chunk.id, {
        status: 'done',
        tasks_found: found,
        tasks_inserted: inserted,
        raw_response: JSON.stringify(tasks).slice(0, 200_000),
        error: null,
      });

      log(`  задач: ${found}, добавлено: ${inserted}${duplicates ? `, дубликатов: ${duplicates}` : ''}`);
    } catch (error) {
      updateChunk(db, chunk.id, { status: 'error', error: error.message.slice(0, 2000) });
      summary.failedChunks++;
      log(`! Ошибка: ${error.message}`);
      if (!options.continueOnError) throw error;
      continue;
    } finally {
      const fresh = resolver.created.slice(before);
      created.push(...fresh);
    }

    summary.tasksFound += found;
    summary.inserted += inserted;
    summary.duplicates += duplicates;
  }

  // 5. Итоги ------------------------------------------------------------------
  const stats = documentStats(db, doc.id);
  updateDocument(db, doc.id, { status: summary.failedChunks ? 'partial' : 'done' });

  summary.documentId = doc.id;
  summary.title = doc.title;
  summary.categoriesCreated = created;
  summary.problemsTotal = stats.problems;
  summary.blocksByKind = stats.blocks;
  summary.chunksByStatus = stats.chunks;

  return summary;
}
