// Выбор провайдера: mock без ключа, OpenAI-совместимый при наличии настроек.

import { MockProvider } from './mock.js';
import { OpenAIProvider } from './openai.js';

export function createProvider(config, { log = () => {} } = {}) {
  if (config.mode === 'mock') {
    log('Режим ИИ: mock (эвристики, без обращения к API)');
    return new MockProvider();
  }

  if (!config.apiKey || !config.model) {
    throw new Error(
      'Для реального режима задайте AI_API_KEY и AI_MODEL (в окружении или .env) '
      + 'либо запустите с --mock.',
    );
  }

  log(`Режим ИИ: ${config.model} · ${config.baseUrl}`);
  return new OpenAIProvider(config);
}
