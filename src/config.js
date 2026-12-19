// Конфигурация: переменные окружения + .env + флаги командной строки.
// Реальный API не обязателен: без ключа конвейер работает в mock-режиме.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadDotEnv() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const [, key, raw] = m;
    if (process.env[key] !== undefined) continue;
    let value = raw;
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

function positiveInt(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function loadConfig(overrides = {}) {
  loadDotEnv();

  const apiKey = overrides.apiKey ?? process.env.AI_API_KEY ?? '';
  const model = overrides.model ?? process.env.AI_MODEL ?? '';
  const baseUrl = (overrides.baseUrl ?? process.env.AI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/+$/, '');

  const requested = overrides.mode ?? process.env.AI_MODE ?? 'auto';
  const canUseReal = Boolean(apiKey && model);
  const mode = requested === 'real' || requested === 'mock'
    ? requested
    : (canUseReal ? 'real' : 'mock');

  return {
    dbPath: path.resolve(ROOT, overrides.dbPath ?? process.env.DB_PATH ?? path.join('data', 'math.db')),
    mode,
    canUseReal,
    apiKey,
    model,
    baseUrl,
    jsonMode: (process.env.AI_JSON_MODE ?? '1') !== '0',
    chunkChars: positiveInt(overrides.chunkChars ?? process.env.CHUNK_CHARS, 3500),
    contextChars: positiveInt(overrides.contextChars ?? process.env.CONTEXT_CHARS, 900),
    maxRetries: positiveInt(process.env.AI_MAX_RETRIES, 3),
    timeoutMs: positiveInt(process.env.AI_TIMEOUT_MS, 90_000),
    maxTokens: positiveInt(process.env.AI_MAX_TOKENS, 4000),
  };
}
