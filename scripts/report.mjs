// Собирает один Markdown-файл с результатом обработки документа:
// сводка, дерево категорий и все задачи с номерами, страницами и ответами.

import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, ROOT } from '../src/config.js';
import { openDb, getDocument } from '../src/db.js';

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const [key, inline] = arg.slice(2).split('=');
    if (inline !== undefined) flags[key] = inline;
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) flags[key] = argv[++i];
    else flags[key] = true;
  }
  return flags;
}

function escapeCell(text) {
  return String(text ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
}

const flags = parseArgs(process.argv.slice(2));
const config = loadConfig({ dbPath: flags.db });
const db = openDb(config.dbPath);

const docId = flags.doc ? Number(flags.doc) : db.prepare('SELECT id FROM documents ORDER BY id DESC').get()?.id;
const doc = getDocument(db, docId);
if (!doc) {
  console.error('Документ не найден. Укажите --doc <id>.');
  process.exit(1);
}

const problems = db.prepare(`
  SELECT section, topic, subtopic, task_number, page_from, page_to,
         statement, answer, solution, difficulty, confidence
  FROM v_problems
  WHERE document_id = ?
  ORDER BY section, topic, subtopic, CAST(task_number AS INTEGER), task_number, page_from
`).all(docId);

const stats = db.prepare(`
  SELECT kind, count(*) AS n FROM doc_blocks WHERE document_id = ? GROUP BY kind
`).all(docId);
const kinds = Object.fromEntries(stats.map((row) => [row.kind, row.n]));
const chunks = db.prepare(`
  SELECT status, count(*) AS n FROM doc_chunks WHERE document_id = ? GROUP BY status
`).all(docId);
const chunkStats = Object.fromEntries(chunks.map((row) => [row.status, row.n]));

const groups = new Map();
for (const row of problems) {
  const key = `${row.section} > ${row.topic} > ${row.subtopic ?? '—'}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(row);
}

const withAnswers = problems.filter((row) => row.answer && row.answer.trim()).length;
const totalPages = doc.pages ?? 0;
const lines = [];

lines.push(`# ${doc.title}`);
lines.push('');
lines.push(`Источник: \`${doc.filename}\` · документ #${doc.id}`);
lines.push('');
lines.push('| Показатель | Значение |');
lines.push('|---|---|');
lines.push(`| Страниц обработано | ${totalPages} |`);
lines.push(`| Найдено задач | ${problems.length} |`);
lines.push(`| Из них с ответом | ${withAnswers} |`);
lines.push(`| Категорий (подтем) | ${new Set(problems.map((r) => r.subtopic)).size} |`);
lines.push(`| Фрагментов обработано | ${chunkStats.done ?? 0} из ${(chunkStats.done ?? 0) + (chunkStats.pending ?? 0) + (chunkStats.error ?? 0)} |`);
lines.push(`| Сохранено текста | заголовки: ${kinds.heading ?? 0}, теория: ${kinds.text ?? 0}, оглавление: ${kinds.toc ?? 0}, ответы: ${kinds.answers ?? 0} |`);
lines.push('');

lines.push('## Категории');
lines.push('');
for (const [key, rows] of groups) {
  lines.push(`- **${key}** — ${rows.length} задач`);
}
lines.push('');

lines.push('## Задачи');
lines.push('');
for (const [key, rows] of groups) {
  lines.push(`### ${key}`);
  lines.push('');
  for (const row of rows) {
    const number = row.task_number ? `**${row.task_number}.** ` : '';
    const page = row.page_from ? ` _(стр. ${row.page_from}${row.page_to && row.page_to !== row.page_from ? `–${row.page_to}` : ''})_` : '';
    lines.push(`${number}${escapeCell(row.statement)}${page}`);
    lines.push('');
    if (row.answer?.trim()) {
      lines.push(`> Ответ: ${escapeCell(row.answer)}`);
      lines.push('');
    }
    if (row.solution?.trim()) {
      lines.push(`> Решение: ${escapeCell(row.solution)}`);
      lines.push('');
    }
  }
}

const out = path.resolve(ROOT, flags.out ?? `output/report-doc-${doc.id}.md`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, lines.join('\n'), 'utf8');

console.log(`Задач: ${problems.length}, категорий: ${groups.size}`);
console.log(`Файл: ${out}`);
db.close();
