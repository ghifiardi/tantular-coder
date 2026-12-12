// @ts-check
/**
 * Deterministic scripted provider: the mandatory CI baseline.
 *
 * Script items (consumed in order, one per chat() call):
 *   { response: { content?, reasoning?, toolCalls?: [{ id?, name, arguments }], finishReason?, usage?, timings? } }
 *   { error: { code, message?, status? } }      → throws ProviderError
 *   { delayMs: n, ...item }                     → waits (abortable) before producing the item
 *   function (request, index) → item            → dynamic item (tests only)
 */
import { makeResponse } from './provider.mjs';
import { ProviderError } from '../core/errors.mjs';
import { mergeCapabilities } from './capabilities.mjs';

/** @type {Partial<import('./provider.mjs').Capabilities>} */
const MOCK_CAPS = {
  nativeToolCalls: true,
  toolCallArgsFormat: 'object',
  reasoning: { control: 'ollama-think', levels: [false, true], defaultOn: true, historyPolicy: 'strip' },
  maxContextTokens: 32768,
  seed: true,
};

/**
 * @param {AbortSignal} signal
 * @returns {ProviderError}
 */
export function abortError(signal) {
  const reason = /** @type {any} */ (signal.reason);
  return reason && reason.name === 'TimeoutError'
    ? new ProviderError('TIMEOUT', 'request timed out')
    : new ProviderError('CANCELLED', 'request cancelled');
}

/**
 * @param {number} ms
 * @param {AbortSignal} signal
 */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError(signal));
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(undefined);
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class MockProvider {
  /**
   * @param {{ script: any[], model?: string, capabilities?: Partial<import('./provider.mjs').Capabilities> }} opts
   */
  constructor(opts) {
    this.script = Array.isArray(opts.script) ? opts.script : [];
    this.model = opts.model ?? 'mock-model';
    this.caps = mergeCapabilities({ ...MOCK_CAPS, ...(opts.capabilities ?? {}) });
    /** @type {import('./provider.mjs').ChatRequest[]} */
    this.requests = [];
    this.index = 0;
  }

  /** @returns {import('./provider.mjs').ProviderDescriptor} */
  describe() {
    return { kind: 'mock', model: this.model, endpointHost: 'in-process', locality: 'local', localityReason: 'in-process mock provider', profileId: 'mock' };
  }

  async detectCapabilities() {
    return this.caps;
  }

  /**
   * @param {import('./provider.mjs').ChatRequest} req
   * @param {{ signal: AbortSignal }} opts
   */
  async chat(req, opts) {
    this.requests.push(structuredClone(req));
    if (opts.signal.aborted) throw abortError(opts.signal);
    if (this.index >= this.script.length) throw new ProviderError('MOCK_SCRIPT_EXHAUSTED', 'mock script has no more responses');
    let item = this.script[this.index];
    const i = this.index;
    this.index += 1;
    if (typeof item === 'function') item = item(req, i);
    // Mirror the HTTP layer: a per-request timeout combined with the caller's (run) signal.
    const timeoutMs = req?.limits?.timeoutMs;
    const signal = timeoutMs ? AbortSignal.any([opts.signal, AbortSignal.timeout(Math.max(1, Math.floor(timeoutMs)))]) : opts.signal;
    if (item.delayMs) await sleep(item.delayMs, signal);
    if (item.error) throw new ProviderError(item.error.code ?? 'NETWORK', item.error.message ?? 'mock provider error', { status: item.error.status });
    const r = item.response ?? {};
    const toolCalls = (r.toolCalls ?? []).map((/** @type {any} */ tc, /** @type {number} */ j) => ({
      id: tc.id ?? `mock_call_${i}_${j}`,
      name: tc.name,
      argumentsRaw: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments ?? {}),
    }));
    return makeResponse({
      content: r.content ?? '',
      reasoningText: r.reasoning ?? '',
      toolCalls,
      finishReason: r.finishReason ?? (toolCalls.length ? 'tool_calls' : 'stop'),
      rawFinishReason: r.finishReason ?? null,
      usage: r.usage ?? { promptTokens: 0, completionTokens: 0, reasoningTokens: null },
      timings: r.timings ?? { totalMs: 0, loadMs: 0, promptEvalMs: 0, evalMs: 0 },
      model: { id: this.model, endpointHost: 'in-process' },
      transport: { httpStatus: null },
      done: r.done ?? true,
    });
  }
}
