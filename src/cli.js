#!/usr/bin/env node
// Командный интерфейс обработчика PDF.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, ROOT } from './config.js';
import { clearAllData, listDocuments, openDb } from './db.js';
import { createProvider } from './ai/index.js';
import { processPdf } from './pipeline.js';
import { parsePageRange } from './ocr/deepseek.js';

const BOOLEAN_FLAGS = new Set([
  'mock', 'real', 'force', 'dry-run', 'skip-analyze', 'continue-on-error',
  'retry-errors', 'json', 'quiet', 'help', 'ocr', 'no-images',
]);

function parseArgs(argv) {
  const positional = [];
  const flags = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }

    const [rawKey, inlineValue] = arg.slice(2).split('=');
    const key = rawKey;

    if (inlineValue !== undefined) {
      flags[key] = inlineValue;
    } else if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = true;
    } else if (argv[i + 1] && !argv[i + 1].startsWith('--')) {
      flags[key] = argv[++i];
    } else {
      flags[key] = true;
    }
  }

  return { positional, flags };
}

function printHelp() {
  console.log(`Обработчик PDF-учебников для базы задач по математике.

Использование:
  node src/cli.js process <файл.pdf> [опции]
  node src/cli.js categories [--json]
  node src/cli.js status [--json]
  node src/cli.js clear [--db <путь>] [--json]   Очистить задачи и изображения, оставить только категории

Опции process:
  --db <путь>            База данных (по умолчанию data/math.db)
  --mock                 Не обращаться к API, использовать эвристики
  --real                 Требовать реальную модель (нужны AI_API_KEY и AI_MODEL)
  --title <название>     Название документа
  --max-pages <N>        Обработать только первые N страниц
  --ocr                  Распознать скан (Windows OCR или DeepSeek OCR)
  --ocr-engine <движок>  auto | windows | deepseek (по умолчанию auto)
  --pages <A-B>          Диапазон страниц для OCR или обработки (например, 12-90)
  --ocr-batch <N>        Страниц в одном OCR-запросе (по умолчанию 20)
  --ocr-dpi <N>          Разрешение рендера для Windows OCR (по умолчанию 300)
  --no-images            Не извлекать картинки из PDF
  --chunk-chars <N>      Размер фрагмента в символах (по умолчанию 3500)
  --skip-analyze         Не анализировать структуру перед извлечением задач
  --force                Переобработать документ с нуля
  --retry-errors         Повторить фрагменты, завершившиеся с ошибкой
  --continue-on-error    Не останавливаться при ошибке отдельного фрагмента
  --dry-run              Прогнать на копии базы, ничего не записывать
  --json                 Вывести результат в JSON
  --quiet                Без прогресса

Примеры:
  node src/cli.js process samples/sample-textbook.pdf --mock
  node src/cli.js process book.pdf --db data/math.db --real
  node src/cli.js categories
  node src/cli.js status`);
}

function printSummary(summary, { dryRun = false } = {}) {
  const chunks = summary.chunksByStatus ?? {};
  const done = chunks.done ?? 0;
  const errors = chunks.error ?? 0;
  const kinds = summary.blocksByKind ?? {};

  console.log('');
  console.log('Итог');
  console.log(`  Документ #${summary.documentId} «${summary.title}»${dryRun ? ' (dry-run, не сохранено)' : ''}`);
  console.log(`  Страниц: ${summary.pages} · блоков: ${summary.blocks} · фрагментов: ${summary.chunks} (готово ${done}${errors ? `, ошибок ${errors}` : ''})`);
  console.log(`  Задач найдено: ${summary.tasksFound} · добавлено: ${summary.inserted} · дубликатов: ${summary.duplicates}`);
  console.log(`  Всего задач у документа: ${summary.problemsTotal}`);
  if (summary.images != null) {
    console.log(`  Изображений извлечено: ${summary.images} · привязано к задачам: ${summary.imagesAttached ?? 0}`);
  }

  const created = summary.categoriesCreated ?? [];
  if (created.length) {
    console.log(`  Новых категорий: ${created.length}`);
    for (const item of created) {
      const parent = item.parent ? ` (${item.parent})` : '';
      const label = item.level === 'section' ? 'раздел' : item.level === 'topic' ? 'тема' : 'подтема';
      console.log(`    + ${label} «${item.name}»${parent}`);
    }
  } else {
    console.log('  Новых категорий нет');
  }

  const saved = Object.entries(kinds)
    .map(([kind, count]) => `${kind}: ${count}`)
    .join(' · ');
  if (saved) console.log(`  Текст сохранён — ${saved}`);
}

function printCategories(db) {
  const rows = db.prepare(`
    SELECT section, topic, subtopic, problems_count
    FROM v_catalog
    ORDER BY section, topic, subtopic
  `).all();

  if (!rows.length) {
    console.log('Категорий пока нет.');
    return;
  }

  let section = null;
  let topic = null;
  for (const row of rows) {
    if (row.section !== section) {
      section = row.section;
      topic = null;
      console.log(`\n${section}`);
    }
    if (row.topic !== topic) {
      topic = row.topic;
      console.log(`  ${topic}`);
    }
    const name = row.subtopic ?? '(без подтем)';
    console.log(`    ${name} [${row.problems_count}]`);
  }
}

