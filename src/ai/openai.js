// Клиент для любого OpenAI-совместимого API:
// OpenAI, OpenRouter, DeepSeek, Ollama, LM Studio и т.п.
// Модель выбирается через AI_MODEL, адрес — через AI_BASE_URL.

import { buildAnalyzeMessages, buildExtractMessages } from './prompts.js';
import {
  buildGenerateMessages,
  buildSolveMessages,
  normalizeGeneratedProblem,
  normalizeSolution,
} from './generate.js';
import { normalizeCatalog, normalizeTasks } from './schema.js';

function parseJson(text) {
  const cleaned = String(text ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error(`Модель вернула не JSON: ${cleaned.slice(0, 300)}`);
  }
}

// Понятные подсказки для частых ошибок API: сырой ответ провайдера
// (обычно JSON) оставляем только как краткое пояснение в скобках.
const API_ERROR_HINTS = {
  401: 'API-ключ не принят — проверьте AI_API_KEY в .env',
  402: 'на балансе API-провайдера закончились средства — пополните баланс или укажите другой ключ в .env',
  403: 'доступ запрещён — проверьте права ключа и доступ к модели',
  404: 'модель или адрес API не найдены — проверьте AI_MODEL и AI_BASE_URL в .env',
  429: 'слишком много запросов — подождите и повторите',
};

function describeApiError(status, text) {
  let detail = '';
  try {
    const data = JSON.parse(text);
    detail = data?.error?.message || data?.message || '';
  } catch {
    detail = text;
  }
  detail = String(detail ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const hint = API_ERROR_HINTS[status];
  if (hint) return `AI API ${status}: ${hint}${detail ? ` (${detail})` : ''}`;
  return `AI API ${status}: ${detail || 'ошибка запроса'}`;
}

export class OpenAIProvider {
  constructor(config) {
    this.config = config;
    this.name = config.model || 'openai-compatible';
  }

  async analyzeCatalog(payload) {
    const raw = await this.#chatJson(buildAnalyzeMessages(payload));
    return normalizeCatalog(raw);
  }

  async extractTasks(payload) {
    const raw = await this.#chatJson(buildExtractMessages(payload));
    return normalizeTasks(raw);
  }

  // Свободный чат (в том числе с изображениями). Ответ возвращается текстом.
  async chat(messages, { temperature = 0.3 } = {}) {
    return this.#request(messages, { json: false, temperature });
  }

  // Новая типовая задача по выборке похожих задач архива.
  async generateProblem(payload) {
    const raw = await this.#chatJson(buildGenerateMessages(payload), { temperature: 0.8 });
    return normalizeGeneratedProblem(raw);
  }

  // Краткое или подробное решение конкретной задачи (обычный текст).
  async solveProblem(payload) {
    const content = await this.#request(buildSolveMessages(payload), {
      json: false,
      temperature: 0.2,
    });
    return normalizeSolution(content);
  }

  async #chatJson(messages, { temperature = 0 } = {}) {
    const content = await this.#request(messages, { json: true, temperature });
    return parseJson(content);
  }

  async #request(messages, { json, temperature }) {
    const { baseUrl, apiKey, model, maxTokens, maxRetries, timeoutMs } = this.config;
    const url = `${baseUrl}/chat/completions`;
    let useJsonMode = json && this.config.jsonMode;
    let useMaxTokens = true;
    let lastError = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const body = {
        model,
        messages,
        temperature,
      };
      if (useJsonMode) body.response_format = { type: 'json_object' };
      if (useMaxTokens) body.max_tokens = maxTokens;

      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });

        const text = await response.text();

        if (!response.ok) {
          // Разные провайдеры по-разному относятся к response_format и max_tokens.
          // Пробуем ослабить запрос, прежде чем сдаваться.
          if (response.status === 400 && useJsonMode) {
            useJsonMode = false;
            lastError = new Error('провайдер не поддерживает response_format');
            continue;
          }
          if (response.status === 400 && useMaxTokens) {
            useMaxTokens = false;
            lastError = new Error('провайдер не поддерживает max_tokens');
            continue;
          }
          const retryable = response.status === 408 || response.status === 409
            || response.status === 429 || response.status >= 500;
          const error = new Error(describeApiError(response.status, text));
          if (!retryable) error.retryable = false;
          throw error;
        }

        const data = JSON.parse(text);
        const content = data?.choices?.[0]?.message?.content;
        if (typeof content !== 'string' || !content.trim()) {
          throw new Error('AI API вернул пустой ответ');
        }
        return content;
      } catch (error) {
        lastError = error;
        if (error.retryable === false) break;
        if (attempt === maxRetries) break;
        const delay = 500 * attempt;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }

    throw new Error(`Не удалось получить ответ от модели (${model}): ${lastError?.message ?? 'неизвестная ошибка'}`);
  }
}
