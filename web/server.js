// Веб-сервер приложения: статика из папки web/ и API для архива задач.
// Сервер сам читает базу данных из папки data/ (или пути из DB_PATH/.env)
// и отдаёт странице только JSON через /api/problems и картинки через /api/image.
// При запуске автоматически открывает браузер (отключить: --no-open или NO_OPEN=1).
// Запуск: node web/server.js [порт] [--no-open]  (по умолчанию 3000)

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { clearAllData, openDb } from '../src/db.js';
import { createProvider } from '../src/ai/index.js';
import { buildChatMessages } from '../src/ai/chat.js';
import {
  filterProblemsByCategories,
  pickSampleProblems,
  describeBasis,
  MAX_SOLVE_PROBLEM_CHARS,
  MAX_SOLVE_ANSWER_CHARS,
  GENERATE_SAMPLE_LIMIT,
} from '../src/ai/generate.js';
import { checkApiKey } from '../src/ai/check.js';
import { processPdf } from '../src/pipeline.js';
import { readProblems, resolveDbPath, writeArchiveData } from './export-data.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(ROOT, '..');
const cliArgs = process.argv.slice(2).filter((arg) => arg !== '--');
const noOpen = cliArgs.includes('--no-open') || process.env.NO_OPEN === '1';
const portArg = cliArgs.find((arg) => !arg.startsWith('--'));
const PORT = Number(portArg ?? process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '127.0.0.1';

const DB_PATH = resolveDbPath();
const IMAGES_DIR = `${DB_PATH}.images`;
const ENV_PATH = path.join(PROJECT_ROOT, '.env');
const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
// Base64 увеличивает вложения примерно на треть; 30 МБ вложений — это ~40 МБ
// плюс JSON-обвязка, поэтому лимит тела чуть выше.
const MAX_CHAT_BODY_BYTES = 48 * 1024 * 1024;
const MAX_GENERATE_BODY_BYTES = 64 * 1024;
let processingUpload = false;
let apiStatusCache = null;

async function getApiStatus({ force = false } = {}) {
  const now = Date.now();
  if (!force && apiStatusCache && now - apiStatusCache.at < 60_000) {
    return apiStatusCache.result;
  }
  const config = loadConfig({ dbPath: DB_PATH });
  const result = await checkApiKey(config);
  apiStatusCache = { at: now, result };
  return result;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function resolveImagePath(ref) {
  if (!ref) return null;
  const dbDir = path.dirname(DB_PATH);
  const candidate = path.resolve(dbDir, ref);
  const rel = path.relative(path.resolve(IMAGES_DIR), candidate);
  // Разрешаем только файлы внутри <файл базы>.images.
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const ext = path.extname(candidate).toLowerCase();
  if (!MIME[ext] || !MIME[ext].startsWith('image/')) return null;
  return candidate;
}

function serveImage(url, req, res) {
  const ref = url.searchParams.get('path');
  const filePath = resolveImagePath(ref);
  if (!filePath) {
    sendText(res, 404, 'Изображение не найдено');
    return;
  }

  fs.stat(filePath, (statError, stats) => {
    if (statError || !stats.isFile()) {
      sendText(res, 404, 'Изображение не найдено');
      return;
    }

    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': stats.size,
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    fs.createReadStream(filePath)
      .on('error', () => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      })
      .pipe(res);
  });
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(Object.assign(new Error(`Файл слишком большой (максимум ${Math.round(limit / 1024 / 1024)} МБ)`), { statusCode: 413 }));
      } else {
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', reject);
  });
}

function badRequest(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

async function readJsonBody(req, limit) {
  const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
  if (!contentType.includes('application/json')) {
    req.resume();
    throw badRequest('Ожидается запрос в формате JSON.', 415);
  }

  const body = await readBody(req, limit);
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    throw badRequest('Некорректный JSON в запросе.');
  }
}

function normalizeIdList(value, label) {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    throw badRequest(`Поле «${label}» должно быть массивом идентификаторов.`);
  }
  if (value.length > 300) {
    throw badRequest(`Слишком много значений в поле «${label}».`);
  }

  const ids = [];
  for (const item of value) {
    const id = Number(item);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw badRequest(`Некорректный идентификатор в поле «${label}».`);
    }
    ids.push(id);
  }
  return [...new Set(ids)];
}

function aiErrorMessage(error) {
  const cause = error?.cause?.message;
  return cause && !String(error?.message).includes(cause)
    ? `${error.message}: ${cause}`
    : (error?.message || String(error));
}

