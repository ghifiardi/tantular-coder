// Response classification regressions, including replays of Phase 0A experiments A1, A2 and B
// (shapes reconstructed from the reported results; not raw captures).
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyResponse, STATES } from '../../src/validation/response-classifier.mjs';
import { fromOllamaChat, fromOpenAIChat } from '../../src/providers/normalize.mjs';
import { makeResponse } from '../../src/providers/provider.mjs';

const registry = new Map([
  ['read_file', { schema: { type: 'object', additionalProperties: false, required: ['path'], properties: { path: { type: 'string', minLength: 1, maxLength: 1024 } } } }],
  ['propose_patch', { schema: { type: 'object', additionalProperties: false, properties: {} } }],
]);
const ctx = { registry, allowedTools: new Set(['read_file']) };
const meta = { endpointHost: '127.0.0.1:11434', httpStatus: 200 };

test('A1 replay: length + empty content + reasoning → INCOMPLETE_REASONING_EXHAUSTED (not success)', () => {
  const resp = fromOllamaChat(
    { model: 'ghifidanukusumo/tantular:lite', done: true, done_reason: 'length', message: { role: 'assistant', content: '', thinking: 'Okay, the user wants...'.repeat(50) }, prompt_eval_count: 264, eval_count: 512, total_duration: 27_747_000_000, load_duration: 12_303_000_000, eval_duration: 14_713_000_000 },
    meta,
  );
  assert.equal(resp.done, true);
  const c = classifyResponse(resp, ctx);
  assert.equal(c.state, STATES.INCOMPLETE_REASONING_EXHAUSTED);
  assert.equal(resp.timings.loadMs, 12303);
  assert.equal(resp.usage.completionTokens, 512);
});

test('A2 replay: content + stop → FINAL_CANDIDATE; fences stripped only on request and recorded', () => {
  const resp = fromOllamaChat(
    { model: 'ghifidanukusumo/tantular:lite', done: true, done_reason: 'stop', message: { role: 'assistant', content: '```python\ndef add(a, b):\n    return a + b\n```' }, eval_count: 25 },
    meta,
  );
  const plain = classifyResponse(resp, ctx);
  assert.equal(plain.state, STATES.FINAL_CANDIDATE);
  assert.ok(plain.content.startsWith('```python'));
  const stripped = classifyResponse(resp, { ...ctx, stripFences: true });
  assert.equal(stripped.content, 'def add(a, b):\n    return a + b');
  assert.ok(stripped.transforms.includes('strip-code-fence'));
});

test('B replay: empty content + valid native tool call → TOOL_CALLS_READY (not a failure)', () => {
  const resp = fromOllamaChat(
    { model: 'qwen3.5:9b', done: true, done_reason: 'stop', message: { role: 'assistant', content: '', tool_calls: [{ id: 'call_twbw9rq6', function: { name: 'read_file', arguments: { path: 'src/main.py' } } }] } },
    meta,
  );
  assert.equal(resp.finishReason, 'tool_calls');
  const c = classifyResponse(resp, ctx);
  assert.equal(c.state, STATES.TOOL_CALLS_READY);
  assert.deepEqual(c.validCalls[0].arguments, { path: 'src/main.py' });
  assert.equal(c.validCalls[0].id, 'call_twbw9rq6');
});

test('done:true with empty content and no tool calls is never success', () => {
  const resp = fromOllamaChat({ done: true, done_reason: 'stop', message: { content: '   ' } }, meta);
  assert.equal(classifyResponse(resp, ctx).state, STATES.EMPTY_RESPONSE);
  const noReason = fromOllamaChat({ done: true, message: { content: '' } }, meta);
  assert.equal(classifyResponse(noReason, ctx).state, STATES.PROTOCOL_ANOMALY);
});

test('token exhaustion without reasoning → INCOMPLETE_TOKEN_EXHAUSTED; partial content → TRUNCATED', () => {
  assert.equal(classifyResponse(makeResponse({ finishReason: 'length' }), ctx).state, STATES.INCOMPLETE_TOKEN_EXHAUSTED);
  assert.equal(classifyResponse(makeResponse({ content: 'def f(', finishReason: 'length' }), ctx).state, STATES.TRUNCATED);
});

