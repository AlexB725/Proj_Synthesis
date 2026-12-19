// Приведение ответов модели к строгому виду.
// Модель может вернуть лишние поля, строки вместо чисел и т.п.

import { collapse } from '../text.js';

function text(value) {
  return typeof value === 'string' ? collapse(value) : '';
}

function nullableText(value) {
  const result = text(value);
  return result || null;
}

function difficulty(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}

function confidence(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
}

export function normalizeTasks(raw) {
  const list = Array.isArray(raw?.tasks) ? raw.tasks : [];

  return list
    .map((task) => ({
      number: task?.number != null ? String(task.number).trim() : null,
      statement: text(task?.statement),
      answer: nullableText(task?.answer),
      solution: nullableText(task?.solution),
      difficulty: difficulty(task?.difficulty),
      section: text(task?.section),
      topic: text(task?.topic),
      subtopic: text(task?.subtopic),
      confidence: confidence(task?.confidence),
    }))
    .filter((task) => task.statement.length >= 3);
}

export function normalizeCatalog(raw) {
  const list = Array.isArray(raw?.categories) ? raw.categories : [];

  return list
    .map((item) => ({
      section: text(item?.section),
      topic: text(item?.topic),
      subtopic: nullableText(item?.subtopic),
    }))
    .filter((item) => item.section);
}
