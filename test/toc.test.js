import test from 'node:test';
import assert from 'node:assert/strict';
import { blocksFromTextPages } from '../src/pdf/from-text.js';
import { parseToc, applyTocStructure } from '../src/pdf/toc.js';
import { normalizeOcrEngine } from '../src/ocr/index.js';

const pages = [
  {
    page: 1,
    text: [
      'ЧАСТЬ ПЕРВАЯ. ВВЕДЕНИЕ',
      '1. ПОНЯТИЕ ФУНКЦИИ 2',
      '2. ПРЕДЕЛ 3',
      'ОТВЕТЫ 4',
    ].join('\n'),
  },
  {
    page: 2,
    text: ['§ 1. ПОНЯТИЕ ФУНКЦИИ', '1. Доказать, что функция ограничена.', '2. Найти область определения.'].join('\n'),
  },
  {
    page: 3,
    text: ['§ 2. ПРЕДЕЛ', '3. Вычислить предел последовательности.'].join('\n'),
  },
  {
    page: 4,
    text: ['ОТВЕТЫ', '1. Указание. Рассмотреть два случая.', '2. x >= 1.'].join('\n'),
  },
];

test('оглавление OCR задаёт структуру и пути задач', () => {
  const toc = parseToc(pages);
  assert.ok(toc.entries.length >= 2);
  assert.equal(toc.answersPage, 4);

  const raw = blocksFromTextPages(pages);
  const blocks = applyTocStructure(raw, toc);

  const task1 = blocks.find((block) => block.kind === 'text' && block.text.startsWith('1. Доказать'));
  assert.ok(task1);
  assert.deepEqual(task1.path, ['Часть первая. Введение', '1. Понятие функции']);

  const task3 = blocks.find((block) => block.kind === 'text' && block.text.startsWith('3. Вычислить'));
  assert.ok(task3);
  assert.deepEqual(task3.path, ['Часть первая. Введение', '2. Предел']);

  const answers = blocks.filter((block) => block.kind === 'answers');
  assert.ok(answers.length >= 2);
  assert.ok(!blocks.some((block) => block.kind === 'text' && block.text.startsWith('1. Указание')));
});

test('движок OCR проверяется до запуска', () => {
  assert.equal(normalizeOcrEngine(undefined), 'auto');
  assert.equal(normalizeOcrEngine('Windows'), 'windows');
  assert.equal(normalizeOcrEngine('deepseek'), 'deepseek');
  assert.throws(() => normalizeOcrEngine('tesseract'), /Неизвестный OCR-движок/);
});
