import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { OpenAIProvider } from '../src/ai/openai.js';
import {
  filterProblemsByCategories,
  pickSampleProblems,
  describeBasis,
  buildGenerateMessages,
  normalizeGeneratedProblem,
  buildSolveMessages,
  normalizeSolution,
} from '../src/ai/generate.js';

const PROBLEMS = [
  { id: 1, statement: 'Решите x^2 = 9.', answer: '±3', section_id: 1, topic_id: 10, subtopic_id: 100, section: 'Алгебра', topic: 'Уравнения', subtopic: 'Квадратные' },
  { id: 2, statement: 'Решите x + 2 = 5.', answer: '3', section_id: 1, topic_id: 10, subtopic_id: 101, section: 'Алгебра', topic: 'Уравнения', subtopic: 'Линейные' },
  { id: 3, statement: 'Найдите площадь круга радиуса 2.', answer: '4π', section_id: 2, topic_id: 20, subtopic_id: 200, section: 'Геометрия', topic: 'Площади', subtopic: 'Круг' },
  { id: 4, statement: '   ', answer: null, section_id: 2, topic_id: 20, subtopic_id: 200, section: 'Геометрия', topic: 'Площади', subtopic: 'Круг' },
];

test('выборка задач учитывает раздел, тему и подтему', () => {
  assert.deepEqual(
    filterProblemsByCategories(PROBLEMS, { sectionIds: [1] }).map((p) => p.id),
    [1, 2],
  );
  assert.deepEqual(
    filterProblemsByCategories(PROBLEMS, { topicIds: [20], subtopicIds: [200] }).map((p) => p.id),
    [3, 4],
  );
  assert.deepEqual(filterProblemsByCategories(PROBLEMS, { sectionIds: [2], topicIds: [10] }), []);
  assert.equal(filterProblemsByCategories(PROBLEMS, {}).length, 4);
});

test('для примеров берётся ограниченная случайная выборка без пустых задач', () => {
  const pool = Array.from({ length: 10 }, (_, index) => ({
    id: index + 1,
    statement: `Задача ${index + 1}`,
  }));
  pool.push({ id: 99, statement: '   ' });

  const picked = pickSampleProblems(pool, { limit: 4, random: () => 0.5 });
  assert.equal(picked.length, 4);
  assert.ok(picked.every((problem) => problem.id !== 99));
  assert.equal(new Set(picked.map((problem) => problem.id)).size, 4);

  assert.equal(pickSampleProblems(pool.slice(0, 2), { limit: 6 }).length, 2);
  assert.deepEqual(pickSampleProblems([], { limit: 6 }), []);
});

test('описание выборки показывает категорию или разные уровни', () => {
  assert.equal(describeBasis([PROBLEMS[0], PROBLEMS[1]]), 'Алгебра · Уравнения · разные подтемы');
  assert.equal(describeBasis([PROBLEMS[0]]), 'Алгебра · Уравнения · Квадратные');
  assert.equal(describeBasis([PROBLEMS[0], PROBLEMS[2]]), 'разные разделы · разные темы · разные подтемы');
  assert.equal(describeBasis([]), 'архив задач');
});

test('промпт генерации содержит примеры, категорию и требует JSON', () => {
  const messages = buildGenerateMessages({
    category: 'Алгебра · Уравнения',
    samples: [
      { ...PROBLEMS[0], statement: `Решите x^2 = 9. <*images/1.png*>` },
      PROBLEMS[1],
    ],
  });

  assert.equal(messages[0].role, 'system');
  assert.equal(messages[1].role, 'user');
  assert.match(messages[1].content, /Категория: Алгебра · Уравнения/);
  assert.match(messages[1].content, /Пример 1/);
  assert.match(messages[1].content, /Пример 2/);
  assert.match(messages[1].content, /\[рисунок\]/);
  assert.doesNotMatch(messages[1].content, /<\*/);
  assert.match(messages[1].content, /"statement"/);
  assert.match(messages[1].content, /"answer"/);
});

