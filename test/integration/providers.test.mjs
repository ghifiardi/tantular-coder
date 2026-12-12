// Provider adapters against loopback test servers (offline; no real model).
// Covers: explicit configuration, tool-call round trips, provider failures, timeouts, redirects,
// response caps, capability detection of cloud-backed models, credential hygiene.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, sendJson } from '../helpers/server.mjs';
import { createProvider } from '../../src/providers/registry.mjs';
import { STATES, classifyResponse } from '../../src/validation/response-classifier.mjs';

const req = (over = {}) => ({
  system: 'You are Tantular Coder.',
  messages: [
    { role: 'user', content: 'read src/main.py' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read_file', arguments: { path: 'src/main.py' } }], reasoningText: 'SECRET-REASONING' },
    { role: 'tool', content: '<untrusted-data>x</untrusted-data>', toolCallId: 'c1', toolName: 'read_file' },
  ],
  tools: [{ name: 'read_file', description: 'd', parameters: { type: 'object', additionalProperties: false, properties: { path: { type: 'string' } } } }],
  reasoning: { mode: 'off' },
  sampling: { temperature: 0, seed: 7 },
  limits: { maxOutputTokens: 512, contextTokens: 4096, timeoutMs: 5000 },
  residency: { keepAlive: '5m' },
  ...over,
});
const signal = () => new AbortController().signal;
const MAX = 8 * 1024 * 1024;

test('Ollama: every control is sent explicitly (system, think, num_ctx, num_predict, keep_alive, seed)', async () => {
  const srv = await startServer((r, res) =>
    sendJson(res, { model: 'qwen3.5:9b', done: true, done_reason: 'stop', message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'a.py' } } }] }, prompt_eval_count: 302, eval_count: 27, load_duration: 30_801_000_000, eval_duration: 1_080_000_000, total_duration: 33_154_000_000 }),
  );
  try {
    const { provider } = createProvider({ kind: 'ollama', baseUrl: srv.url, model: 'qwen3.5:9b', maxResponseBytes: MAX });
    const r = await provider.chat(req(), { signal: signal() });
    const body = srv.requests[0].body;
    assert.equal(srv.requests[0].url, '/api/chat');
    assert.equal(body.messages[0].role, 'system');
    assert.equal(body.messages[0].content, 'You are Tantular Coder.');
    assert.equal(body.think, false);
    assert.deepEqual(body.options, { num_ctx: 4096, num_predict: 512, temperature: 0, seed: 7 });
    assert.equal(body.keep_alive, '5m');
    assert.equal(body.stream, false);
    assert.deepEqual(body.messages[2].tool_calls, [{ function: { name: 'read_file', arguments: { path: 'src/main.py' } } }]);
    assert.equal(body.messages[3].tool_name, 'read_file');
    assert.ok(!JSON.stringify(body).includes('SECRET-REASONING'), 'reasoning stripped from history by default');
    assert.equal(r.finishReason, 'tool_calls');
    assert.equal(r.timings.loadMs, 30801);
    assert.equal(provider.describe().locality, 'local');
  } finally {
    await srv.close();
  }
});

test('Ollama: reasoning on is explicit too', async () => {
  const srv = await startServer((r, res) => sendJson(res, { done: true, done_reason: 'stop', message: { content: 'ok' } }));
  try {
    const { provider } = createProvider({ kind: 'ollama', baseUrl: srv.url, model: 'qwen3.5:9b', maxResponseBytes: MAX });
    await provider.chat(req({ reasoning: { mode: 'on' } }), { signal: signal() });
    assert.equal(srv.requests[0].body.think, true);
  } finally {
    await srv.close();
  }
});

test('Ollama capability detection marks a cloud-backed model remote even on localhost', async () => {
  const srv = await startServer((r, res) => sendJson(res, { capabilities: ['completion', 'tools'], remote_host: 'https://ollama.com:443', remote_model: 'x' }));
  try {
    const { provider } = createProvider({ kind: 'ollama', baseUrl: srv.url, model: 'looks-local:latest', maxResponseBytes: MAX });
    assert.equal(provider.describe().locality, 'local');
    await provider.detectCapabilities({ signal: signal() });
    assert.equal(provider.describe().locality, 'remote');
  } finally {
    await srv.close();
  }
});

test('Ollama profiles: tantular-lite is flagged for its embedded Office system prompt; cloud tags are remote', () => {
  const lite = createProvider({ kind: 'ollama', model: 'ghifidanukusumo/tantular:lite', maxResponseBytes: MAX });
  assert.equal(lite.profile.id, 'tantular-lite');
  assert.equal(lite.provider.capabilities.systemPromptConflict, true);
  for (const model of ['glm-5.3:cloud', 'qwen3.5:cloud']) assert.equal(createProvider({ kind: 'ollama', model, maxResponseBytes: MAX }).provider.describe().locality, 'remote');
});