// Генерация и решения требуют настоящей модели: в mock-режиме показываем
// понятную причину, а в реальном режиме сначала проверяем ключ.
async function ensureGenerationModel(res, config) {
  if (config.mode === 'mock') {
    sendJson(res, 503, {
      ok: false,
      code: 'MOCK_MODE',
      error: 'Генерация задач работает только с реальной моделью: задайте AI_API_KEY и AI_MODEL в .env и перезапустите сервер.',
    });
    return false;
  }

  const apiStatus = await getApiStatus();
  if (!apiStatus.ok) {
    sendJson(res, 502, {
      ok: false,
      code: 'API_KEY_ERROR',
      error: `API-ключ не работает: ${apiStatus.error}`,
      apiKey: apiStatus,
    });
    return false;
  }
  return true;
}

function safeUploadName(rawName) {
  const base = path.posix.basename(String(rawName ?? '').replace(/\\/g, '/'));
  let name = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || 'upload.pdf';
  if (name.length > 180) {
    const ext = path.extname(name);
    name = `${name.slice(0, 180 - ext.length)}${ext}`;
  }
  return name;
}

async function handleProcessUpload(req, res, url) {
  if (processingUpload) {
    req.resume();
    sendJson(res, 409, { error: 'Уже идёт обработка другого файла. Дождитесь её завершения.' });
    return;
  }

  const filename = safeUploadName(url.searchParams.get('name'));
  if (!filename.toLowerCase().endsWith('.pdf')) {
    req.resume();
    sendJson(res, 400, { error: 'Можно загрузить только PDF-файл.' });
    return;
  }

  let buffer;
  try {
    buffer = await readBody(req, MAX_UPLOAD_BYTES);
  } catch (error) {
    sendJson(res, error.statusCode ?? 400, { error: error.message });
    return;
  }

  if (buffer.length === 0) {
    sendJson(res, 400, { error: 'Файл пустой.' });
    return;
  }
  if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    sendJson(res, 400, { error: 'Файл не является PDF.' });
    return;
  }

  processingUpload = true;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'math-web-upload-'));
  const tempPath = path.join(tempDir, filename);
  fs.writeFileSync(tempPath, buffer);

  try {
    const config = loadConfig({ dbPath: DB_PATH });

    // Перед обработкой убеждаемся, что реальный API-ключ работает.
    if (config.mode === 'real') {
      const apiStatus = await getApiStatus();
      if (!apiStatus.ok) {
        sendJson(res, 502, {
          ok: false,
          code: 'API_KEY_ERROR',
          error: `API-ключ не работает: ${apiStatus.error}`,
          apiKey: apiStatus,
        });
        return;
      }
    }

    const db = openDb(DB_PATH);
    let summary;
    let chunkErrors = [];

    try {
      const provider = createProvider(config, { log: () => {} });
      const ocr = url.searchParams.get('ocr') === '1'
        ? {
          engine: 'auto',
          from: 1,
          to: null,
          batchSize: 20,
          dpi: 300,
          cacheDir: path.join(PROJECT_ROOT, 'output', 'ocr-cache'),
          apiKey: config.apiKey,
        }
        : null;

      summary = await processPdf({
        filePath: tempPath,
        db,
        provider,
        config,
        log: () => {},
        options: {
          title: path.basename(filename, path.extname(filename)),
          images: true,
          ocr,
          continueOnError: true,
        },
      });

      if (summary.documentId != null) {
        chunkErrors = db.prepare(`
          SELECT chunk_index, page_from, page_to, error
          FROM doc_chunks
          WHERE document_id = ? AND status = 'error'
          ORDER BY chunk_index
        `).all(summary.documentId);
      }
    } finally {
      db.close();
    }

    const problems = readProblems(DB_PATH);
    // Обновляем офлайн-снимок, чтобы открытие index.html как файла тоже
    // показывало добавленные задачи.
    try {
      writeArchiveData({ dbPath: DB_PATH, problems });
    } catch {
      // снимок не критичен для ответа
    }

    sendJson(res, 200, {
      ok: chunkErrors.length === 0,
      summary,
      errors: chunkErrors,
      problems,
    });
  } catch (error) {
    const cause = error?.cause?.message;
    const message = cause && !String(error.message).includes(cause)
      ? `${error.message}: ${cause}`
      : (error.message || String(error));
    sendJson(res, 500, { error: message });
  } finally {
    processingUpload = false;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

// Настройки для маленькой панели «Сервис»: путь к .env с API-ключом,
// состояние ключа и размер архива. Сам ключ наружу не отдаём.
function handleSettings(req, res) {
  const config = loadConfig({ dbPath: DB_PATH });
  let problemCount = 0;
  try {
    problemCount = readProblems(DB_PATH).length;
  } catch {
    // базы может ещё не быть — панель всё равно должна открыться
  }

  sendJson(res, 200, {
    ok: true,
    envPath: ENV_PATH,
    envExists: fs.existsSync(ENV_PATH),
    apiKeySet: Boolean(config.apiKey),
    apiKeyLength: config.apiKey ? config.apiKey.length : 0,
    model: config.model,
    baseUrl: config.baseUrl,
    mode: config.mode,
    dbPath: DB_PATH,
    dbExists: fs.existsSync(DB_PATH),
    problemCount,
  });
}

// Открывает папку проекта в проводнике и выделяет файл .env (если он есть).
function handleRevealEnv(req, res) {
  const envExists = fs.existsSync(ENV_PATH);
  let child;

  try {
    if (process.platform === 'win32') {
      child = spawn('explorer.exe', [envExists ? `/select,${ENV_PATH}` : PROJECT_ROOT], {
        detached: true,
        stdio: 'ignore',
      });
    } else if (process.platform === 'darwin') {
      child = spawn('open', envExists ? ['-R', ENV_PATH] : [PROJECT_ROOT], {
        detached: true,
        stdio: 'ignore',
      });
    } else {
      child = spawn('xdg-open', [PROJECT_ROOT], {
        detached: true,
        stdio: 'ignore',
      });
    }

    child.on('error', () => {});
    child.unref();

    sendJson(res, 200, { ok: true, envPath: ENV_PATH, envExists, opened: true });
  } catch (error) {
    sendJson(res, 500, {
      ok: false,
      error: `Не удалось открыть папку: ${error.message}`,
      envPath: ENV_PATH,
    });
  }
}

// Полная очистка архива: задачи, документы, фрагменты и изображения.
// Категории сохраняются, как и в команде CLI `clear`.
async function handleClear(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req, 4096);
  } catch (error) {
    sendJson(res, error.statusCode ?? 400, { error: error.message });
    return;
  }

  if (payload?.confirm !== 'clear') {
    sendJson(res, 400, { error: 'Подтвердите очистку базы данных.' });
    return;
  }
  if (processingUpload) {
    sendJson(res, 409, { error: 'Дождитесь окончания обработки PDF и повторите.' });
    return;
  }

  let db;
  try {
    db = openDb(DB_PATH);
    const result = clearAllData(db, { dbPath: DB_PATH });
    // Снимок для открытия index.html как файла тоже очищаем.
    try {
      writeArchiveData({ dbPath: DB_PATH, problems: [] });
    } catch {
      // снимок не критичен
    }

    sendJson(res, 200, {
      ok: true,
      problemCount: 0,
      removed: result.removed,
      imagesRemoved: result.imagesRemoved,
      categories: result.categories,
    });
  } catch (error) {
    sendJson(res, 500, { ok: false, error: `Не удалось очистить базу: ${error.message}` });
  } finally {
    if (db) {
      try { db.close(); } catch { /* база уже закрыта */ }
    }
  }
}

