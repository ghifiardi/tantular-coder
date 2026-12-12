import test from 'node:test';
import assert from 'node:assert/strict';
import { validate, assertSupportedSchema } from '../../src/validation/schema-lite.mjs';
import { MockProvider } from '../../src/providers/mock.mjs';
import { mergeCapabilities, fromOllamaShow, isCloudModelName } from '../../src/providers/capabilities.mjs';

const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['a'],
  properties: {
    a: { type: 'string', minLength: 1, maxLength: 3, pattern: '^[a-z]+$' },
    n: { type: 'integer', minimum: 0, maximum: 5 },
    l: { type: 'array', maxItems: 2, items: { type: 'string', enum: ['x', 'y'] } },
  },
};

test('schema-lite validates the supported subset', () => {
  assertSupportedSchema(schema);
  assert.deepEqual(validate(schema, { a: 'ab', n: 2, l: ['x'] }), []);
  assert.ok(validate(schema, {}).length > 0);
  assert.ok(validate(schema, { a: 'ABCD' }).length >= 2);
  assert.ok(validate(schema, { a: 'a', n: 1.5 }).length > 0);
  assert.ok(validate(schema, { a: 'a', n: 9 }).length > 0);
  assert.ok(validate(schema, { a: 'a', l: ['x', 'y', 'x'] }).length > 0);
  assert.ok(validate(schema, { a: 'a', l: ['z'] }).length > 0);
  assert.ok(validate(schema, { a: 'a', extra: 1 }).length > 0);
});

test('schemas with unsupported keywords or open objects are rejected at definition time', () => {
  assert.throws(() => assertSupportedSchema({ type: 'object', properties: {} }));
  assert.throws(() => assertSupportedSchema({ type: 'string', format: 'uri' }));
});

test('mock provider is deterministic and records requests', async () => {
  const p = new MockProvider({ script: [{ response: { content: 'hi' } }, { response: { toolCalls: [{ name: 'read_file', arguments: { path: 'a' } }] } }] });
  const signal = new AbortController().signal;
  const req = { system: 's', messages: [], reasoning: { mode: 'off' }, sampling: { temperature: 0 }, limits: { maxOutputTokens: 10, contextTokens: 100, timeoutMs: 1000 }, residency: { keepAlive: null } };
  const r1 = await p.chat(req, { signal });
  assert.equal(r1.content, 'hi');
  assert.equal(r1.finishReason, 'stop');
  const r2 = await p.chat(req, { signal });
  assert.equal(r2.finishReason, 'tool_calls');
  assert.equal(r2.toolCalls[0].argumentsRaw, '{"path":"a"}');
  await assert.rejects(p.chat(req, { signal }), { code: 'MOCK_SCRIPT_EXHAUSTED' });
  assert.equal(p.requests.length, 3);
});

test('mock provider honours cancellation and timeouts during delays', async () => {
  const p = new MockProvider({ script: [{ delayMs: 5000, response: { content: 'late' } }, { delayMs: 5000, response: { content: 'late' } }] });
  const req = /** @type {any} */ ({ messages: [] });
  await assert.rejects(p.chat(req, { signal: AbortSignal.timeout(20) }), { code: 'TIMEOUT' });
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 10);
  await assert.rejects(p.chat(req, { signal: ac.signal }), { code: 'CANCELLED' });
});

test('capability detection can add risk flags but never clear them', () => {
  const declared = { cloudBacked: true, systemPromptConflict: true };
  const merged = mergeCapabilities(declared, { cloudBacked: false, systemPromptConflict: false, nativeToolCalls: true });
  assert.equal(merged.cloudBacked, true);
  assert.equal(merged.systemPromptConflict, true);
  assert.equal(merged.nativeToolCalls, true);
});

test('Ollama /api/show parsing detects tools, thinking, context, embedded system prompt and remote models', () => {
  const d = fromOllamaShow({ capabilities: ['completion', 'tools', 'thinking'], model_info: { 'qwen35.context_length': 262144 }, system: 'Anda adalah Tantular Office' });
  assert.equal(d.nativeToolCalls, true);
  assert.equal(d.reasoning?.control, 'ollama-think');
  assert.equal(d.maxContextTokens, 262144);
  assert.equal(d.systemPromptConflict, true);
  assert.equal(fromOllamaShow({ remote_host: 'https://ollama.com:443', remote_model: 'glm-5.3' }).cloudBacked, true);
});

test('cloud model names are recognised', () => {
  for (const m of ['glm-5.3:cloud', 'qwen3.5:cloud', 'gpt-oss:120b-cloud']) assert.equal(isCloudModelName(m), true, m);
  for (const m of ['qwen3.5:9b', 'ghifidanukusumo/tantular:lite', 'cloudflare-coder:1b']) assert.equal(isCloudModelName(m), false, m);
});
