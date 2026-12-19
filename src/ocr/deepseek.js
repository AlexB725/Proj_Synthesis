// OCR сканированных PDF через DeepSeek: POST /v1/tools/ocr.
// Файл режется на пачки страниц, потому что запрос ограничен 180 секундами.
// Результат каждой пачки кэшируется на диск — повторный запуск не платит дважды.

import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';

const DEFAULT_BASE_URL = 'https://api.deepseek.com/v1';

// Модель возвращает служебные токены с координатами: <｜ref｜>текст<｜/ref｜><｜box｜>[[..]]<｜/box｜>.
// Оставляем только текст.
export function cleanOcrText(raw) {
  return String(raw ?? '')
    .replace(/<｜ref｜>([\s\S]*?)<｜\/ref｜>/g, '$1')
    .replace(/<｜box｜>[\s\S]*?<｜\/box｜>/g, '')
    .replace(/<｜[^｜>]{1,24}｜>/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

export function parsePageRange(spec) {
  if (spec == null || spec === true || spec === '') return null;
  const value = String(spec).trim();
  const match = value.match(/^(\d+)?\s*(?:[-–]\s*(\d+)?)?$/);
  if (!match) throw new Error(`Не понимаю диапазон страниц: «${value}». Пример: 12-90`);
  const from = match[1] ? Number(match[1]) : 1;
  const hasDash = /[-–]/.test(value);
  const to = hasDash
    ? (match[2] ? Number(match[2]) : null)
    : (match[1] ? Number(match[1]) : null);
  if (to !== null && to < from) throw new Error(`Диапазон страниц перевёрнут: ${from}-${to}`);
  return { from, to };
}

function isRetryableStatus(status) {
  return status === 408 || status === 409 || status === 429 || status === 500 || status === 502
    || status === 503 || status === 504;
}

async function ocrUpload({ bytes, filename, apiKey, baseUrl, purpose, timeoutMs, log }) {
  const form = new FormData();
  form.append('purpose', purpose);
  form.append('file', new Blob([bytes], { type: 'application/pdf' }), filename);

  const response = await fetch(`${baseUrl}/tools/ocr`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  });

  const raw = await response.text();
  let data = null;
  try {
    data = JSON.parse(raw.trim());
  } catch {
    // Не JSON — обычно HTML-страница ошибки прокси.
  }

  if (!response.ok) {
    const message = data?.error?.message || raw.slice(0, 300).replace(/\s+/g, ' ') || response.statusText;
    const error = new Error(`OCR ${response.status}: ${message}`);
    error.status = response.status;
    error.retryable = isRetryableStatus(response.status);
    throw error;
  }
  if (!data) {
    const error = new Error('OCR вернул не JSON');
    error.retryable = true;
    throw error;
  }
  if (data.error) {
    const message = data.error.message || 'неизвестная ошибка OCR';
    const error = new Error(`OCR: ${message}`);
    error.code = data.error.code;
    error.retryable = /temporarily unavailable|internal error|timed out|in time/i.test(message);
    error.tooSlow = /in time|timed out/i.test(message);
    throw error;
  }
  if (!Array.isArray(data.pages)) {
    const error = new Error('OCR вернул ответ без pages');
    error.retryable = true;
    throw error;
  }

  log?.(`OCR: ${data.page_count} стр., ${data.usage?.total_tokens ?? 0} токенов, id ${data.id}`);
  return data;
}

async function ocrBatch({ pdfBytes, filename, pageNumbers, context, log }) {
  const { apiKey, baseUrl, purpose, timeoutMs, maxRetries } = context;
  let lastError = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const data = await ocrUpload({
        bytes: pdfBytes,
        filename,
        apiKey,
        baseUrl,
        purpose,
        timeoutMs,
        log,
      });

      const byIndex = new Map(data.pages.map((page) => [page.index, page]));
      return pageNumbers.map((pageNumber, index) => {
        const page = byIndex.get(index);
        return {
          page: pageNumber,
          text: cleanOcrText(page?.text ?? ''),
          finishReason: page?.finish_reason ?? 'missing',
        };
      });
    } catch (error) {
      lastError = error;
      if (error.tooSlow || !error.retryable) throw error;
      if (attempt === maxRetries) break;
      const delay = 1000 * attempt;
      log?.(`OCR: ${error.message}. Повтор через ${delay / 1000} с`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  throw lastError;
}

async function extractPages(pdfBytes, pageNumbers) {
  const source = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const target = await PDFDocument.create();
  const copied = await target.copyPages(source, pageNumbers.map((n) => n - 1));
  for (const page of copied) target.addPage(page);
  return target.save();
}

function cacheFile(cacheDir, sha8, pageNumbers) {
  return path.join(cacheDir, `ocr-${sha8}-p${pageNumbers[0]}-${pageNumbers[pageNumbers.length - 1]}.json`);
}

function readCache(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(data.pages)) return null;
    return data.pages;
  } catch {
    return null;
  }
}

