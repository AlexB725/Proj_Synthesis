// Блоки из распознанного текста (OCR).
// У скана нет шрифтов и координат, поэтому заголовки ищем по разметке:
// «Глава N», «§ N», «1.1.», капслочные строки. Оглавление и ответы сохраняются.

import { cleanCategoryName } from '../text.js';

// «ВВЕДЕНИЕ В АНАЛИЗ» -> «Введение в анализ»: в базе приятнее читать.
function smartCase(name) {
  const letters = name.replace(/[^\p{L}]/gu, '');
  if (!letters || name.length < 6) return name;
  const upper = (name.match(/\p{Lu}/gu) ?? []).length;
  if (upper / letters.length < 0.7) return name;
  const lower = name.toLocaleLowerCase('ru-RU');
  return lower.charAt(0).toLocaleUpperCase('ru-RU') + lower.slice(1);
}

const TOC_LINE = /(?:\.{3,}|…{2,}|\s{3,})\s*\d{1,4}\s*$/;
const CHAPTER_LINE = /^глава\s*(?:\d+|[ivxlc]+)\s*[.:]?/i;
// OCR часто читает «§» как S или $.
const SECTION_LINE = /^[§S$]\s*\d+\s*[.:]?/;
const SUBSECTION_LINE = /^\d+\.\d+\.?\s+\S/;
const TASK_START = /^\d{1,4}\s*[.)]\s*\S/;
// Номер задачи, вынесенный OCR на отдельную строку: «1981.»
const TASK_NUMBER_ONLY = /^\d{1,4}\s*[.)]$/;
const ANSWERS_LINE = /^(ответы|ответы\s+и\s+указания)(?![а-яёa-z])/i;
// Строка оглавления «Ответы 480» — не начало раздела ответов, а пункт TOC.
const TOC_ANSWERS_LINE = /^ответы(?:\s+и\s+(?:решения|указания))?\s+\d{1,4}$/i;
const PAGE_NUMBER = /^\d{1,4}$/;
const NOISE = /^(?:[<｜>|•·…\-–—_=+*]+|\d+\s*[|｜]\s*\d*)$/;

function looksLikeHeading(line) {
  if (line.length > 90) return false;
  if (TASK_START.test(line)) return false;
  if (!/[А-Яа-яЁёA-Za-z]{3}/.test(line)) return false;

  const letters = line.replace(/[^А-Яа-яЁёA-Za-z]/g, '');
  if (!letters) return false;

  const upper = line.replace(/[^А-ЯЁA-Z]/g, '');
  const isUpper = upper.length / letters.length > 0.75;
  if (!isUpper) return false;

  // Капслочная строка без точки в конце — почти всегда заголовок.
  return !/[.;:,]$/.test(line) || /^[А-ЯЁ\s\d.№§-]{10,}$/.test(line);
}

function headingLevel(line) {
  if (CHAPTER_LINE.test(line)) return 1;
  if (SECTION_LINE.test(line)) return 2;
  if (SUBSECTION_LINE.test(line)) return 3;
  return 3;
}

function joinLines(lines) {
  let text = '';
  for (const line of lines) {
    if (!text) {
      text = line;
      continue;
    }
    if (/-$/.test(text) && /^[а-яёa-z]/.test(line)) {
      text = `${text.slice(0, -1)}${line}`;
    } else {
      text = `${text} ${line}`;
    }
  }
  return text.trim();
}

function normalizeKey(line) {
  return line.toLowerCase().replace(/\s+/g, ' ').replace(/[«»"'`]/g, '').trim();
}

// Повторяющиеся колонтитулы: одна и та же строка на многих страницах.
function findRunningHeads(pages) {
  const seen = new Map();
  for (const { page, text } of pages) {
    const rows = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const candidates = [rows[0], rows[rows.length - 1]].filter(Boolean);
    for (const line of new Set(candidates)) {
      const key = normalizeKey(line);
      if (key.length < 3) continue;
      const entry = seen.get(key) ?? { pages: new Set() };
      entry.pages.add(page);
      seen.set(key, entry);
    }
  }

  const heads = new Set();
  const threshold = Math.max(4, Math.floor(pages.length * 0.3));
  for (const [key, entry] of seen) {
    if (entry.pages.size >= threshold) heads.add(key);
  }
  return heads;
}

export function blocksFromTextPages(pages, { dropRunningHeads = true } = {}) {
  const runningHeads = dropRunningHeads ? findRunningHeads(pages) : new Set();
  const blocks = [];
  const stack = [];
  let buffer = [];
  let bufferPage = pages[0]?.page ?? 1;
  let answersMode = false;

  const push = (block) => {
    blocks.push({ index: blocks.length, path: [...stack], ...block });
  };

  const flush = () => {
    if (!buffer.length) return;
    const text = joinLines(buffer);
    buffer = [];
    if (!text) return;
    push({
      page: bufferPage,
      kind: answersMode ? 'answers' : 'text',
      text,
    });
  };

  for (const { page, text } of pages) {
    const rows = text.split(/\r?\n/).map((row) => row.trim());

    for (const row of rows) {
      if (!row) {
        flush();
        continue;
      }
      if (PAGE_NUMBER.test(row) || NOISE.test(row)) continue;
      if (runningHeads.has(normalizeKey(row))) continue;

      if (TOC_ANSWERS_LINE.test(row)) {
        flush();
        push({ page, kind: 'toc', text: row });
        continue;
      }

      if (ANSWERS_LINE.test(row) && row.length <= 40) {
        flush();
        answersMode = true;
        stack.length = 0;
        stack[0] = smartCase(cleanCategoryName(row));
        push({ page, kind: 'heading', level: 1, text: stack[0] });
        continue;
      }

      // Строка оглавления: точки и номер страницы в конце.
      if (TOC_LINE.test(row)) {
        flush();
        push({ page, kind: 'toc', text: row });
        continue;
      }

      if (answersMode) {
        if (TASK_START.test(row) || TASK_NUMBER_ONLY.test(row)) {
          flush();
          bufferPage = page;
        } else if (!buffer.length) {
          bufferPage = page;
        }
        buffer.push(row);
        continue;
      }

      const isChapter = CHAPTER_LINE.test(row);
      const isSection = SECTION_LINE.test(row);
      const isSubsection = SUBSECTION_LINE.test(row) && !TASK_START.test(row);
      const isHeading = isChapter || isSection || isSubsection || looksLikeHeading(row);

      if (isHeading) {
        flush();
        const level = headingLevel(row);
        const name = smartCase(cleanCategoryName(row) || row);
        stack.length = level - 1;
        stack[level - 1] = name;
        push({ page, kind: 'heading', level, text: name });
        continue;
      }

      if (TASK_START.test(row) || TASK_NUMBER_ONLY.test(row)) flush();

      if (!buffer.length) bufferPage = page;
      buffer.push(row);
    }

    flush();
  }

  flush();
  return blocks;
}
