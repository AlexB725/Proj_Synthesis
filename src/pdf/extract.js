// Извлечение текста из PDF с сохранением структуры:
// строки -> абзацы -> блоки, заголовки по размеру шрифта и нумерации.
// Сканы без текстового слоя помечаются: для них нужен OCR.

import fs from 'node:fs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { collapse } from '../text.js';

const HEADING_RE = /^(глава|раздел|часть|тема|параграф|§|оглавление|содержание|ответы|решения|указания|предисловие|введение|заключение|приложение|литература|chapter|contents)(?![а-яёa-z])/i;
const NUMBERED_HEADING_RE = /^\d+(?:\.\d+)*[.)]?\s+\p{Lu}/u;
const TOC_RE = /^(оглавление|содержание|contents)(?![а-яёa-z])/i;
const ANSWERS_RE = /^(ответы|решения|указания|ответы и решения|решения и ответы|answers)(?![а-яёa-z])/i;

function weightedMedian(values) {
  const items = values.filter((v) => v.weight > 0).sort((a, b) => a.value - b.value);
  if (!items.length) return 11;
  const total = items.reduce((sum, v) => sum + v.weight, 0);
  let acc = 0;
  for (const item of items) {
    acc += item.weight;
    if (acc >= total / 2) return item.value;
  }
  return items[items.length - 1].value;
}

function joinItems(items) {
  let text = '';
  let prevEnd = null;
  for (const item of items) {
    if (prevEnd !== null) {
      const gap = item.x - prevEnd;
      if (gap > Math.max(1, item.h * 0.18)) text += ' ';
    }
    text += item.str;
    prevEnd = item.x + item.w;
  }
  return collapse(text);
}

function buildLines(items, page, pageHeight = null) {
  const glyphs = items
    .filter((it) => typeof it.str === 'string' && it.str.trim() && Array.isArray(it.transform))
    .map((it) => {
      const height = Math.hypot(it.transform[2], it.transform[3]) || Math.abs(it.transform[3]) || 10;
      return { str: it.str, x: it.transform[4], y: it.transform[5], h: height, w: it.width ?? 0 };
    })
    .sort((a, b) => b.y - a.y || a.x - b.x);

  const lines = [];
  for (const glyph of glyphs) {
    const tolerance = Math.max(1.5, glyph.h * 0.35);
    let line = null;
    for (let i = lines.length - 1; i >= 0 && i >= lines.length - 3; i--) {
      if (Math.abs(lines[i].y - glyph.y) <= tolerance) {
        line = lines[i];
        break;
      }
    }
    if (!line) {
      line = { page, y: glyph.y, height: glyph.h, items: [] };
      lines.push(line);
    }
    line.items.push(glyph);
    line.y = (line.y * (line.items.length - 1) + glyph.y) / line.items.length;
    line.height = Math.max(line.height, glyph.h);
  }

  lines.sort((a, b) => b.y - a.y);
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
    line.text = joinItems(line.items);
    // Координаты сверху вниз: нужны, чтобы привязать картинку к задаче.
    line.top = pageHeight != null ? pageHeight - (line.y + line.height) : null;
    line.bottom = pageHeight != null ? pageHeight - line.y : null;
  }
  return lines.filter((line) => line.text.trim());
}

// Склеивает строки, убирая перенос слова через дефис в конце строки.
function joinLines(previous, next) {
  if (/[A-Za-zА-Яа-я]-$/.test(previous) && /^[а-яёa-z]/i.test(next)) {
    return previous.slice(0, -1) + next;
  }
  return `${previous} ${next}`;
}

function buildBlocks(lines, bodyHeight) {
  const blocks = [];
  let current = null;

  for (const line of lines) {
    const startsNew =
      !current ||
      current.page !== line.page ||
      Math.abs(line.height - current.height) > Math.max(0.6, current.height * 0.08) ||
      current.lastY - line.y > current.height * 1.4 ||
      current.lastY - line.y < -1;

    if (startsNew) {
      current = {
        page: line.page,
        pageTo: line.page,
        height: line.height,
        text: line.text,
        lastY: line.y,
        top: line.top ?? null,
        bottom: line.bottom ?? null,
      };
      blocks.push(current);
    } else {
      current.text = joinLines(current.text, line.text);
      current.pageTo = line.page;
      current.lastY = line.y;
      current.height = Math.max(current.height, line.height);
      if (line.top != null) current.top = current.top == null ? line.top : Math.min(current.top, line.top);
      if (line.bottom != null) current.bottom = current.bottom == null ? line.bottom : Math.max(current.bottom, line.bottom);
    }
  }

  return blocks;
}

