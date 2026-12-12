// @ts-check
/**
 * Map provider-raw responses into NormalizedResponse.
 */
import { makeResponse } from './provider.mjs';

/** @param {unknown} ns */
const nsToMs = (ns) => (typeof ns === 'number' && Number.isFinite(ns) ? ns / 1e6 : null);
/** @param {unknown} n */
const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null);

/**
 * @param {unknown} args
 * @returns {string}
 */
function argsToRaw(args) {
  if (typeof args === 'string') return args;
  if (args === undefined) return '';
  try {
    return JSON.stringify(args);
  } catch {
    return '';
  }
}

/**
 * Ollama /api/chat (stream:false).
 * done_reason: "stop" | "length" | other; tool calls arrive as objects in message.tool_calls.
 * @param {any} json
 * @param {{ endpointHost: string, httpStatus: number|null }} meta
 */
export function fromOllamaChat(json, meta) {
  const msg = json && typeof json.message === 'object' && json.message ? json.message : {};
  const toolCalls = (Array.isArray(msg.tool_calls) ? msg.tool_calls : []).map((/** @type {any} */ tc, /** @type {number} */ i) => ({
    id: typeof tc?.id === 'string' && tc.id ? tc.id : `call_${i}`,
    name: typeof tc?.function?.name === 'string' ? tc.function.name : '',
    argumentsRaw: argsToRaw(tc?.function?.arguments),
  }));
  const raw = typeof json?.done_reason === 'string' ? json.done_reason : null;
  /** @type {import('./provider.mjs').NormalizedResponse['finishReason']} */
  let finish = 'unknown';
  if (raw === 'stop') finish = toolCalls.length ? 'tool_calls' : 'stop';
  else if (raw === 'length') finish = 'length';
  else if (raw === null && json?.done === true) finish = toolCalls.length ? 'tool_calls' : 'unknown';
  return makeResponse({
    content: typeof msg.content === 'string' ? msg.content : '',
    reasoningText: typeof msg.thinking === 'string' ? msg.thinking : '',
    toolCalls,
    finishReason: finish,
    rawFinishReason: raw,
    usage: { promptTokens: num(json?.prompt_eval_count), completionTokens: num(json?.eval_count), reasoningTokens: null },
    timings: {
      totalMs: nsToMs(json?.total_duration),
      loadMs: nsToMs(json?.load_duration),
      promptEvalMs: nsToMs(json?.prompt_eval_duration),
      evalMs: nsToMs(json?.eval_duration),
    },
    model: { id: typeof json?.model === 'string' ? json.model : 'unknown', endpointHost: meta.endpointHost },
    transport: { httpStatus: meta.httpStatus },
    done: typeof json?.done === 'boolean' ? json.done : null,
  });
}

/**
 * OpenAI-compatible /chat/completions (non-streaming).
 * Tool-call arguments arrive as JSON strings; reasoning may be in reasoning_content or reasoning.
 * @param {any} json
 * @param {{ endpointHost: string, httpStatus: number|null, wallMs?: number|null }} meta
 */
export function fromOpenAIChat(json, meta) {
  const choice = Array.isArray(json?.choices) ? json.choices[0] : undefined;
  const msg = choice && typeof choice.message === 'object' && choice.message ? choice.message : {};
  const toolCalls = (Array.isArray(msg.tool_calls) ? msg.tool_calls : []).map((/** @type {any} */ tc, /** @type {number} */ i) => ({
    id: typeof tc?.id === 'string' && tc.id ? tc.id : `call_${i}`,
    name: typeof tc?.function?.name === 'string' ? tc.function.name : '',
    argumentsRaw: argsToRaw(tc?.function?.arguments),
  }));
  const raw = typeof choice?.finish_reason === 'string' ? choice.finish_reason : null;
  /** @type {Record<string, import('./provider.mjs').NormalizedResponse['finishReason']>} */
  const map = { stop: 'stop', length: 'length', tool_calls: 'tool_calls', function_call: 'tool_calls', content_filter: 'content_filter' };
  let finish = raw && map[raw] ? map[raw] : 'unknown';
  if (finish === 'stop' && toolCalls.length) finish = 'tool_calls';
  const reasoning = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : typeof msg.reasoning === 'string' ? msg.reasoning : '';
  return makeResponse({
    content: typeof msg.content === 'string' ? msg.content : '',
    reasoningText: reasoning,
    toolCalls,
    finishReason: finish,
    rawFinishReason: raw,
    usage: {
      promptTokens: num(json?.usage?.prompt_tokens),
      completionTokens: num(json?.usage?.completion_tokens),
      reasoningTokens: num(json?.usage?.completion_tokens_details?.reasoning_tokens),
    },
    timings: { totalMs: meta.wallMs ?? null, loadMs: null, promptEvalMs: null, evalMs: null },
    model: { id: typeof json?.model === 'string' ? json.model : 'unknown', endpointHost: meta.endpointHost },
    transport: { httpStatus: meta.httpStatus },
    done: null,
  });
}
