// Рендер страниц PDF в PNG для локального OCR.
// pdfjs отдаёт картинку на canvas, @napi-rs/canvas кодирует её в PNG.

import path from 'node:path';
import { createRequire } from 'node:module';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

// Сканы часто сжаты JBIG2/JPEG2000 — без WASM-декодеров pdfjs рисует пустые страницы.
// В Node пути к wasm читаются напрямую с диска, поэтому нужен обычный путь, а не file://.
const require = createRequire(import.meta.url);
const PDFJS_DIR = path.dirname(require.resolve('pdfjs-dist/package.json')).replace(/\\/g, '/');

export async function openPdf(filePath, data = null) {
  const loadingTask = getDocument({
    data: data ?? undefined,
    url: data ? undefined : filePath,
    useSystemFonts: true,
    isEvalSupported: false,
    wasmUrl: `${PDFJS_DIR}/wasm/`,
    standardFontDataUrl: `${PDFJS_DIR}/standard_fonts/`,
    cMapUrl: `${PDFJS_DIR}/cmaps/`,
    iccUrl: `${PDFJS_DIR}/iccs/`,
  });
  const pdf = await loadingTask.promise;
  return { pdf, destroy: () => loadingTask.destroy() };
}

// Текстовый слой страницы. Возвращает строки или пустую строку.
export async function pageTextLayer(pdf, pageNumber) {
  const page = await pdf.getPage(pageNumber);
  const content = await page.getTextContent();
  let text = '';
  for (const item of content.items) {
    if (typeof item.str !== 'string') continue;
    text += item.str;
    if (item.hasEOL) text += '\n';
  }
  return text.replace(/[ \t]+\n/g, '\n').trim();
}

// Рендер одной страницы в PNG-файл. Возвращает путь и размеры.
export async function renderPageToPng(pdf, pageNumber, { outDir, dpi = 300, prefix = 'p' } = {}) {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale: dpi / 72 });
  const width = Math.max(1, Math.ceil(viewport.width));
  const height = Math.max(1, Math.ceil(viewport.height));

  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);

  await page.render({ canvasContext: context, viewport, canvas }).promise;

  const file = path.join(outDir, `${prefix}${String(pageNumber).padStart(4, '0')}.png`);
  const buffer = await canvas.encode('png');
  const fs = await import('node:fs');
  fs.writeFileSync(file, buffer);

  page.cleanup();
  return { file, width, height, bytes: buffer.length };
}