/**
 * Распознаёт диапазон страниц PDF.
 * Таймаут пачки рекурсивно делит её пополам, чтобы не терять весь прогресс.
 */
export async function ocrPdfRange({
  filePath,
  from = 1,
  to = null,
  batchSize = 20,
  cacheDir = null,
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  purpose = 'text_recognition',
  timeoutMs = 240_000,
  maxRetries = 3,
  log = () => {},
}) {
  if (!apiKey) throw new Error('Нужен ключ DeepSeek: AI_API_KEY в .env или --key');

  const pdfBytes = fs.readFileSync(filePath);
  const source = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const totalPages = source.getPageCount();
  const first = Math.max(1, from);
  const last = Math.min(totalPages, to ?? totalPages);
  if (last < first) throw new Error(`В документе ${totalPages} страниц, диапазон ${from}-${to} пуст`);

  const pages = [];
  for (let page = first; page <= last; page++) pages.push(page);

  const sha8 = (await import('node:crypto')).createHash('sha256').update(pdfBytes).digest('hex').slice(0, 8);
  const filename = path.basename(filePath);
  if (cacheDir) fs.mkdirSync(cacheDir, { recursive: true });

  const context = { apiKey, baseUrl, purpose, timeoutMs, maxRetries };
  const result = [];
  const total = Math.ceil(pages.length / batchSize);

  for (let start = 0; start < pages.length; start += batchSize) {
    const batch = pages.slice(start, start + batchSize);
    const number = Math.floor(start / batchSize) + 1;
    const file = cacheDir ? cacheFile(cacheDir, sha8, batch) : null;

    if (file && fs.existsSync(file)) {
      const cached = readCache(file);
      if (cached && cached.length === batch.length) {
        log(`OCR: пачка ${number}/${total} (стр. ${batch[0]}–${batch[batch.length - 1]}) из кэша`);
        result.push(...cached);
        continue;
      }
    }

    log(`OCR: пачка ${number}/${total} (стр. ${batch[0]}–${batch[batch.length - 1]})…`);
    let pagesText;
    try {
      const subset = await extractPages(pdfBytes, batch);
      pagesText = await ocrBatch({ pdfBytes: subset, filename, pageNumbers: batch, context, log });
    } catch (error) {
      if (!error.tooSlow || batch.length <= 1) throw error;
      log(`OCR: пачка не успела за ${timeoutMs / 1000} с, делю на части`);
      const middle = Math.ceil(batch.length / 2);
      const parts = [batch.slice(0, middle), batch.slice(middle)];
      pagesText = [];
      for (const part of parts) {
        const subset = await extractPages(pdfBytes, part);
        pagesText.push(...await ocrBatch({ pdfBytes: subset, filename, pageNumbers: part, context, log }));
      }
    }

    if (file) {
      fs.writeFileSync(file, JSON.stringify({ pages: pagesText }, null, 1));
    }
    result.push(...pagesText);
  }

  const incomplete = result.filter((page) => page.finishReason === 'length');
  if (incomplete.length) {
    log(`OCR: ${incomplete.length} стр. обрезаны по лимиту вывода (стр. ${incomplete.map((p) => p.page).join(', ')})`);
  }
  const empty = result.filter((page) => !page.text);
  if (empty.length) log(`OCR: ${empty.length} пустых страниц (${empty.slice(0, 10).map((p) => p.page).join(', ')})`);

  return {
    filePath,
    filename,
    totalPages,
    from: first,
    to: last,
    pages: result,
  };
}