function isHeading(block, bodyHeight) {
  if (block.text.length > 160) return false;
  if (block.height < bodyHeight * 1.05) return false;
  const text = block.text.trim();
  if (HEADING_RE.test(text) || NUMBERED_HEADING_RE.test(text)) return true;
  return !/[.,;:]$/.test(text);
}

function headingLevel(block, sizeRank) {
  const text = block.text.trim();
  if (/^(глава|раздел|часть)(?![а-яёa-z])/i.test(text)) return 1;

  const numbered = text.match(/^(\d+(?:\.\d+)*)[.)]?/);
  if (numbered) return Math.min(4, numbered[1].split('.').length);

  return sizeRank;
}

function classify(blocks, bodyHeight) {
  const headingHeights = [...new Set(
    blocks.filter((b) => isHeading(b, bodyHeight)).map((b) => b.height.toFixed(2)),
  )].map(Number).sort((a, b) => b - a);

  const sizeRank = (height) => {
    const index = headingHeights.findIndex((h) => Math.abs(h - height) < 0.01);
    return index === -1 ? headingHeights.length + 1 : index + 1;
  };

  let path = [];
  let mode = null;

  return blocks.map((block, index) => {
    if (isHeading(block, bodyHeight)) {
      const level = headingLevel(block, sizeRank(block.height));
      path = path.filter((h) => h.level < level);
      path.push({ level, text: block.text.trim() });

      mode = TOC_RE.test(block.text) ? 'toc' : ANSWERS_RE.test(block.text) ? 'answers' : null;

      return {
        index,
        page: block.page,
        kind: 'heading',
        level,
        text: block.text.trim(),
        height: block.height,
        bbox: block.top != null ? { top: block.top, bottom: block.bottom } : null,
        path: path.map((h) => h.text),
      };
    }

    return {
      index,
      page: block.page,
      kind: mode ?? 'text',
      level: null,
      text: block.text.trim(),
      height: block.height,
      bbox: block.top != null ? { top: block.top, bottom: block.bottom } : null,
      path: path.map((h) => h.text),
    };
  });
}

export async function extractPdf(filePath, { maxPages = null } = {}) {
  const data = new Uint8Array(fs.readFileSync(filePath));
  const loadingTask = getDocument({
    data,
    useSystemFonts: true,
    isEvalSupported: false,
  });
  const pdf = await loadingTask.promise;

  try {
    const totalPages = pdf.numPages;
    const lastPage = maxPages ? Math.min(maxPages, totalPages) : totalPages;

    let metadata = {};
    try {
      metadata = (await pdf.getMetadata())?.info ?? {};
    } catch {
      metadata = {};
    }

    const lines = [];
    const lowTextPages = [];

    for (let pageNumber = 1; pageNumber <= lastPage; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const pageHeight = page.getViewport({ scale: 1 }).height;
      const content = await page.getTextContent();
      const pageLines = buildLines(content.items, pageNumber, pageHeight);

      const chars = pageLines.reduce((sum, line) => sum + line.text.length, 0);
      if (chars < 40) lowTextPages.push(pageNumber);
      lines.push(...pageLines);
    }

    const bodyHeight = weightedMedian(lines.map((line) => ({ value: line.height, weight: line.text.length })));
    const blocks = classify(buildBlocks(lines, bodyHeight), bodyHeight);

    return {
      totalPages,
      processedPages: lastPage,
      blocks,
      lowTextPages,
      metadata: {
        title: typeof metadata.Title === 'string' ? metadata.Title.trim() : '',
        author: typeof metadata.Author === 'string' ? metadata.Author.trim() : '',
      },
    };
  } finally {
    await loadingTask.destroy();
  }
}
