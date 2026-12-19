// Извлечение картинок (чертежей, рисунков) из PDF и привязка к задачам.
// Картинки сохраняются рядом с базой в <файл базы>.images, а в текст задачи
// добавляются их адреса в формате <*Адрес*>.
//
// Полностраничные сканы (одна большая картинка на всю страницу без текста)
// не сохраняются как изображения задач: они нужны только для OCR.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createCanvas } from '@napi-rs/canvas';
import { OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { openPdf } from '../ocr/render.js';

const TASK_LINE = /^\s*(?:Задача\s*|№\s*)?(\d{1,4})\s*[.)]\s+\S/i;

// Умножение матриц PDF/Canvas: сначала m1, затем m2.
export function multiplyMatrix(m1, m2) {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

export function matrixBBox(matrix) {
  const [a, b, c, d, e, f] = matrix;
  const points = [
    [e, f],
    [a + e, b + f],
    [c + e, d + f],
    [a + c + e, b + d + f],
  ];
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
    top: minY,
    bottom: maxY,
    left: minX,
    right: maxX,
  };
}

function imageToRgba(image) {
  const width = Number(image?.width) || 0;
  const height = Number(image?.height) || 0;
  const data = image?.data;
  if (!width || !height || !data?.length) return null;

  const out = new Uint8ClampedArray(width * height * 4);
  const kind = image.kind;

  if (kind === 3) { // RGBA_32BPP
    if (data.length < out.length) return null;
    out.set(data.subarray(0, out.length));
    return { width, height, data: out };
  }

  if (kind === 2) { // RGB_24BPP
    if (data.length < width * height * 3) return null;
    for (let src = 0, dst = 0; dst < out.length; src += 3, dst += 4) {
      out[dst] = data[src];
      out[dst + 1] = data[src + 1];
      out[dst + 2] = data[src + 2];
      out[dst + 3] = 255;
    }
    return { width, height, data: out };
  }

  if (kind === 1) { // GRAYSCALE_1BPP: 0 — чёрный, 1 — белый
    const totalBits = width * height;
    if (data.length * 8 < totalBits) return null;
    for (let i = 0; i < totalBits; i++) {
      const bit = (data[i >> 3] >> (7 - (i & 7))) & 1;
      const value = bit ? 255 : 0;
      const dst = i * 4;
      out[dst] = value;
      out[dst + 1] = value;
      out[dst + 2] = value;
      out[dst + 3] = 255;
    }
    return { width, height, data: out };
  }

  return null;
}

async function encodePng(image) {
  const rgba = imageToRgba(image);
  if (!rgba) return null;
  const canvas = createCanvas(rgba.width, rgba.height);
  const context = canvas.getContext('2d');
  const imageData = context.createImageData(rgba.width, rgba.height);
  imageData.data.set(rgba.data);
  context.putImageData(imageData, 0, 0);
  return canvas.encode('png');
}

// pdfjs складывает картинки в page.objs или page.commonObjs; объект может
// догружаться асинхронно, поэтому ждём callback из любого хранилища.
function getPdfObject(page, objId, timeoutMs = 15_000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value ?? null);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    for (const store of [page.objs, page.commonObjs]) {
      try {
        store.get(objId, (value) => finish(value), () => {});
      } catch {
        // объект не из этого хранилища
      }
    }
  });
}

function imageBBox(ctm) {
  const box = matrixBBox(ctm);
  return {
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    top: box.top,
    bottom: box.bottom,
  };
}

async function pageCharacterCount(page) {
  try {
    const content = await page.getTextContent();
    return content.items.reduce((sum, item) => sum + (typeof item.str === 'string' ? item.str.length : 0), 0);
  } catch {
    return 0;
  }
}