test('нормализация задачи принимает разные поля и отклоняет пустую', () => {
  assert.deepEqual(
    normalizeGeneratedProblem({ statement: '  Найдите 2 + 2.  ', answer: ' 4 ' }),
    { statement: 'Найдите 2 + 2.', answer: '4' },
  );
  assert.deepEqual(
    normalizeGeneratedProblem({ problem: 'Вычислите 3 × 4.', result: '12' }),
    { statement: 'Вычислите 3 × 4.', answer: '12' },
  );
  assert.equal(normalizeGeneratedProblem({ statement: 'Вычислите 3 × 4.' }).answer, null);

  assert.throws(() => normalizeGeneratedProblem(null), /неверном формате/);
  assert.throws(() => normalizeGeneratedProblem({ statement: 'коротко' }), /слишком короткое/);
});

test('промпты решений различаются краткостью и включают задачу', () => {
  const short = buildSolveMessages({
    problem: 'Решите x^2 = 9.',
    answer: '±3',
    mode: 'short',
    category: 'Алгебра',
  });
  const detailed = buildSolveMessages({
    problem: 'Решите x^2 = 9.',
    answer: '±3',
    mode: 'detailed',
    category: 'Алгебра',
  });

  assert.match(short[1].content, /краткое решение/i);
  assert.match(short[1].content, /2–5 ключевых шагов/);
  assert.match(detailed[1].content, /подробное решение/i);
  assert.match(detailed[1].content, /300–600 слов/);
  assert.match(short[1].content, /Решите x\^2 = 9\./);
  assert.match(short[1].content, /±3/);
  assert.match(short[1].content, /Ответ: …/);
  assert.match(short[1].content, /Категория: Алгебра/);
  assert.notEqual(short[1].content, detailed[1].content);
});

test('решение очищается от markdown-обёртки и не может быть пустым', () => {
  assert.equal(normalizeSolution('```\n1) x = 3.\nОтвет: 3.\n```'), '1) x = 3.\nОтвет: 3.');
  assert.equal(normalizeSolution('  Ответ: 4.  '), 'Ответ: 4.');
  assert.throws(() => normalizeSolution('   '), /пустое решение/);
});

async function startAiServer(handler) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (part) => { body += part; });
    req.on('end', () => handler(req, res, body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    server,
    url: `http://127.0.0.1:${server.address().port}/v1`,
  };
}

function providerFor(url) {
  return new OpenAIProvider({
    baseUrl: url,
    apiKey: 'test-key',
    model: 'test-model',
    maxTokens: 500,
    maxRetries: 3,
    timeoutMs: 2000,
    jsonMode: true,
  });
}

test('провайдер генерирует задачу в JSON-режиме и решает задачу текстом', async (t) => {
  const requests = [];
  const { server, url } = await startAiServer((req, res, body) => {
    const parsed = JSON.parse(body);
    requests.push(parsed);
    const user = parsed.messages.at(-1).content;
    const content = user.includes('Составь одну новую')
      ? '```json\n{"statement":"Найдите 7 + 5 · 2.","answer":"17"}\n```'
      : '7 + 10 = 17.\nОтвет: 17.';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  t.after(() => server.close());

  const provider = providerFor(url);
  const problem = await provider.generateProblem({
    category: 'Алгебра',
    samples: [PROBLEMS[0]],
  });
  assert.deepEqual(problem, { statement: 'Найдите 7 + 5 · 2.', answer: '17' });
  assert.equal(requests[0].temperature, 0.8);
  assert.equal(requests[0].response_format.type, 'json_object');

  const solution = await provider.solveProblem({
    problem: problem.statement,
    answer: problem.answer,
    mode: 'short',
  });
  assert.equal(solution, '7 + 10 = 17.\nОтвет: 17.');
  assert.equal(requests[1].temperature, 0.2);
  assert.equal(requests[1].response_format, undefined);
});

test('ошибки баланса и ключа API объясняются понятно и не повторяются', async (t) => {
  const cases = [
    { status: 402, body: { error: { message: 'Insufficient Balance' } }, expected: /закончились средства.*Insufficient Balance/ },
    { status: 401, body: { error: { message: 'Invalid API key' } }, expected: /API-ключ не принят.*Invalid API key/ },
  ];

  for (const item of cases) {
    let calls = 0;
    const { server, url } = await startAiServer((req, res) => {
      calls += 1;
      res.writeHead(item.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(item.body));
    });
    t.after(() => server.close());

    await assert.rejects(
      () => providerFor(url).generateProblem({ category: 'Алгебра', samples: [] }),
      item.expected,
    );
    assert.equal(calls, 1);
  }
});