async function handleGenerate(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req, MAX_GENERATE_BODY_BYTES);
  } catch (error) {
    sendJson(res, error.statusCode ?? 400, { error: error.message });
    return;
  }

  let filters;
  try {
    filters = {
      sectionIds: normalizeIdList(payload?.sectionIds, 'sectionIds'),
      topicIds: normalizeIdList(payload?.topicIds, 'topicIds'),
      subtopicIds: normalizeIdList(payload?.subtopicIds, 'subtopicIds'),
    };
  } catch (error) {
    sendJson(res, error.statusCode ?? 400, { error: error.message });
    return;
  }

  const config = loadConfig({ dbPath: DB_PATH });
  if (!(await ensureGenerationModel(res, config))) return;

  let problems;
  try {
    problems = readProblems(DB_PATH);
  } catch (error) {
    sendJson(res, 500, { error: `Не удалось прочитать архив: ${error.message}` });
    return;
  }

  const filtered = filterProblemsByCategories(problems, filters);
  if (filtered.length === 0) {
    sendJson(res, 400, {
      error: 'В выбранных категориях нет задач. Измените фильтры и попробуйте снова.',
    });
    return;
  }

  const samples = pickSampleProblems(filtered, { limit: GENERATE_SAMPLE_LIMIT });
  const label = describeBasis(samples);

  try {
    const provider = createProvider(config, { log: () => {} });
    const problem = await provider.generateProblem({ category: label, samples });

    sendJson(res, 200, {
      ok: true,
      problem,
      basis: { label, count: samples.length, total: filtered.length },
      mode: config.mode,
      model: config.model,
    });
  } catch (error) {
    sendJson(res, 502, {
      ok: false,
      code: 'AI_ERROR',
      error: `Не удалось сгенерировать задачу: ${aiErrorMessage(error)}`,
    });
  }
}

