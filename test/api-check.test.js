import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { checkApiKey } from '../src/ai/check.js';

async function startServer(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (part) => { body += part; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      handler(req, res, body);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    server,
    requests,
    url: `http://127.0.0.1:${server.address().port}/v1`,
  };
}

function configFor(url, overrides = {}) {
  return {
    mode: 'real',
    baseUrl: url,
    apiKey: 'test-key',
    model: 'test-model',
    ...overrides,
  };
}

test('mock-режим не требует ключ', async () => {
  const result = await checkApiKey({ mode: 'mock', apiKey: '', model: '' });
  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
});

test('рабочий ключ проверяется через GET /models', async (t) => {
  const { server, requests, url } = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
  });
  t.after(() => server.close());

  const result = await checkApiKey(configFor(url));

  assert.equal(result.ok, true);
  assert.equal(result.skipped, false);
  assert.match(result.message, /API-ключ работает/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'GET');
  assert.equal(requests[0].url, '/v1/models');
  assert.equal(requests[0].headers.authorization, 'Bearer test-key');
});

test('неверный ключ даёт понятную причину', async (t) => {
  const { server, url } = await startServer((req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
  });
  t.after(() => server.close());

  const result = await checkApiKey(configFor(url));

  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
  assert.match(result.error, /ключ не принят/);
  assert.match(result.error, /Invalid API key/);
  assert.ok(!result.error.includes('test-key'), 'ключ не попадает в сообщение');
});

test('если /models не поддерживается, ключ проверяется запросом к модели', async (t) => {
  const { server, requests, url } = await startServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Not found' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'pong' } }] }));
  });
  t.after(() => server.close());

  const result = await checkApiKey(configFor(url));

  assert.equal(result.ok, true);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].method, 'POST');
  assert.equal(requests[1].url, '/v1/chat/completions');
  const body = JSON.parse(requests[1].body);
  assert.equal(body.max_tokens, 1);
});

test('отсутствие ключа и модели объясняется отдельно', async () => {
  const noKey = await checkApiKey({ mode: 'real', baseUrl: 'http://127.0.0.1:1/v1', apiKey: '', model: 'm' });
  assert.equal(noKey.ok, false);
  assert.match(noKey.error, /AI_API_KEY/);

  const noModel = await checkApiKey({ mode: 'real', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', model: '' });
  assert.equal(noModel.ok, false);
  assert.match(noModel.error, /AI_MODEL/);
});
