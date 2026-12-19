// Структура документа по оглавлению.
// В сканах заголовки распознаются плохо, зато оглавление часто остаётся
// текстовым слоем. Здесь оно разбирается в дерево «часть → отдел → пункт»,
// а задачи привязываются к пункту по номеру страницы.

import { cleanCategoryName } from '../text.js';

const PART = /^ЧАСТЬ\s+([IVXLC]+|[А-ЯЁ]+)\s*[.:]?\s*(.*)$/i;
const DEPT = /^ОТДЕЛ\s+([IVXLC]+|[А-ЯЁ]+)\s*[.:]?\s*(.*)$/i;
const TOPIC = /^(\d{1,2})\s*[.)]\s+(.+)$/;
const ANSWERS = /^ОТВЕТЫ(?:\s|$)/i;
const PAGE_TAIL = /^(.*?)\s+(\d{1,4})$/;

// «ЧАСТЬ ПЕРВАЯ» → «Часть первая», остальное оставляем как в книге.
function softCase(text) {
  const value = text.trim();
  const letters = value.replace(/[^\p{L}]/gu, '');
  if (!letters) return value;
  const upper = (value.match(/\p{Lu}/gu) ?? []).length;
  if (upper / letters.length < 0.8) return value;
  const lower = value.toLocaleLowerCase('ru-RU');
  return lower.charAt(0).toLocaleUpperCase('ru-RU') + lower.slice(1);
}

function tidy(text) {
  return text
    .replace(/\s+/g, ' ')
    .replace(/[.,;:]+$/, '')
    .trim();
}

function partWord(raw) {
  const value = String(raw ?? '').trim();
  // «ЧАСТЬ ПЕРВАЯ» -> «Часть первая», «ЧАСТЬ I» -> «Часть I».
  if (/^[IVXLC]+$/i.test(value)) return value.toUpperCase();
  return softCase(value).toLocaleLowerCase('ru-RU');
}

function romanPart(text) {
  const match = String(text ?? '').match(PART);
  if (!match) return null;
  const number = partWord(match[1]);
  const title = softCase(tidy(match[2]));
  return { level: 1, name: title ? `Часть ${number}. ${title}` : `Часть ${number}` };
}

function romanDept(text) {
  const match = String(text ?? '').match(DEPT);
  if (!match) return null;
  const number = partWord(match[1]);
  const title = tidy(softCase(match[2]));
  return { level: 2, name: title ? `Отдел ${number}. ${title}` : `Отдел ${number}` };
}

function topicEntry(text) {
  const match = String(text ?? '').match(TOPIC);
  if (!match) return null;
  const name = tidy(softCase(match[2]));
  if (!name) return null;
  return { level: 3, name: `${Number(match[1])}. ${name}` };
}

function classify(text) {
  const value = String(text ?? '').trim();
  if (!value) return null;
  if (ANSWERS.test(value)) return { answers: true };
  return romanPart(value) ?? romanDept(value) ?? topicEntry(value);
}