async function handleSolve(req, res) {
  let payload;
  try {
    payload = await readJsonBody(req, MAX_GENERATE_BODY_BYTES);
  } catch (error) {
    sendJson(res, error.statusCode ?? 400, { error: error.message });
    return;
  }

  let problem;
  let answer;
  let category;
  let solutionMode;
  try {
    problem = typeof payload?.problem === 'string'
      ? payload.problem.replace(/\r\n?/g, '\n').trim()
      : '';
    if (problem.length < 5) throw badRequest('Условие задачи пустое.');
    if (problem.length > MAX_SOLVE_PROBLEM_CHARS) {
      throw badRequest(`Условие задачи слишком длинное (максимум ${MAX_SOLVE_PROBLEM_CHARS} символов).`);
    }

    answer = typeof payload?.answer === 'string' ? payload.answer.trim() : '';
    if (answer.length > MAX_SOLVE_ANSWER_CHARS) {
      throw badRequest(`Ответ слишком длинный (максимум ${MAX_SOLVE_ANSWER_CHARS} символов).`);
    }

    category = typeof payload?.category === 'string'
      ? payload.category.trim().slice(0, 300)
      : '';

    const requestedMode = payload?.mode ?? 'short';
    if (requestedMode !== 'short' && requestedMode !== 'detailed') {
      throw badRequest('Режим решения должен быть «short» или «detailed».');
    }
    solutionMode = requestedMode;
  } catch (error) {
    sendJson(res, error.statusCode ?? 400, { error: error.message });
    return;
  }

  const config = loadConfig({ dbPath: DB_PATH });
  if (!(await ensureGenerationModel(res, config))) return;

  try {
    const provider = createProvider(config, { log: () => {} });
    const solution = await provider.solveProblem({
      problem,
      answer,
      category,
      mode: solutionMode,
    });

    sendJson(res, 200, {
      ok: true,
      solution,
      mode: config.mode,
      model: config.model,
    });
  } catch (error) {
    sendJson(res, 502, {
      ok: false,
      code: 'AI_ERROR',
      error: `Не удалось получить решение: ${aiErrorMessage(error)}`,
    });
  }
}

async function handleChat(req, res) {
  const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
  if (!contentType.includes('application/json')) {
    req.resume();
    sendJson(res, 415, { error: 'Ожидается запрос в формате JSON.' });
    return;
  }

  let body;
  try {
    body = await readBody(req, MAX_CHAT_BODY_BYTES);
  } catch (error) {
    sendJson(res, error.statusCode ?? 400, { error: error.message });
    return;
  }

  let payload;
  try {
    payload = JSON.parse(body.toString('utf8'));
  } catch {
    sendJson(res, 400, { error: 'Некорректный JSON в запросе.' });
    return;
  }

  const config = loadConfig({ dbPath: DB_PATH });

  // В реальном режиме сначала проверяем ключ, чтобы не тратить время
  // на разбор PDF, если модель всё равно недоступна.
  if (config.mode === 'real') {
    const apiStatus = await getApiStatus();
    if (!apiStatus.ok) {
      sendJson(res, 502, {
        ok: false,
        code: 'API_KEY_ERROR',
        error: `API-ключ не работает: ${apiStatus.error}`,
        apiKey: apiStatus,
      });
      return;
    }
  }

  let built;
  try {
    built = await buildChatMessages(payload?.messages);
  } catch (error) {
    sendJson(res, error.statusCode ?? 400, { error: error.message });
    return;
  }

  try {
    const provider = createProvider(config, { log: () => {} });
    const reply = await provider.chat(built.messages, { temperature: 0.3 });
    if (typeof reply !== 'string' || !reply.trim()) {
      throw new Error('модель вернула пустой ответ');
    }

    sendJson(res, 200, {
      ok: true,
      reply,
      mode: config.mode,
      model: config.model,
      attachments: built.stats,
    });
  } catch (error) {
    const cause = error?.cause?.message;
    const message = cause && !String(error.message).includes(cause)
      ? `${error.message}: ${cause}`
      : (error.message || String(error));

    sendJson(res, 502, {
      ok: false,
      code: 'AI_ERROR',
      error: `Не удалось получить ответ от ИИ: ${message}`,
    });
  }
}

