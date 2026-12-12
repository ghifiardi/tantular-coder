// @ts-check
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
    this.timeoutSignal = AbortSignal.timeout(budgets.timeout_seconds * 1000);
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
