// @ts-check
import { Deadline } from './deadline.mjs';
import { BudgetError } from './errors.mjs';

/**
 * Hard caps (cannot be raised by configuration or CLI) and defaults.
 * Aligned with the existing Tantular agent-service conventions (discovery report §7).
 */
export const CAPS = Object.freeze({
  max_steps: 10,
  max_tool_calls: 20,
  timeout_seconds: 300,
  max_bytes_read: 8 * 1024 * 1024,
  max_retries_per_step: 2,
  max_policy_denials: 10,
});

export const DEFAULTS = Object.freeze({
  max_steps: 8,
  max_tool_calls: 16,
  timeout_seconds: 120,
  max_bytes_read: 2 * 1024 * 1024,
  max_retries_per_step: 1,
  max_policy_denials: 5,
});

/** Per-call limits (not configurable upward). */
export const TOOL_LIMITS = Object.freeze({
  argBytes: 20_000,
  resultBytes: 20_000,
});

/**
 * Resolve requested budgets: missing values take defaults; values above the hard cap are REFUSED
 * (not silently clamped) so a misconfiguration is visible.
 * @param {Partial<Record<keyof typeof DEFAULTS, number>>} [requested]
 * @returns {Record<keyof typeof DEFAULTS, number>}
 */
export function resolveBudgets(requested = {}) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const key of /** @type {(keyof typeof DEFAULTS)[]} */ (Object.keys(DEFAULTS))) {
    const v = requested[key];
    if (v === undefined || v === null) {
      out[key] = DEFAULTS[key];
      continue;
    }
    const min = key === 'max_retries_per_step' ? 0 : 1;
    if (!Number.isInteger(v) || v < min) {
      throw new BudgetError('BUDGET_INVALID', `${key} must be an integer >= ${min}`, { key, value: v });
    }
    if (v > CAPS[key]) {
      throw new BudgetError('BUDGET_ABOVE_CAP', `${key}=${v} exceeds hard cap ${CAPS[key]}`, { key, value: v, cap: CAPS[key] });
    }
    out[key] = v;
  }
  for (const key of Object.keys(requested)) {
    if (!(key in DEFAULTS)) throw new BudgetError('BUDGET_INVALID', `unknown budget ${key}`, { key });
  }
  return /** @type {Record<keyof typeof DEFAULTS, number>} */ (out);
}

/**
 * Mutable tracker for one run. Also owns the run deadline (AbortSignal).
 */
export class BudgetTracker {
  /**
   * @param {Record<keyof typeof DEFAULTS, number>} budgets
   * @param {{ signal?: AbortSignal }} [opts]
   */
  constructor(budgets, opts = {}) {
    this.budgets = budgets;
    this.steps = 0;
    this.toolCalls = 0;
    this.bytesRead = 0;
    this.policyDenials = 0;
    this.deadline = new Deadline(budgets.timeout_seconds * 1000);
    this.timeoutSignal = this.deadline.signal;
    this.signal = opts.signal ? AbortSignal.any([opts.signal, this.timeoutSignal]) : this.timeoutSignal;
  }

  get timedOut() {
    return this.timeoutSignal.aborted;
  }

  beginStep() {
    if (this.steps >= this.budgets.max_steps) {
      throw new BudgetError('STEP_BUDGET_EXHAUSTED', `step budget (${this.budgets.max_steps}) exhausted`);
    }
    this.steps += 1;
  }

  /** Reserve one tool call; throws when the budget is spent. */
  reserveToolCall() {
    if (this.toolCalls >= this.budgets.max_tool_calls) {
      throw new BudgetError('TOOL_BUDGET_EXHAUSTED', `tool-call budget (${this.budgets.max_tool_calls}) exhausted`);
    }
    this.toolCalls += 1;
  }

  /** Remaining read allowance in bytes. */
  get readRemaining() {
    return Math.max(0, this.budgets.max_bytes_read - this.bytesRead);
  }

  /** @param {number} n */
  addBytesRead(n) {
    if (this.bytesRead + n > this.budgets.max_bytes_read) {
      throw new BudgetError('READ_BUDGET_EXHAUSTED', `read budget (${this.budgets.max_bytes_read} bytes) exhausted`);
    }
    this.bytesRead += n;
  }

  recordDenial() {
    this.policyDenials += 1;
    return this.policyDenials >= this.budgets.max_policy_denials;
  }

  snapshot() {
    return { steps: this.steps, tool_calls: this.toolCalls, bytes_read: this.bytesRead, policy_denials: this.policyDenials };
  }
}

/**
 * Data minimization (Phase 1B H05).
 *
 * Chat request-body budget. A per-run limit on the bytes of the chat request bodies the engine hands
 * to the provider, checked BEFORE each request is sent; a request that would exceed it is not sent and the
 * run ends with `budget_exhausted` (PROVIDER_BYTE_BUDGET_EXHAUSTED). What is counted (one charge per
 * chat request, including every retry and every later step, so repeated conversation context and
 * tool results sent back to the model are counted each time they are sent):
 *   - 'provider-json-body': for providers that expose `buildBody(req)` (Ollama, OpenAI-compatible),
 *     the UTF-8 length of `JSON.stringify(provider.buildBody(req))`, the same serialization that
 *     `src/providers/http.mjs` sends as the request body;
 *   - 'engine-request-json': for other providers (the mock), the UTF-8 length of the canonical JSON
 *     of the engine request: system prompt, messages, tool specs, reasoning, sampling, output and
 *     context token limits and residency (not the per-request timeout, which varies with run time).
 * NOT counted: HTTP headers (including credentials), TLS and HTTP framing, and the provider's own
 * capability-detection requests, which the engine does not build.
 */
export const PROVIDER_BYTES = Object.freeze({ default: 4 * 1024 * 1024, cap: 16 * 1024 * 1024 });

/** Initial repository context: named entries (top-level names and manifest paths) sent at most. */
export const CONTEXT_ENTRIES = Object.freeze({ default: 50, cap: 500 });

/**
 * Resolve a requested limit: undefined takes the default; non-integers, values below 1 and values above
 * the hard cap are REFUSED, as for the other budgets.
 * @param {number|undefined|null} requested @param {{ default: number, cap: number }} spec @param {string} key
 */
export function resolveLimit(requested, spec, key) {
  if (requested === undefined || requested === null) return spec.default;
  if (!Number.isInteger(requested) || requested < 1) throw new BudgetError('BUDGET_INVALID', `${key} must be an integer >= 1`, { key, value: requested });
  if (requested > spec.cap) throw new BudgetError('BUDGET_ABOVE_CAP', `${key}=${requested} exceeds hard cap ${spec.cap}`, { key, value: requested, cap: spec.cap });
  return requested;
}

/** Per-run provider-bound byte accounting. */
export class ProviderByteBudget {
  /** @param {number} limit */
  constructor(limit) {
    this.limit = limit;
    this.sent = 0;
    this.requests = 0;
    this.refused = 0;
  }

  /**
   * Charge one request before it is sent. Throws (and charges nothing) when it would exceed the limit.
   * @param {number} bytes
   */
  charge(bytes) {
    if (this.sent + bytes > this.limit) {
      this.refused += 1;
      throw new BudgetError(/** @type {any} */ ('PROVIDER_BYTE_BUDGET_EXHAUSTED'), `provider byte budget (${this.limit} bytes) exhausted: ${this.sent} sent, next request ${bytes}`, { limit: this.limit, sent: this.sent, request: bytes });
    }
    this.sent += bytes;
    this.requests += 1;
  }

  snapshot() {
    return { limit: this.limit, sent: this.sent, requests: this.requests, refused: this.refused };
  }
}
