// Проверка работоспособности API-ключа для OpenAI-совместимого провайдера.
// Сначала используется дешёвый GET /models; если провайдер его не поддерживает,
// выполняется минимальный запрос /chat/completions.

const DEFAULT_TIMEOUT_MS = 15_000;

function compact(value, secret) {
  let text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (secret) text = text.split(secret).join('***');
  return text.length > 300 ? `${text.slice(0, 297)}…` : text;
}

function extractReason(text) {
  try {
    const data = JSON.parse(text);
    const message = data?.error?.message ?? data?.message ?? data?.error;
    if (typeof message === 'string' && message.trim()) return message;
  } catch {
    // ответ не JSON — используем текст как есть
  }
  return text;
}

function isTimeout(error) {
  return error?.name === 'TimeoutError'
    || error?.name === 'AbortError'
    || error?.code === 'ABORT_ERR';
}

export async function checkApiKey(config, { timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {}) {
  const base = {
    mode: config?.mode ?? 'mock',
    model: config?.model || null,
    keyPresent: Boolean(config?.apiKey),
    checkedAt: new Date().toISOString(),
  };

  if (config?.mode === 'mock') {
    return { ...base, ok: true, skipped: true, message: 'Mock-режим: API-ключ не требуется.' };
  }

  if (!config?.apiKey) {
    return { ...base, ok: false, skipped: false, error: 'не задан AI_API_KEY (добавьте ключ в .env или окружение)' };
  }
  if (!config?.model) {
    return { ...base, ok: false, skipped: false, error: 'не задан AI_MODEL (добавьте модель в .env или окружение)' };
  }

  const baseUrl = String(config.baseUrl ?? '').replace(/\/+$/, '');
  const authHeaders = {
    Authorization: `Bearer ${config.apiKey}`,
    Accept: 'application/json',
  };

  const failure = (status, error) => ({
    ...base,
    ok: false,
    skipped: false,
    status: status ?? null,
    error,
  });

  // 1. GET /models — не расходует токены и обычно проверяет ключ.
  let modelsFailure = null;
  try {
    const response = await fetchImpl(`${baseUrl}/models`, {
      headers: authHeaders,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    const reason = compact(extractReason(text), config.apiKey);

    if (response.ok) {
      return {
        ...base,
        ok: true,
        skipped: false,
        message: `API-ключ работает (${config.model}).`,
      };
    }

    if (response.status === 401 || response.status === 403) {
      return failure(
        response.status,
        `ключ не принят (HTTP ${response.status}${reason ? `: ${reason}` : ''})`,
      );
    }

    modelsFailure = `HTTP ${response.status}${reason ? `: ${reason}` : ''}`;
  } catch (error) {
    if (isTimeout(error)) {
      return failure(null, `истекло время ожидания проверки (${timeoutMs} мс)`);
    }
    return failure(
      null,
      `не удалось подключиться к API ${baseUrl}: ${compact(error?.message ?? error, config.apiKey)}`,
    );
  }

  // 2. Некоторые провайдеры не реализуют /models — проверяем минимальным
  //    запросом к модели (1 токен).
  try {
    const response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.model,
        messages: [{ role: 'user', content: 'ping' }],
        temperature: 0,
        max_tokens: 1,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    const reason = compact(extractReason(text), config.apiKey);

    if (response.ok) {
      return {
        ...base,
        ok: true,
        skipped: false,
        message: `API-ключ работает (${config.model}).`,
      };
    }

    return failure(
      response.status,
      `ключ не принят (HTTP ${response.status}${reason ? `: ${reason}` : ''})`
      + (modelsFailure ? `; проверка /models: ${modelsFailure}` : ''),
    );
  } catch (error) {
    if (isTimeout(error)) {
      return failure(null, `истекло время ожидания проверки (${timeoutMs} мс)`);
    }
    return failure(
      null,
      `не удалось подключиться к API ${baseUrl}: ${compact(error?.message ?? error, config.apiKey)}`,
    );
  }
}
