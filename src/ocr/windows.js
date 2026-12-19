// Локальный OCR сканированных PDF: Windows.Media.Ocr + рендер страниц в PNG.
// Бесплатно, без интернета. Текстовый слой, если он есть, используется как есть.
// Кэш: по одному .txt на страницу, повторный запуск не распознаёт заново.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { ROOT } from '../config.js';
import { openPdf, pageTextLayer, renderPageToPng } from './render.js';

const PS1 = path.join(ROOT, 'scripts', 'win-ocr.ps1');

function runPowerShell(args, { timeout = 600_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], {
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error) {
        error.message = `${error.message}\n${stderr || ''}`.trim();
        reject(error);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

function cleanText(raw) {
  return String(raw ?? '')
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

export async function ocrPdfWindows({
  filePath,
  from = 1,
  to = null,
  dpi = 300,
  batchSize = 20,
  cacheDir = null,
  minTextChars = 40,
  log = () => {},
} = {}) {
  if (process.platform !== 'win32') throw new Error('Windows OCR доступен только на Windows');

  const key = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').slice(0, 12);
  const workDir = cacheDir
    ? path.join(cacheDir, `win-${key}-${dpi}`)
    : path.join(ROOT, 'output', 'ocr-cache', `win-${key}-${dpi}`);
  fs.mkdirSync(workDir, { recursive: true });

  const { pdf, destroy } = await openPdf(filePath);
  let result;

  try {
    const totalPages = pdf.numPages;
    const first = Math.max(1, from);
    const last = Math.min(totalPages, to ?? totalPages);
    if (last < first) throw new Error(`Диапазон страниц перевёрнут: ${first}-${last}`);

    const pages = [];
    const needOcr = [];
    let textLayerPages = 0;
    let cachedPages = 0;

    for (let page = first; page <= last; page++) {
      const file = path.join(workDir, `p${String(page).padStart(4, '0')}.txt`);
      if (fs.existsSync(file)) {
        pages.push({ page, text: clearTextCache(file) });
        cachedPages++;
        continue;
      }

      let text = '';
      try {
        text = cleanText(await pageTextLayer(pdf, page));
      } catch {
        text = '';
      }

      if (text.replace(/\s+/g, '').length >= minTextChars) {
        fs.writeFileSync(file, text, 'utf8');
        pages.push({ page, text });
        textLayerPages++;
      } else {
        pages.push({ page, text: null }); // заполним после OCR
        needOcr.push(page);
      }
    }

    log(`OCR Windows: страниц ${first}–${last}, из кэша ${cachedPages}, с текстовым слоем ${textLayerPages}, к распознаванию ${needOcr.length}`);

    const byPage = new Map(pages.map((item) => [item.page, item]));
    const totalBatches = Math.ceil(needOcr.length / batchSize);

    for (let start = 0; start < needOcr.length; start += batchSize) {
      const batch = needOcr.slice(start, start + batchSize);
      const number = Math.floor(start / batchSize) + 1;
      log(`OCR Windows: пачка ${number}/${totalBatches} (стр. ${batch[0]}–${batch[batch.length - 1]})…`);

      const pngs = [];
      try {
        for (const page of batch) {
          const rendered = await renderPageToPng(pdf, page, { outDir: workDir, dpi });
          pngs.push(rendered.file);
        }

        await runPowerShell(['-File', PS1, '-Dir', workDir, '-Lang', 'ru']);

        for (const page of batch) {
          const file = path.join(workDir, `p${String(page).padStart(4, '0')}.txt`);
          const text = fs.existsSync(file) ? cleanText(fs.readFileSync(file, 'utf8')) : '';
          byPage.get(page).text = text;
          if (!text) log(`OCR Windows: стр. ${page} — пусто (возможно, картинка без текста)`);
        }
      } catch (error) {
        const empty = batch.filter((page) => !byPage.get(page).text);
        if (empty.length) log(`OCR Windows: пачка ${number} не удалась (${empty.length} стр.): ${error.message.split('\n')[0]}`);
        for (const page of empty) byPage.get(page).text = '';
      } finally {
        for (const file of pngs) fs.rmSync(file, { force: true });
      }
    }

    result = pages.map((item) => ({ page: item.page, text: item.text ?? '' }));
  } finally {
    await destroy();
  }

  const empty = result.filter((item) => !item.text).length;
  if (empty) log(`OCR Windows: пустых страниц — ${empty}`);

  return {
    filePath,
    totalPages: result.length,
    from: result[0]?.page ?? 0,
    to: result[result.length - 1]?.page ?? 0,
    pages: result,
    workDir,
  };
}

function clearTextCache(file) {
  return cleanText(fs.readFileSync(file, 'utf8'));
}