function resolveFile(urlPath) {
  let pathname;
  try {
    pathname = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (pathname === '/') pathname = '/index.html';

  const filePath = path.resolve(ROOT, `.${pathname}`);
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) return null;
  return filePath;
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  } catch {
    sendText(res, 400, 'Bad Request');
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/clear') {
    try {
      await handleClear(req, res);
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: error.message || String(error) });
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/reveal-env') {
    try {
      handleRevealEnv(req, res);
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: error.message || String(error) });
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/generate') {
    try {
      await handleGenerate(req, res);
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: error.message || String(error) });
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/solve') {
    try {
      await handleSolve(req, res);
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: error.message || String(error) });
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/chat') {
    try {
      await handleChat(req, res);
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: error.message || String(error) });
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/process') {
    try {
      await handleProcessUpload(req, res, url);
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: error.message || String(error) });
    }
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD, POST' });
    res.end('Method Not Allowed');
    return;
  }

  if (url.pathname === '/api/ai-status') {
    try {
      const result = await getApiStatus({ force: url.searchParams.get('refresh') === '1' });
      sendJson(res, 200, result);
    } catch (error) {
      sendJson(res, 500, { ok: false, error: error.message || String(error) });
    }
    return;
  }

  if (url.pathname === '/api/settings') {
    try {
      handleSettings(req, res);
    } catch (error) {
      sendJson(res, 500, { ok: false, error: error.message || String(error) });
    }
    return;
  }

  if (url.pathname === '/api/problems') {
    try {
      const problems = readProblems(DB_PATH);
      // Заодно обновляем офлайн-снимок для открытия index.html как файла.
      try {
        writeArchiveData({ dbPath: DB_PATH, problems });
      } catch {
        // снимок не критичен для работы сервера
      }
      sendJson(res, 200, { problems });
    } catch (error) {
      sendJson(res, 500, { error: error.message, dbPath: DB_PATH });
    }
    return;
  }

  if (url.pathname === '/api/image') {
    serveImage(url, req, res);
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    sendJson(res, 404, { error: 'Неизвестный метод API' });
    return;
  }

  const filePath = resolveFile(url.pathname);
  if (!filePath) {
    sendText(res, 400, 'Bad Request');
    return;
  }

  fs.stat(filePath, (statError, stats) => {
    if (statError || !stats.isFile()) {
      sendText(res, 404, 'Not Found');
      return;
    }

    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': stats.size,
      'Cache-Control': 'no-cache',
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    fs.createReadStream(filePath)
      .on('error', () => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      })
      .pipe(res);
  });
});

function openBrowser(url) {
  let command;
  let args;

  if (process.platform === 'win32') {
    command = 'rundll32.exe';
    args = ['url.dll,FileProtocolHandler', url];
  } else if (process.platform === 'darwin') {
    command = 'open';
    args = [url];
  } else {
    command = 'xdg-open';
    args = [url];
  }

  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {
      console.log(`Не удалось открыть браузер автоматически — откройте вручную: ${url}`);
    });
    child.unref();
  } catch {
    console.log(`Не удалось открыть браузер автоматически — откройте вручную: ${url}`);
  }
}

// Обработка большого PDF (OCR/ИИ) может занимать больше стандартных 5 минут.
server.requestTimeout = 30 * 60 * 1000;

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Не удалось запустить сервер: порт ${PORT} уже занят.`);
    console.error(`Закройте другой запущенный сервер или укажите другой порт: node web/server.js ${PORT + 1}`);
  } else {
    console.error(`Ошибка сервера: ${error.message}`);
  }
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  const url = `http://${HOST}:${PORT}`;
  console.log(`Веб-приложение запущено: ${url}`);
  console.log(`База данных: ${DB_PATH}${fs.existsSync(DB_PATH) ? '' : ' (файл не найден)'}`);
  console.log(`Папка изображений: ${IMAGES_DIR}`);
  try {
    writeArchiveData({ dbPath: DB_PATH });
  } catch (error) {
    console.warn(`Не удалось обновить офлайн-снимок: ${error.message}`);
  }

  if (noOpen) {
    console.log(`Откройте в браузере: ${url}`);
  } else {
    console.log(`Открываю браузер: ${url}`);
    openBrowser(url);
  }
});