function printStatus(db) {
  const documents = listDocuments(db);
  if (!documents.length) {
    console.log('Обработанных документов нет.');
    return;
  }

  for (const doc of documents) {
    const date = (doc.created_at ?? '').slice(0, 16).replace('T', ' ');
    console.log(
      `#${doc.id}  ${String(doc.status).padEnd(10)}  задач: ${String(doc.problems).padStart(3)}  `
      + `фрагментов: ${doc.chunks_done}/${doc.chunks_total}  ${date}  «${doc.title}»`,
    );
  }
}

async function main() {
  const [command = 'help', ...rest] = process.argv.slice(2);
  const { positional, flags } = parseArgs(rest);

  if (command === 'help' || command === '--help' || flags.help) {
    printHelp();
    return;
  }

  const config = loadConfig({
    dbPath: flags.db,
    mode: flags.mock ? 'mock' : flags.real ? 'real' : undefined,
    chunkChars: flags['chunk-chars'] ? Number(flags['chunk-chars']) : undefined,
  });

  if (command === 'categories' || command === 'status') {
    const db = openDb(config.dbPath);
    try {
      if (flags.json) {
        if (command === 'categories') {
          console.log(JSON.stringify(db.prepare('SELECT * FROM v_catalog').all(), null, 2));
        } else {
          console.log(JSON.stringify(listDocuments(db), null, 2));
        }
      } else if (command === 'categories') {
        printCategories(db);
      } else {
        printStatus(db);
      }
    } finally {
      db.close();
    }
    return;
  }

  if (command === 'clear') {
    const db = openDb(config.dbPath);
    try {
      const result = clearAllData(db, { dbPath: config.dbPath });
      if (flags.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        const r = result.removed;
        console.log('Данные очищены.');
        console.log(`  Удалено: задач ${r.problems}, документов ${r.documents}, блоков ${r.blocks}, фрагментов ${r.chunks}, картинок в БД ${r.problemImages + r.documentImages}`);
        console.log(`  Файлов изображений удалено: ${result.imagesRemoved}`);
        console.log(`  Категорий осталось: разделов ${result.categories.sections}, тем ${result.categories.topics}, подтем ${result.categories.subtopics}`);
        const m = result.categories.merged;
        console.log(`  Дубликатов склеено: разделов ${m.sections}, тем ${m.topics}, подтем ${m.subtopics}`);
      }
    } finally {
      db.close();
    }
    return;
  }

  if (command !== 'process') {
    console.error(`Неизвестная команда: ${command}`);
    printHelp();
    process.exitCode = 1;
    return;
  }

  const filePath = positional[0];
  if (!filePath) {
    console.error('Укажите PDF-файл: node src/cli.js process <файл.pdf>');
    process.exitCode = 1;
    return;
  }
  if (!fs.existsSync(filePath)) {
    console.error(`Файл не найден: ${filePath}`);
    process.exitCode = 1;
    return;
  }

  // dry-run: работаем на копии базы, оригинал не трогаем.
  let tempDb = null;
  if (flags['dry-run']) {
    tempDb = path.join(os.tmpdir(), `math-db-dryrun-${process.pid}-${Date.now()}.db`);
    if (fs.existsSync(config.dbPath)) fs.copyFileSync(config.dbPath, tempDb);
    config.dbPath = tempDb;
  }

  const log = flags.quiet || flags.json ? () => {} : (message) => console.log(message);
  const db = openDb(config.dbPath);

  try {
    const provider = createProvider(config, { log });

    let ocr = null;
    if (flags.ocr) {
      const range = parsePageRange(flags.pages) ?? { from: 1, to: null };
      ocr = {
        engine: flags['ocr-engine'] ?? 'auto',
        from: range.from,
        to: range.to,
        batchSize: flags['ocr-batch'] ? Number(flags['ocr-batch']) : 20,
        dpi: flags['ocr-dpi'] ? Number(flags['ocr-dpi']) : 300,
        cacheDir: path.join(ROOT, 'output', 'ocr-cache'),
        apiKey: config.apiKey,
      };
    }

    const summary = await processPdf({
      filePath,
      db,
      provider,
      config,
      log,
      options: {
        title: flags.title,
        maxPages: flags['max-pages'] ? Number(flags['max-pages']) : null,
        force: Boolean(flags.force),
        skipAnalyze: Boolean(flags['skip-analyze']),
        retryErrors: Boolean(flags['retry-errors']),
        continueOnError: Boolean(flags['continue-on-error']),
        images: !flags['no-images'],
        ocr,
      },
    });

    if (flags.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      printSummary(summary, { dryRun: Boolean(flags['dry-run']) });
    }
  } finally {
    db.close();
    if (tempDb) {
      for (const suffix of ['', '-wal', '-shm']) {
        fs.rmSync(tempDb + suffix, { force: true });
      }
      fs.rmSync(`${tempDb}.images`, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  console.error(`Ошибка: ${error.message}`);
  process.exitCode = 1;
});
