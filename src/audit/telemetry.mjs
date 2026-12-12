// @ts-check
/**
 * Structured inference telemetry aggregated over a run.
 */
export class Telemetry {
  constructor() {
    /** @type {object[]} */
    this.calls = [];
  }

  /**
   * @param {{ step: number, attempt: number, classification: string, response?: import('../providers/provider.mjs').NormalizedResponse, error?: { code: string }, wallMs: number }} entry
   */
  recordCall(entry) {
    const r = entry.response;
    this.calls.push({
      step: entry.step,
      attempt: entry.attempt,
      classification: entry.classification,
      error: entry.error?.code ?? null,
      wall_ms: round(entry.wallMs),
      finish_reason: r?.finishReason ?? null,
      prompt_tokens: r?.usage.promptTokens ?? null,
      completion_tokens: r?.usage.completionTokens ?? null,
      total_ms: r ? round(r.timings.totalMs) : null,
      load_ms: r ? round(r.timings.loadMs) : null,
      prompt_eval_ms: r ? round(r.timings.promptEvalMs) : null,
      eval_ms: r ? round(r.timings.evalMs) : null,
      tokens_per_second:
        r && r.usage.completionTokens && r.timings.evalMs ? round((r.usage.completionTokens / r.timings.evalMs) * 1000) : null,
      reasoning_present: r?.reasoning.present ?? false,
      tool_calls: r?.toolCalls.length ?? 0,
    });
  }

  summary() {
    const sum = (/** @type {string} */ k) => this.calls.reduce((a, c) => a + (Number(/** @type {any} */ (c)[k]) || 0), 0);
    return {
      model_calls: this.calls.length,
      prompt_tokens: sum('prompt_tokens'),
      completion_tokens: sum('completion_tokens'),
      wall_ms: round(sum('wall_ms')),
      load_ms: round(sum('load_ms')),
      eval_ms: round(sum('eval_ms')),
      calls: this.calls,
    };
  }
}

/** @param {number|null|undefined} v */
function round(v) {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null;
}