test('OpenAI-compatible: string arguments, tool_call_id, auth from env, reasoning control', async () => {
  const srv = await startServer((r, res) =>
    sendJson(res, { model: 'm', choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'z1', type: 'function', function: { name: 'read_file', arguments: '{"path":"b.py"}' } }] } }], usage: { prompt_tokens: 3, completion_tokens: 2 } }),
  );
  process.env.TC_TEST_KEY = 'test-key-value-not-real';
  try {
    const { provider } = createProvider({ kind: 'openai-compatible', baseUrl: `${srv.url}/v1`, model: 'm', apiKeyEnv: 'TC_TEST_KEY', maxResponseBytes: MAX });
    assert.equal(provider.describe().locality, 'unverified');
    provider.capabilities.reasoning = { control: 'chat-template-kwargs', levels: [], defaultOn: false, historyPolicy: 'strip' };
    const r = await provider.chat(req(), { signal: signal() });
    const sent = srv.requests[0];
    assert.equal(sent.url, '/v1/chat/completions');
    assert.equal(sent.headers.authorization, 'Bearer test-key-value-not-real');
    assert.equal(sent.body.messages[2].tool_calls[0].function.arguments, '{"path":"src/main.py"}');
    assert.equal(sent.body.messages[3].tool_call_id, 'c1');
    assert.deepEqual(sent.body.chat_template_kwargs, { enable_thinking: false });
    assert.equal(sent.body.max_tokens, 512);
    const c = classifyResponse(r, { registry: new Map([['read_file', { schema: { type: 'object', additionalProperties: false, properties: { path: { type: 'string' } } } }]]), allowedTools: new Set(['read_file']) });
    assert.equal(c.state, STATES.TOOL_CALLS_READY);
  } finally {
    delete process.env.TC_TEST_KEY;
    await srv.close();
  }
});

test('provider failures map to typed errors: HTTP 500 (retryable), 400, invalid JSON, oversized body', async () => {
  let mode = 'h500';
  const srv = await startServer((r, res) => {
    if (mode === 'h500') return sendJson(res, { error: 'boom' }, 500);
    if (mode === 'h400') return sendJson(res, { error: 'bad' }, 400);
    if (mode === 'badjson') return res.writeHead(200).end('{not json');
    return res.writeHead(200).end('x'.repeat(2048));
  });
  try {
    const { provider } = createProvider({ kind: 'ollama', baseUrl: srv.url, model: 'qwen3.5:9b', maxResponseBytes: 1024 });
    await assert.rejects(provider.chat(req(), { signal: signal() }), (e) => e.code === 'HTTP_ERROR' && e.retryable === true);
    mode = 'h400';
    await assert.rejects(provider.chat(req(), { signal: signal() }), (e) => e.code === 'HTTP_ERROR' && e.retryable === false);
    mode = 'badjson';
    await assert.rejects(provider.chat(req(), { signal: signal() }), { code: 'INVALID_JSON' });
    mode = 'big';
    await assert.rejects(provider.chat(req(), { signal: signal() }), { code: 'BODY_TOO_LARGE' });
  } finally {
    await srv.close();
  }
});

test('request timeout and caller cancellation are enforced', async () => {
  const srv = await startServer(() => new Promise(() => {})); // never responds
  try {
    const { provider } = createProvider({ kind: 'ollama', baseUrl: srv.url, model: 'qwen3.5:9b', maxResponseBytes: MAX });
    const t0 = Date.now();
    await assert.rejects(provider.chat(req({ limits: { maxOutputTokens: 10, contextTokens: 100, timeoutMs: 150 } }), { signal: signal() }), { code: 'TIMEOUT' });
    assert.ok(Date.now() - t0 < 3000);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    await assert.rejects(provider.chat(req(), { signal: ac.signal }), { code: 'CANCELLED' });
  } finally {
    await srv.close();
  }
});

test('fractional timeouts (computed from elapsed run time) are accepted by the HTTP layer', async () => {
  const srv = await startServer((r, res) => sendJson(res, { done: true, done_reason: 'stop', message: { content: 'ok' } }));
  try {
    const { provider } = createProvider({ kind: 'ollama', baseUrl: srv.url, model: 'qwen3.5:9b', maxResponseBytes: MAX });
    const r = await provider.chat(req({ limits: { maxOutputTokens: 10, contextTokens: 100, timeoutMs: 119999.5 } }), { signal: signal() });
    assert.equal(r.content, 'ok');
  } finally {
    await srv.close();
  }
});

test('redirects are refused (no following to other destinations)', async () => {
  const srv = await startServer((r, res) => res.writeHead(302, { location: 'https://example.com/steal' }).end());
  try {
    const { provider } = createProvider({ kind: 'ollama', baseUrl: srv.url, model: 'qwen3.5:9b', maxResponseBytes: MAX });
    await assert.rejects(provider.chat(req(), { signal: signal() }), { code: 'REDIRECT_REFUSED' });
    assert.equal(srv.requests.length, 1);
  } finally {
    await srv.close();
  }
});

test('connection failures are NETWORK errors; forbidden base URLs are refused at construction', async () => {
  const srv = await startServer(() => {});
  const url = srv.url;
  await srv.close();
  const { provider } = createProvider({ kind: 'ollama', baseUrl: url, model: 'qwen3.5:9b', maxResponseBytes: MAX });
  await assert.rejects(provider.chat(req(), { signal: signal() }), { code: 'NETWORK' });
  assert.throws(() => createProvider({ kind: 'ollama', baseUrl: 'http://169.254.169.254', model: 'x', maxResponseBytes: MAX }), { rule: 'endpoint-link-local' });
  assert.throws(() => createProvider({ kind: 'openai-compatible', model: 'x', maxResponseBytes: MAX }), { code: 'BASE_URL_REQUIRED' });
});
