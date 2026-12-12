// @ts-check
/**
 * Response validation state machine (discovery report §9).
 *
 * Invariants:
 *  - transport success (HTTP 200, done:true) is NOT task success; FINAL_CANDIDATE still needs the
 *    task-level verifier;
 *  - empty content WITH valid tool calls → TOOL_CALLS_READY (not a failure);
 *  - empty content WITHOUT valid tool calls is never a successful completion;
 *  - any invalid tool call in a response → TOOL_CALLS_INVALID (fail closed: nothing executes).
 */
import { validateToolCalls } from './tool-call-validator.mjs';
import { normalizeContent } from './output-normalizer.mjs';

export const STATES = Object.freeze({
  TOOL_CALLS_READY: 'TOOL_CALLS_READY',
  TOOL_CALLS_INVALID: 'TOOL_CALLS_INVALID',
  FINAL_CANDIDATE: 'FINAL_CANDIDATE',
  TRUNCATED: 'TRUNCATED',
  INCOMPLETE_REASONING_EXHAUSTED: 'INCOMPLETE_REASONING_EXHAUSTED',
  INCOMPLETE_TOKEN_EXHAUSTED: 'INCOMPLETE_TOKEN_EXHAUSTED',
  EMPTY_RESPONSE: 'EMPTY_RESPONSE',
  CONTENT_FILTERED: 'CONTENT_FILTERED',
  PROTOCOL_ANOMALY: 'PROTOCOL_ANOMALY',
});

/**
 * @param {import('../providers/provider.mjs').NormalizedResponse} resp
 * @param {{ registry: { get(name: string): { schema: object } | undefined }, allowedTools: Set<string>, stripFences?: boolean }} ctx
 */
export function classifyResponse(resp, ctx) {
  const { text, transforms } = normalizeContent(resp.content, { stripFences: ctx.stripFences });
  const base = { content: text, transforms, finishReason: resp.finishReason };

  if (resp.toolCalls.length > 0) {
    const results = validateToolCalls(resp.toolCalls, ctx.registry, ctx.allowedTools);
    const valid = /** @type {import('./tool-call-validator.mjs').ValidCall[]} */ (results.filter((r) => r.ok));
    const invalid = /** @type {import('./tool-call-validator.mjs').InvalidCall[]} */ (results.filter((r) => !r.ok));
    if (invalid.length > 0) return { ...base, state: STATES.TOOL_CALLS_INVALID, validCalls: [], invalidCalls: invalid, rejectedValidCalls: valid };
    return { ...base, state: STATES.TOOL_CALLS_READY, validCalls: valid, invalidCalls: [] };
  }

  const none = { validCalls: [], invalidCalls: [] };
  if (resp.finishReason === 'content_filter') return { ...base, ...none, state: STATES.CONTENT_FILTERED };
  if (text.length > 0) {
    if (resp.finishReason === 'stop') return { ...base, ...none, state: STATES.FINAL_CANDIDATE };
    if (resp.finishReason === 'length') return { ...base, ...none, state: STATES.TRUNCATED };
    return { ...base, ...none, state: STATES.PROTOCOL_ANOMALY, anomaly: `content with finish reason ${resp.finishReason}` };
  }
  if (resp.finishReason === 'length') {
    return { ...base, ...none, state: resp.reasoning.present ? STATES.INCOMPLETE_REASONING_EXHAUSTED : STATES.INCOMPLETE_TOKEN_EXHAUSTED };
  }
  if (resp.finishReason === 'stop') return { ...base, ...none, state: STATES.EMPTY_RESPONSE };
  if (resp.finishReason === 'tool_calls') return { ...base, ...none, state: STATES.PROTOCOL_ANOMALY, anomaly: 'finish reason tool_calls without tool calls' };
  return { ...base, ...none, state: STATES.PROTOCOL_ANOMALY, anomaly: `empty response with finish reason ${resp.finishReason}` };
}