// Извлекает картинки одной страницы. Возвращает описания с PNG-буфером.
export async function extractPageImages(pdf, pageNumber, {
  minSide = 16,
  skipPageScans = true,
  skipPageScanMinPixels = 200_000,
  pageScanCoverage = 0.85,
  stats = null,
} = {}) {
  const page = await pdf.getPage(pageNumber);
  try {
    const viewport = page.getViewport({ scale: 1 });
    const pageArea = Math.max(1, viewport.width * viewport.height);
    const operatorList = await page.getOperatorList();
    const { fnArray, argsArray } = operatorList;

    const images = [];
    const seenOnPage = new Set();
    let ctm = [...viewport.transform];
    const stack = [];
    let textChars = null;
    let index = 0;
    let skippedScan = false;

    const consider = async (image, bbox, key) => {
      if (!image || !image.width || !image.height) return;
      if (image.width < minSide || image.height < minSide) return;

      const coverage = (bbox.width * bbox.height) / pageArea;
      const pixels = image.width * image.height;
      if (skipPageScans && coverage >= pageScanCoverage && pixels >= skipPageScanMinPixels) {
        if (textChars === null) textChars = await pageCharacterCount(page);
        // Большая картинка без текстового слоя — это скан страницы, а не рисунок к задаче.
        if (textChars < 40) {
          skippedScan = true;
          return;
        }
      }

      const dedupeKey = key ?? `${image.width}x${image.height}:${bbox.left}:${bbox.top}`;
      if (seenOnPage.has(dedupeKey)) return;
      seenOnPage.add(dedupeKey);

      const png = await encodePng(image);
      if (!png) return;
      index++;
      images.push({
        page: pageNumber,
        index,
        width: image.width,
        height: image.height,
        bbox,
        png,
        sha256: crypto.createHash('sha256').update(png).digest('hex'),
      });
    };

    for (let i = 0; i < fnArray.length; i++) {
      const fn = fnArray[i];
      const args = argsArray[i] ?? [];

      if (fn === OPS.save) {
        stack.push([...ctm]);
        continue;
      }
      if (fn === OPS.restore) {
        if (stack.length) ctm = stack.pop();
        continue;
      }
      if (fn === OPS.transform) {
        ctm = multiplyMatrix(ctm, args);
        continue;
      }

      if (fn === OPS.paintImageXObject) {
        const [objId] = args;
        const bbox = imageBBox(ctm);
        // Один и тот же XObject может использоваться на странице несколько раз
        // (например, одинаковые рисунки в разных задачах), поэтому ключ
        // дедупликации включает место отрисовки, а не только id объекта.
        const placement = [
          bbox.x.toFixed(1),
          bbox.top.toFixed(1),
          bbox.width.toFixed(1),
          bbox.height.toFixed(1),
        ].join(':');
        const image = await getPdfObject(page, objId);
        await consider(image, bbox, `xobj:${objId}:${placement}`);
        continue;
      }

      if (fn === OPS.paintInlineImageXObject) {
        const image = args[0];
        const bbox = imageBBox(ctm);
        const key = `inline:${i}`;
        await consider(image, bbox, key);
        continue;
      }

      // Повторяющиеся картинки и маски (paintImageXObjectRepeat,
      // paintImageMaskXObject и группы) обычно служат оформлением/фоном.
    }

    if (skippedScan && !images.length && stats) {
      stats.skippedScanPages = (stats.skippedScanPages ?? 0) + 1;
    }
    return images;
  } finally {
    page.cleanup();
  }
}

// Извлекает картинки всего PDF (или диапазона страниц).
// Если outDir задан, файлы сохраняются на диск, а в описании появляется path —
// адрес относительно relativeToDir (по умолчанию — папки с outDir).
export async function extractPdfImages(filePath, {
  fromPage = 1,
  toPage = null,
  maxPages = null,
  outDir = null,
  prefix = '',
  relativeToDir = null,
  minSide = 16,
  skipPageScans = true,
  log = () => {},
} = {}) {
  const { pdf, destroy } = await openPdf(filePath);
  const result = [];
  const stats = { skippedScanPages: 0 };
  let dirReady = false;

  try {
    const totalPages = pdf.numPages;
    let last = toPage != null ? Math.min(toPage, totalPages) : totalPages;
    if (maxPages) last = Math.min(last, maxPages);
    const first = Math.max(1, fromPage);

    for (let pageNumber = first; pageNumber <= last; pageNumber++) {
      const pageImages = await extractPageImages(pdf, pageNumber, {
        minSide,
        skipPageScans,
        stats,
      });

      for (const image of pageImages) {
        const filename = `${prefix}p${String(pageNumber).padStart(4, '0')}-img${image.index}.png`;
        const record = {
          page: image.page,
          index: image.index,
          filename,
          width: image.width,
          height: image.height,
          bbox: image.bbox,
          sha256: image.sha256,
        };

        if (outDir) {
          if (!dirReady) {
            fs.mkdirSync(outDir, { recursive: true });
            dirReady = true;
          }
          const file = path.join(outDir, filename);
          fs.writeFileSync(file, image.png);
          const base = relativeToDir ?? path.dirname(outDir);
          const relative = path.relative(base, file).split(path.sep).join('/');
          record.file = file;
          record.path = relative;
          record.bytes = image.png.length;
        } else {
          record.png = image.png;
          record.path = filename;
        }

        result.push(record);
      }
    }
  } finally {
    await destroy();
  }

  if (result.length) log(`Изображений извлечено: ${result.length}`);
  if (stats.skippedScanPages) {
    log(`Полностраничных сканов пропущено как картинки задач: ${stats.skippedScanPages}`);
  }

  return result;
}

