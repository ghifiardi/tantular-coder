// @ts-check
/**
 * Typed errors. `code` values are stable identifiers used in audit evidence and tests.
 */
export class TantularError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'TantularError';
    this.code = code;
    this.details = details;
  }
}

/** Errors raised while talking to a model provider (transport level, never task level). */
export class ProviderError extends TantularError {
  /**
   * @param {'TIMEOUT'|'CANCELLED'|'HTTP_ERROR'|'NETWORK'|'BODY_TOO_LARGE'|'INVALID_JSON'|'EGRESS_DENIED'|'REDIRECT_REFUSED'|'PROTOCOL'|'MOCK_SCRIPT_EXHAUSTED'|'AUTH_REJECTED'|'CREDENTIALS_MISSING'|'CREDENTIALS_INVALID'} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(code, message, details);
    this.name = 'ProviderError';
  }

  /** Whether a bounded retry is reasonable for this failure. */
  get retryable() {
    if (this.code === 'NETWORK') return true;
    if (this.code === 'HTTP_ERROR') {
      const status = Number(this.details.status);
      return status === 429 || status >= 500;
    }
    return false;
  }
}

export class PolicyError extends TantularError {
  /**
   * @param {string} rule stable policy rule identifier
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(rule, message, details = {}) {
    super('POLICY_DENIED', message, { rule, ...details });
    this.name = 'PolicyError';
    this.rule = rule;
  }
}

export class BudgetError extends TantularError {
  /**
   * @param {'STEP_BUDGET_EXHAUSTED'|'TOOL_BUDGET_EXHAUSTED'|'READ_BUDGET_EXHAUSTED'|'BUDGET_ABOVE_CAP'|'BUDGET_INVALID'} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(code, message, details);
    this.name = 'BudgetError';
  }
}

export class ConsentError extends TantularError {
  /**
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(message, details = {}) {
    super('CONSENT_REQUIRED', message, details);
    this.name = 'ConsentError';
  }
}
