// Детерминированный провайдер без обращения к API.
// Нужен, чтобы проверить весь конвейер и работать без ключа.
// Эвристики простые: задачи — блоки, начинающиеся с номера; категории — из заголовков.

import { cleanCategoryName, collapse } from '../text.js';
import { normalizeCatalog, normalizeTasks } from './schema.js';

const JUNK_HEADING = /^(оглавление|содержание|ответы|решения|указания|предисловие|введение|заключение|приложение|литература|титул|chapter|contents|answers)/i;
const THEORY_START = /^(определение|теорема|доказательство|пример|замечание|следствие|правило|свойство|формула|утверждение)/i;
const TASK_START = /^[ \t]*(?:Задача\s*|№\s*)?(\d+)[.)][ \t]+/gim;
// В сканах две колонки часто склеиваются в одну строку: «1991. … 1992. …».
const INLINE_TASK = /(?<=\S)[ \t]+(?=\d{3,4}[.)][ \t]+\S)/g;

function categoryPath(headingPath) {
  const path = (headingPath ?? [])
    .map(cleanCategoryName)
    .filter((name) => name && !JUNK_HEADING.test(name));

  return {
    section: path[0] ?? 'Разное',
    topic: path[1] ?? 'Общие темы',
    subtopic: path.length >= 3 ? path.slice(2).join(' / ') : 'Общие задачи',
  };
}

function splitAnswer(statement) {
  const answerMatch = statement.match(/Ответ\s*[:：]\s*([\s\S]+)$/i);
  if (!answerMatch) return { statement, answer: null };
  return {
    statement: collapse(statement.slice(0, answerMatch.index)),
    answer: collapse(answerMatch[1]),
  };
}

export class MockProvider {
  constructor() {
    this.name = 'mock';
  }

  // В mock-режиме настоящего чата нет, но интерфейс должен объяснить причину.
  async chat(messages) {
    const lastUser = [...messages].reverse().find((message) => message.role === 'user');
    const hasImage = Array.isArray(lastUser?.content)
      && lastUser.content.some((part) => part?.type === 'image_url');

    return [
      'Сейчас включён mock-режим: ответы ИИ не генерируются.',
      'Чтобы чат обращался к модели, задайте AI_API_KEY и AI_MODEL в .env и перезапустите сервер (npm run web).',
      hasImage ? 'Изображение получено, но в mock-режиме не анализируется.' : '',
    ].filter(Boolean).join('\n\n');
  }

  async analyzeCatalog({ outline }) {
    const byLevel = new Map();
    const seen = new Set();
    const categories = [];

    for (const heading of outline) {
      const name = cleanCategoryName(heading.text);
      if (!name || JUNK_HEADING.test(name)) continue;

      for (const level of [...byLevel.keys()]) {
        if (level > heading.level) byLevel.delete(level);
      }
      byLevel.set(heading.level, name);

      if (heading.level < 2) continue;

      const section = byLevel.get(1);
      const topic = heading.level >= 3 ? byLevel.get(2) : name;
      const subtopic = heading.level >= 3 ? name : null;
      if (!section || !topic) continue;

      const key = `${section}|${topic}|${subtopic ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      categories.push({ section, topic, subtopic });
    }

    if (!categories.length) {
      categories.push({ section: 'Разное', topic: 'Общие темы', subtopic: 'Общие задачи' });
    }

    return normalizeCatalog({ categories });
  }

  async extractTasks({ chunk, headingPath }) {
    if ((headingPath ?? []).some((name) => JUNK_HEADING.test(cleanCategoryName(name)))) {
      return normalizeTasks({ tasks: [] });
    }

    const category = categoryPath(headingPath);
    const tasks = [];

    for (const block of chunk.text.split(/\n{2,}/)) {
      const starts = [...block.matchAll(TASK_START)];
      if (!starts.length) continue;

      starts.forEach((start, index) => {
        const from = start.index + start[0].length;
        const to = index + 1 < starts.length ? starts[index + 1].index : block.length;
        const statement = collapse(block.slice(from, to));

        if (statement.length < 12 || THEORY_START.test(statement)) return;

        const { statement: cleanStatement, answer } = splitAnswer(statement);        if (cleanStatement.length < 12) return;

        tasks.push({
          number: start[1],
          statement: cleanStatement,
          answer,
          solution: null,
          difficulty: null,
          section: category.section,
          topic: category.topic,
          subtopic: category.subtopic,
          confidence: 0.6,
        });
      });
    }

    return normalizeTasks({ tasks });
  }
}