// Собирает пункты оглавления из первых страниц документа.
// Возвращает { entries, answersPrintedPage, offset, tocLastPage }.
export function parseToc(pages, { pageOffset = null } = {}) {
  const front = pages.filter((item) => item.page <= 10);
  if (!front.length) return { entries: [], answersPrintedPage: null, offset: 0, tocLastPage: 0 };

  // Оглавление заканчивается там, где на странице пропадают строки с номерами
  // страниц. Иначе текст первых страниц (заголовки и задачи) попал бы в TOC.
  const tocPages = [];
  let tocStarted = false;
  for (const item of front) {
    const rows = String(item.text).split(/\r?\n/).map((row) => row.trim());
    const hasPageTail = rows.some((row) => {
      const match = row.match(PAGE_TAIL);
      return Boolean(match && match[1].length > 3);
    });
    if (!tocStarted) {
      if (rows.some((row) => /^ЧАСТЬ(?:\s|$)/i.test(row))) {
        tocStarted = true;
        tocPages.push(item);
      }
      continue;
    }
    if (!hasPageTail) break;
    tocPages.push(item);
  }

  const entries = [];
  let answersPrintedPage = null;
  let pending = null;
  let started = false;
  let tocLastPage = 0;

  const flush = (printedPage) => {
    if (!pending) return;
    const text = pending.text ?? pending.lines.join(' ').replace(/\s+/g, ' ').trim();
    const item = classify(text);
    const page = printedPage ?? null;
    if (item) {
      if (item.answers) {
        if (page != null) answersPrintedPage = page;
      } else {
        entries.push({ ...item, printedPage: page });
      }
    }
    tocLastPage = Math.max(tocLastPage, pending.page);
    pending = null;
  };

  for (const item of tocPages) {
    tocLastPage = Math.max(tocLastPage, item.page);
    const rows = String(item.text).split(/\r?\n/).map((row) => row.trim());
    for (const row of rows) {
      if (!row) continue;
      if (!started) {
        if (/^ЧАСТЬ(?:\s|$)/i.test(row)) started = true;
        else continue;
      }

      // \b в JS не работает на границе кириллицы и пробела, поэтому проверяем
      // явно, что после слова не идёт буква.
      const isStart = /^(?:ЧАСТЬ|ОТДЕЛ|ОТВЕТЫ)(?!\p{L})/iu.test(row) || /^\d{1,2}\s*[.)]\s+\S/.test(row);
      if (isStart) {
        flush(null);
        pending = { page: item.page, lines: [row] };
      } else if (pending) {
        pending.lines.push(row);
      } else {
        continue;
      }

      const joined = pending.lines.join(' ');
      const tail = joined.match(PAGE_TAIL);
      if (tail && tail[1].length > 3) {
        pending.text = tail[1];
        flush(Number(tail[2]));
      }
    }
  }
  flush(null);

  // Пункты без номера страницы (части) получают ближайшую следующую страницу.
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].printedPage != null) continue;
    const next = entries.slice(i + 1).find((entry) => entry.printedPage != null);
    entries[i].printedPage = next?.printedPage ?? entries[i - 1]?.printedPage ?? 0;
  }

  // Смещение «печатная страница → страница PDF» ищем по названию первого отдела.
  let offset = pageOffset ?? 0;
  const anchor = entries.find((entry) => entry.level >= 2 && entry.printedPage);
  if (pageOffset == null && anchor) {
    const needle = normalizeTitle(anchor.name.replace(/^Отдел\s+[IVXLC]+\.?\s*/i, ''));
    const candidates = pages
      .filter((item) => item.page > tocLastPage && item.page <= tocLastPage + 10)
      .sort((a, b) => a.page - b.page);
    for (const candidate of candidates) {
      if (needle.length >= 8 && normalizeTitle(candidate.text).includes(needle)) {
        offset = anchor.printedPage - candidate.page;
        break;
      }
    }
  }

  for (const entry of entries) {
    if (entry.printedPage) entry.pdfPage = Math.max(1, entry.printedPage - offset);
  }

  return {
    entries: entries.filter((entry) => entry.pdfPage || entry.level === 1),
    answersPrintedPage,
    answersPage: answersPrintedPage ? Math.max(1, answersPrintedPage - offset) : null,
    offset,
    tocLastPage,
  };
}

function normalizeTitle(text) {
  return cleanCategoryName(text).toLocaleLowerCase('ru-RU').replace(/[^а-яёa-z0-9]/g, '');
}

// Расставляет заголовки из оглавления по страницам и проставляет путь категорий.
// Блоки на страницах оглавления помечаются как 'toc', ответы — как 'answers'.
export function applyTocStructure(blocks, toc) {
  const entries = toc.entries.filter((entry) => entry.pdfPage);
  if (entries.length < 3) return blocks;

  const contentStart = Math.min(...entries.map((entry) => entry.pdfPage));
  const answersPage = toc.answersPage;

  const byPage = new Map();
  for (const block of blocks) {
    if (!byPage.has(block.page)) byPage.set(block.page, []);
    byPage.get(block.page).push(block);
  }

  const allPages = new Set([...byPage.keys(), ...entries.map((entry) => entry.pdfPage)]);
  const pages = [...allPages].filter((page) => Number.isFinite(page)).sort((a, b) => a - b);

  const byStartPage = new Map();
  for (const entry of entries) {
    if (!byStartPage.has(entry.pdfPage)) byStartPage.set(entry.pdfPage, []);
    byStartPage.get(entry.pdfPage).push(entry);
  }
  for (const list of byStartPage.values()) list.sort((a, b) => a.level - b.level);

  const active = { 1: null, 2: null, 3: null };
  const out = [];
  let answers = false;

  for (const page of pages) {
    for (const entry of byStartPage.get(page) ?? []) {
      for (let level = entry.level; level <= 3; level++) active[level] = null;
      active[entry.level] = entry.name;
      out.push({
        index: out.length,
        page,
        kind: 'heading',
        level: entry.level,
        text: entry.name,
        path: pathOf(active),
      });
    }

    if (answersPage && page >= answersPage) answers = true;

    for (const block of byPage.get(page) ?? []) {
      if (page < contentStart) {
        out.push({ ...block, index: out.length, kind: 'toc', path: [] });
        continue;
      }
      if (block.kind === 'heading') continue; // заменяем заголовки распознанными из оглавления

      if (answers) {
        out.push({ ...block, index: out.length, kind: 'answers', path: ['Ответы'] });
        continue;
      }

      // Если эвристика OCR ошибочно включила режим ответов по строке
      // оглавления, до настоящего раздела ответов это обычный текст.
      const kind = block.kind === 'answers' ? 'text' : block.kind;
      out.push({ ...block, index: out.length, kind, path: pathOf(active) });
    }
  }

  // Блоки, оказавшиеся за пределами известных страниц, сохраняем как есть.
  for (const block of blocks) {
    if (!Number.isFinite(block.page)) out.push({ ...block, index: out.length });
  }

  return out;
}

function pathOf(active) {
  return [1, 2, 3].map((level) => active[level]).filter(Boolean);
}