// Номер задачи без знаков препинания: «1.», «№ 1», «1)» -> «1».
export function normalizeTaskNumber(value) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  const match = text.match(/\d+/);
  return match ? match[0] : null;
}

// Сопоставляет картинки с задачами на странице по вертикальному положению:
// картинка относится к ближайшей задаче выше неё (обычно чертёж под условием).
// Если координат нет (например, после OCR), работает привязка по номеру/странице.
export function buildTaskImageMap(blocks, images) {
  const map = new Map();
  if (!Array.isArray(images) || !images.length) return map;

  const tasksByPage = new Map();
  for (const block of blocks ?? []) {
    if (block.kind !== 'text') continue;
    const match = String(block.text ?? '').match(TASK_LINE);
    if (!match) continue;
    const page = Number(block.page);
    if (!Number.isFinite(page)) continue;
    if (!tasksByPage.has(page)) tasksByPage.set(page, []);
    tasksByPage.get(page).push({
      number: normalizeTaskNumber(match[1]),
      bbox: block.bbox ?? null,
      order: block.index ?? 0,
    });
  }

  const imagesByPage = new Map();
  for (const image of images) {
    if (!imagesByPage.has(image.page)) imagesByPage.set(image.page, []);
    imagesByPage.get(image.page).push(image);
  }

  for (const [page, pageImages] of imagesByPage) {
    const tasks = tasksByPage.get(page);
    if (!tasks?.length) continue;

    const withBBox = tasks.every((task) => task.bbox) && pageImages.every((image) => image.bbox);
    const sortedImages = [...pageImages].sort((a, b) => (a.bbox?.top ?? a.index) - (b.bbox?.top ?? b.index));

    if (withBBox) {
      const sortedTasks = [...tasks].sort((a, b) => a.bbox.top - b.bbox.top);
      for (const image of sortedImages) {
        const centerY = (image.bbox.top + image.bbox.bottom) / 2;
        let chosen = null;
        for (const task of sortedTasks) {
          if (task.bbox.top <= centerY + 4) chosen = task;
          else break;
        }
        if (!chosen) {
          chosen = sortedTasks.reduce((best, task) => (
            Math.abs(task.bbox.top - centerY) < Math.abs(best.bbox.top - centerY) ? task : best
          ), sortedTasks[0]);
        }
        const key = `${page}:${chosen.number}`;
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(image);
      }
      continue;
    }

    // Без координат: одна задача на странице — забирает все картинки страницы.
    if (tasks.length === 1) {
      map.set(`${page}:${tasks[0].number}`, sortedImages);
    } else if (sortedImages.length === tasks.length) {
      const sortedTasks = [...tasks].sort((a, b) => a.order - b.order);
      sortedTasks.forEach((task, i) => {
        map.set(`${page}:${task.number}`, [sortedImages[i]]);
      });
    }
  }

  return map;
}

// Подбирает картинки для конкретной задачи из фрагмента.
export function pickTaskImages({
  task,
  chunk,
  images,
  taskImageMap,
  taskCountInChunk = 1,
}) {
  if (!Array.isArray(images) || !images.length) return [];

  const pageFrom = Number(chunk?.page_from ?? chunk?.pageFrom ?? 1);
  const pageTo = Number(chunk?.page_to ?? chunk?.pageTo ?? pageFrom);
  const inRange = images.filter((image) => {
    const page = Number(image.page);
    if (!Number.isFinite(page)) return false;
    if (Number.isFinite(pageFrom) && page < pageFrom) return false;
    if (Number.isFinite(pageTo) && page > pageTo) return false;
    return true;
  });
  if (!inRange.length) return [];

  const number = normalizeTaskNumber(task?.number);
  if (number) {
    const found = [];
    const seen = new Set();
    const pages = new Set(inRange.map((image) => Number(image.page)));
    for (const page of pages) {
      for (const image of taskImageMap?.get(`${page}:${number}`) ?? []) {
        if (!seen.has(image.path)) {
          seen.add(image.path);
          found.push(image);
        }
      }
    }
    if (found.length) return found;
  }

  // Запасной вариант — только если во фрагменте одна задача: тогда все
  // нераспределённые картинки его страниц можно отдать ей. Иначе один и тот
  // же чертёж достался бы каждой задаче фрагмента.
  if (taskCountInChunk > 1) return [];

  const claimed = new Set();
  for (const [key, list] of taskImageMap ?? []) {
    const [page] = key.split(':').map(Number);
    if (page >= pageFrom && page <= pageTo) {
      for (const image of list) claimed.add(image.path);
    }
  }
  return inRange.filter((image) => !claimed.has(image.path));
}
