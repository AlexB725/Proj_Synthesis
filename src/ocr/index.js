// Выбор OCR-движка для сканированных PDF.
// windows — локально и бесплатно (Windows.Media.Ocr), deepseek — облачный API.
// auto: на Windows сначала локальный, при неудаче/пустом результате — DeepSeek (если есть ключ).

import { ocrPdfWindows } from './windows.js';
import { ocrPdfRange } from './deepseek.js';

export const OCR_ENGINES = ['auto', 'windows', 'deepseek'];

export function normalizeOcrEngine(value) {
  const engine = String(value ?? 'auto').trim().toLowerCase();
  if (!OCR_ENGINES.includes(engine)) {
    throw new Error(`Неизвестный OCR-движок «${value}». Доступны: ${OCR_ENGINES.join(', ')}`);
  }
  return engine;
}

export async function recognizePdf({
  filePath,
  engine = 'auto',
  from = 1,
  to = null,
  batchSize = 20,
  dpi = 300,
  cacheDir = null,
  apiKey = '',
  baseUrl,
  timeoutMs = 240_000,
  log = () => {},
}) {
  const requested = normalizeOcrEngine(engine);
  const tryWindows = requested === 'windows' || (requested === 'auto' && process.platform === 'win32');
  const tryDeepseek = requested === 'deepseek' || requested === 'auto';
  let windowsError = null;

  if (tryWindows) {
    try {
      log('Распознаю скан через Windows OCR…');
      const result = await ocrPdfWindows({
        filePath,
        from,
        to,
        dpi,
        batchSize,
        cacheDir,
        log,
      });
      const allEmpty = !result.pages.some((page) => String(page.text ?? '').trim());
      if (requested === 'auto' && allEmpty && apiKey) {
        log('Windows OCR не распознал текст — пробую DeepSeek OCR…');
      } else {
        return { ...result, engine: 'windows' };
      }
    } catch (error) {
      windowsError = error;
      if (requested === 'windows') throw error;
      log(`! Windows OCR не сработал: ${error.message.split('\n')[0]}`);
    }
  }

  if (tryDeepseek) {
    if (!apiKey) {
      if (windowsError) {
        throw new Error(
          `OCR недоступен. Windows OCR: ${windowsError.message.split('\n')[0]}. `
          + 'DeepSeek OCR: не задан AI_API_KEY в .env',
        );
      }
      throw new Error('Нужен ключ DeepSeek: AI_API_KEY в .env или --key');
    }
    log('Распознаю скан через DeepSeek OCR…');
    const result = await ocrPdfRange({
      filePath,
      from,
      to,
      batchSize,
      cacheDir,
      apiKey,
      baseUrl,
      timeoutMs,
      log,
    });
    return { ...result, engine: 'deepseek' };
  }

  throw windowsError ?? new Error('OCR недоступен в этой системе');
}
