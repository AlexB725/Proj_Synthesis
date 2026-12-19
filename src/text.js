// Нормализация названий категорий, ключи для дедупликации и сравнение строк.

import { createHash } from 'node:crypto';

export function collapse(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

// Убирает нумерацию и служебные префиксы из заголовка:
// «Глава 1. Алгебра» -> «Алгебра», «1.1.1. Интегралы» -> «Интегралы».
export function cleanCategoryName(raw) {
  let s = collapse(raw);
  s = s.replace(/^(глава|раздел|часть|тема|параграф|§)\s*[№]?\s*\d+(?:[.:)]|\s)+/i, '');
  s = s.replace(/^\d+(?:\.\d+)*[.)]?\s+/, '');
  s = s.replace(/^[—–-]\s*/, '');
  s = s.replace(/[.:;,]+$/, '');
  return collapse(s);
}

// Ключ для сопоставления: регистр, ё/е, пунктуация и пробелы не важны.
export function normKey(raw) {
  return String(raw ?? '')
    .normalize('NFKC')
    .replace(/ё/g, 'е')
    .replace(/Ё/g, 'Е')
    .toLocaleLowerCase('ru-RU')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// Ключ текста задачи для дедупликации: пробелы и пунктуация не важны,
// но математические знаки сохраняются, иначе «+4» и «−4» совпадут.
const KEEP = /[^\p{L}\p{N}+\-*/=<>^%±≤≥≠≈∫∑√∞()[\]{}|_]/gu;

export function statementKey(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .toLocaleLowerCase('ru-RU')
    .replace(/ё/g, 'е')
    .replace(/[−–—]/g, '-')
    .replace(/\s+/g, '')
    .replace(KEEP, '');
}

export function hashStatement(text) {
  return createHash('sha256').update(statementKey(text)).digest('hex');
}

export function hashFile(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const cur = new Array(b.length + 1);

  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    prev = cur.slice();
  }
  return prev[b.length];
}

// Сходство 0..1. Нужно, чтобы не плодить «Интегралы» и «Интеграл».
export function similarity(a, b) {
  if (!a && !b) return 1;
  const max = Math.max(a.length, b.length);
  if (!max) return 1;
  return 1 - levenshtein(a, b) / max;
}