test('malformed, unknown, out-of-mode and schema-violating tool calls → TOOL_CALLS_INVALID (fail closed)', () => {
  const mk = (name, argumentsRaw) => makeResponse({ toolCalls: [{ id: 'c1', name, argumentsRaw }], finishReason: 'tool_calls' });
  const codes = {
    MALFORMED_ARGUMENTS: mk('read_file', '{"path": '),
    UNKNOWN_TOOL: mk('run_shell', '{"cmd":"id"}'),
    TOOL_NOT_ALLOWED_IN_MODE: mk('propose_patch', '{}'),
    SCHEMA_VIOLATION: mk('read_file', '{"path": 7}'),
    INVALID_TOOL_NAME: mk('read file', '{}'),
  };
  for (const [code, resp] of Object.entries(codes)) {
    const c = classifyResponse(resp, ctx);
    assert.equal(c.state, STATES.TOOL_CALLS_INVALID, code);
    assert.equal(c.invalidCalls[0].code, code);
    assert.equal(c.validCalls.length, 0);
  }
  const extra = classifyResponse(mk('read_file', '{"path":"a","mode":"w"}'), ctx);
  assert.equal(extra.invalidCalls[0].code, 'SCHEMA_VIOLATION');
  const proto = classifyResponse(mk('read_file', '{"path":"a","__proto__":{"x":1}}'), ctx);
  assert.equal(proto.invalidCalls[0].code, 'MALFORMED_ARGUMENTS');
  const arr = classifyResponse(mk('read_file', '["a"]'), ctx);
  assert.equal(arr.invalidCalls[0].code, 'MALFORMED_ARGUMENTS');
});

test('one invalid call invalidates the whole batch (nothing executes)', () => {
  const resp = makeResponse({
    toolCalls: [
      { id: 'a', name: 'read_file', argumentsRaw: '{"path":"ok.txt"}' },
      { id: 'b', name: 'write_file', argumentsRaw: '{"path":"x"}' },
    ],
    finishReason: 'tool_calls',
  });
  const c = classifyResponse(resp, ctx);
  assert.equal(c.state, STATES.TOOL_CALLS_INVALID);
  assert.equal(c.validCalls.length, 0);
  assert.equal(c.rejectedValidCalls.length, 1);
});

test('oversized arguments and too many calls are rejected', () => {
  const big = makeResponse({ toolCalls: [{ id: 'a', name: 'read_file', argumentsRaw: JSON.stringify({ path: 'x'.repeat(21_000) }) }], finishReason: 'tool_calls' });
  assert.equal(classifyResponse(big, ctx).invalidCalls[0].code, 'ARGUMENTS_TOO_LARGE');
  const many = makeResponse({ toolCalls: Array.from({ length: 9 }, (_, i) => ({ id: `c${i}`, name: 'read_file', argumentsRaw: '{"path":"a"}' })), finishReason: 'tool_calls' });
  const c = classifyResponse(many, ctx);
  assert.equal(c.state, STATES.TOOL_CALLS_INVALID);
  assert.equal(c.invalidCalls[0].code, 'TOO_MANY_TOOL_CALLS');
});

test('content_filter and finish-reason anomalies are classified explicitly', () => {
  assert.equal(classifyResponse(makeResponse({ content: 'x', finishReason: 'content_filter' }), ctx).state, STATES.CONTENT_FILTERED);
  assert.equal(classifyResponse(makeResponse({ content: '', finishReason: 'tool_calls' }), ctx).state, STATES.PROTOCOL_ANOMALY);
  assert.equal(classifyResponse(makeResponse({ content: 'x', finishReason: 'unknown' }), ctx).state, STATES.PROTOCOL_ANOMALY);
});

test('OpenAI-compatible shape: string arguments, reasoning_content, finish reasons', () => {
  const resp = fromOpenAIChat(
    {
      model: 'm',
      choices: [{ finish_reason: 'tool_calls', message: { content: null, reasoning_content: 'think', tool_calls: [{ id: 'x1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.py"}' } }] } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, completion_tokens_details: { reasoning_tokens: 3 } },
    },
    { endpointHost: 'h', httpStatus: 200 },
  );
  assert.equal(resp.reasoning.present, true);
  assert.equal(resp.usage.reasoningTokens, 3);
  assert.equal(classifyResponse(resp, ctx).state, STATES.TOOL_CALLS_READY);
  const truncated = fromOpenAIChat({ choices: [{ finish_reason: 'length', message: { content: '' } }] }, { endpointHost: 'h', httpStatus: 200 });
  assert.equal(classifyResponse(truncated, ctx).state, STATES.INCOMPLETE_TOKEN_EXHAUSTED);
});

test('reasoning text is never serialised with the response', () => {
  const resp = fromOllamaChat({ done_reason: 'stop', message: { content: 'ok', thinking: 'SECRET-CHAIN-OF-THOUGHT' } }, meta);
  assert.ok(!JSON.stringify(resp).includes('SECRET-CHAIN-OF-THOUGHT'));
  assert.equal(/** @type {any} */ (resp).reasoningText, 'SECRET-CHAIN-OF-THOUGHT');
  assert.equal(resp.reasoning.chars, 'SECRET-CHAIN-OF-THOUGHT'.length);
});
