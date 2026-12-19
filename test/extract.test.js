import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { extractPdf } from '../src/pdf/extract.js';
import { ROOT } from '../src/config.js';

const sample = path.join(ROOT, 'samples', 'sample-textbook.pdf');

test('PDF разбирается на блоки с заголовками и путями', async (t) => {
  if (!fs.existsSync(sample)) {
    t.skip('нет samples/sample-textbook.pdf — запустите npm run sample');
    return;
  }

  const result = await extractPdf(sample);

  assert.equal(result.totalPages, 5);
  assert.deepEqual(result.lowTextPages, []);
  assert.ok(result.blocks.length > 25);

  const chapter = result.blocks.find((b) => b.text === 'Глава 1. Алгебра' && b.kind === 'heading');
  assert.ok(chapter, 'заголовок главы найден');
  assert.equal(chapter.kind, 'heading');
  assert.equal(chapter.level, 1);

  const toc = result.blocks.find((b) => b.text === 'Оглавление');
  assert.ok(toc);
  assert.equal(toc.kind, 'heading');
  assert.ok(result.blocks.filter((b) => b.kind === 'toc').length >= 5, 'строки оглавления сохранены отдельно');

  const answers = result.blocks.find((b) => b.text === 'Ответы');
  assert.ok(answers);
  assert.ok(result.blocks.filter((b) => b.kind === 'answers').length >= 5, 'ответы сохранены отдельно');

  const task = result.blocks.find((b) => b.text.startsWith('1. Вычислите интеграл'));
  assert.ok(task, 'задача найдена');
  assert.deepEqual(task.path, [
    'Глава 1. Алгебра',
    '1.1. Интегралы',
    '1.1.1. Интегрирование рациональных дробей',
  ]);

  const theory = result.blocks.find((b) => b.text.includes('Неопределённым интегралом'));
  assert.ok(theory, 'теория не выброшена');
  assert.equal(theory.kind, 'text');
});
