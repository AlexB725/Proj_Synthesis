import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { extractPdf } from '../src/pdf/extract.js';
import { buildChunks } from '../src/pdf/chunk.js';
import { ROOT } from '../src/config.js';

const sample = path.join(ROOT, 'samples', 'sample-textbook.pdf');

test('фрагменты не смешивают разделы и не включают теорию из ответов', async (t) => {
  if (!fs.existsSync(sample)) {
    t.skip('нет samples/sample-textbook.pdf — запустите npm run sample');
    return;
  }

  const { blocks } = await extractPdf(sample);
  const chunks = buildChunks(blocks, { chunkChars: 3500, contextChars: 900 });

  assert.ok(chunks.length >= 5);

  for (const chunk of chunks) {
    assert.ok(chunk.text.trim().length > 0);
    assert.ok(chunk.headingPath.length >= 1);
    assert.ok(!chunk.text.includes('Оглавление'));
    assert.ok(!/^Ответы$/m.test(chunk.text));
    assert.ok(chunk.pageFrom <= chunk.pageTo);
  }

  const tasks = chunks.filter((c) => c.text.includes('Вычислите интеграл'));
  assert.ok(tasks.length >= 1);
  assert.deepEqual(tasks[0].headingPath.slice(-1), ['1.1.1. Интегрирование рациональных дробей']);

  assert.ok(chunks.some((c) => c.contextBefore.length > 0), 'у части фрагментов есть контекст');
});

test('длинный блок режется на части', () => {
  const blocks = [{
    page: 1,
    kind: 'text',
    text: 'Предложение с формулой x + 1. '.repeat(400),
    path: ['Раздел', 'Тема', 'Подтема'],
  }];

  const chunks = buildChunks(blocks, { chunkChars: 1000, contextChars: 100 });
  assert.ok(chunks.length >= 4);
  assert.ok(chunks.every((c) => c.text.length <= 1600));
  assert.ok(chunks.every((c) => c.headingPath.length === 3));
});
