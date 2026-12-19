import test from 'node:test';
import assert from 'node:assert/strict';
import { blocksFromTextPages } from '../src/pdf/from-text.js';
import { cleanOcrText, parsePageRange } from '../src/ocr/deepseek.js';

const pages = [
  {
    page: 9,
    text: [
      'ГЛАВА 1. ВВЕДЕНИЕ В АНАЛИЗ',
      '§ 1. ПОНЯТИЕ ФУНКЦИИ',
      '1. Доказать, что если a и b — числа одного знака, то',
      'a/b + b/a >= 2.',
      '',
      '2. Найти область определения функции y = sqrt(x - 1).',
    ].join('\n'),
  },
  {
    page: 10,
    text: [
      '§ 2. ПРЕДЕЛ ПОСЛЕДОВАТЕЛЬНОСТИ',
      '3. Доказать, что последовательность x_n = 1/n сходится.',
    ].join('\n'),
  },
  {
    page: 620,
    text: [
      'ОТВЕТЫ',
      '1. Указание. Рассмотреть два случая.',
      '2. x >= 1.',
    ].join('\n'),
  },
];

test('блоки из OCR: заголовки, задачи и пути', () => {
  const blocks = blocksFromTextPages(pages);

  const chapter = blocks.find((b) => b.kind === 'heading' && b.level === 1);
  assert.equal(chapter.text, 'Введение в анализ');
  assert.deepEqual(chapter.path, ['Введение в анализ']);

  const section = blocks.find((b) => b.kind === 'heading' && b.text === 'Понятие функции');
  assert.equal(section.level, 2);

  const task1 = blocks.find((b) => b.kind === 'text' && b.text.startsWith('1. Доказать'));
  assert.ok(task1, 'задача сохранена отдельным блоком');
  assert.deepEqual(task1.path, ['Введение в анализ', 'Понятие функции']);

  const task2 = blocks.find((b) => b.kind === 'text' && b.text.startsWith('2. Найти область'));
  assert.deepEqual(task2.path, ['Введение в анализ', 'Понятие функции']);

  const task3 = blocks.find((b) => b.kind === 'text' && b.text.startsWith('3. Доказать'));
  assert.deepEqual(task3.path, ['Введение в анализ', 'Предел последовательности']);
});

test('ответы сохраняются отдельным типом и не попадают в задачи', () => {
  const blocks = blocksFromTextPages(pages);

  const answers = blocks.filter((b) => b.kind === 'answers');
  assert.ok(answers.length >= 2);
  assert.ok(answers.some((b) => b.text.includes('Рассмотреть два случая')));
  assert.ok(!blocks.some((b) => b.kind === 'text' && b.text.startsWith('1. Указание')));
});

test('строки оглавления не считаются задачами', () => {
  const blocks = blocksFromTextPages([{
    page: 5,
    text: [
      'ОГЛАВЛЕНИЕ',
      'Глава 1. Введение в анализ ....... 9',
      '§ 1. Понятие функции ............. 9',
      '§ 2. Предел последовательности ... 24',
    ].join('\n'),
  }]);

  const toc = blocks.filter((b) => b.kind === 'toc');
  assert.equal(toc.length, 3);
  assert.ok(blocks.some((b) => b.kind === 'heading' && b.text === 'Оглавление'));
});

test('повторяющиеся колонтитулы выкидываются', () => {
  const repeated = Array.from({ length: 6 }, (_, i) => ({
    page: 11 + i,
    text: ['Б.П. ДЕМИДОВИЧ. СБОРНИК ЗАДАЧ', `${10 + i}. Найти предел функции.`].join('\n'),
  }));

  const blocks = blocksFromTextPages(repeated);
  assert.ok(blocks.every((b) => !b.text.includes('СБОРНИК ЗАДАЧ')));
});

test('OCR-разметка с координатами удаляется', () => {
  const raw = '<｜ref｜>Глава 1<｜/ref｜><｜box｜>[[52, 40, 948, 96]]<｜/box｜>\n'
    + '<｜ref｜>§ 2. Предел<｜/ref｜><｜box｜>[[52, 120, 700, 150]]<｜/box｜>';
  assert.equal(cleanOcrText(raw), 'Глава 1\n§ 2. Предел');
});

test('диапазон страниц разбирается в разных формах', () => {
  assert.deepEqual(parsePageRange('12-90'), { from: 12, to: 90 });
  assert.deepEqual(parsePageRange('7'), { from: 7, to: 7 });
  assert.deepEqual(parsePageRange('5-'), { from: 5, to: null });
  assert.equal(parsePageRange(undefined), null);
  assert.throws(() => parsePageRange('90-12'), /перевёрнут/);
});
