import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { OpenAIProvider } from '../src/ai/openai.js';

async function startServer(handler) {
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

function providerFor(url, overrides = {}) {
  return new OpenAIProvider({
    baseUrl: url,
    apiKey: 'test-key',
    model: 'test-model',
    maxTokens: 100,
    maxRetries: 3,
    timeoutMs: 2000,
    jsonMode: true,
    ...overrides,
  });
}

const payload = {
  title: 'Книга',
  chunk: { text: '1. Найдите интеграл ∫ x dx.', pageFrom: 1, pageTo: 1 },
  headingPath: ['Алгебра', 'Интегралы', 'Простейшие'],
  contextBefore: '',
  catalog: [],
};

test('клиент разбирает JSON в markdown-обёртке', async (t) => {
  const requests = [];
  const { server, url } = await startServer((req, res, body) => {
    requests.push({ headers: req.headers, body: JSON.parse(body) });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: '```json\n{"tasks":[{"number":"1","statement":"Найдите интеграл ∫ x dx.","section":"Алгебра","topic":"Интегралы","subtopic":"Простейшие","confidence":0.9}]}\n```',
        },
      }],
    }));
  });
  t.after(() => server.close());

  const tasks = await providerFor(url).extractTasks(payload);

  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].statement, 'Найдите интеграл ∫ x dx.');
  assert.equal(tasks[0].section, 'Алгебра');
  assert.equal(tasks[0].confidence, 0.9);
  assert.equal(requests[0].headers.authorization, 'Bearer test-key');
  assert.equal(requests[0].body.model, 'test-model');
  assert.equal(requests[0].body.response_format.type, 'json_object');
});

test('при 400 без поддержки response_format клиент повторяет запрос', async (t) => {
  const bodies = [];
  const { server, url } = await startServer((req, res, body) => {
    bodies.push(JSON.parse(body));
    if (bodies.length === 1) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'response_format is not supported' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '{"tasks":[]}' } }] }));
  });
  t.after(() => server.close());

  const tasks = await providerFor(url).extractTasks(payload);
  assert.deepEqual(tasks, []);
  assert.equal(bodies.length, 2);
  assert.ok(bodies[0].response_format);
  assert.equal(bodies[1].response_format, undefined);
});

test('при 400 на max_tokens клиент убирает и его', async (t) => {
  const bodies = [];
  const { server, url } = await startServer((req, res, body) => {
    bodies.push(JSON.parse(body));
    if (bodies.length < 3) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unsupported parameter' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '{"tasks":[]}' } }] }));
  });
  t.after(() => server.close());

  const tasks = await providerFor(url).extractTasks(payload);
  assert.deepEqual(tasks, []);
  assert.equal(bodies.length, 3);
  assert.ok(bodies[0].response_format && bodies[0].max_tokens);
  assert.equal(bodies[1].response_format, undefined);
  assert.ok(bodies[1].max_tokens);
  assert.equal(bodies[2].max_tokens, undefined);
});

test('клиент повторяет запрос после 500', async (t) => {
  let calls = 0;
  const { server, url } = await startServer((req, res) => {
    calls++;
    if (calls === 1) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'temporary' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '{"tasks":[]}' } }] }));
  });
  t.after(() => server.close());

  const tasks = await providerFor(url).extractTasks(payload);
  assert.deepEqual(tasks, []);
  assert.equal(calls, 2);
});

test('ошибка авторизации не повторяется', async (t) => {
  let calls = 0;
  const { server, url } = await startServer((req, res) => {
    calls++;
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'invalid api key' }));
  });
  t.after(() => server.close());

  await assert.rejects(() => providerFor(url).extractTasks(payload), /401/);
  assert.equal(calls, 1);
});

test('анализ структуры возвращает нормализованные категории', async (t) => {
  const { server, url } = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: '{"categories":[{"section":"Алгебра","topic":"Интегралы","subtopic":null}]}',
        },
      }],
    }));
  });
  t.after(() => server.close());

  const categories = await providerFor(url).analyzeCatalog({ title: 'Книга', outline: [], catalog: [] });
  assert.deepEqual(categories, [{ section: 'Алгебра', topic: 'Интегралы', subtopic: null }]);
});
