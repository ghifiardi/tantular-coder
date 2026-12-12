// @ts-check
/**
 * Adaptive reasoning budgets (discovery report §8).
 *
 * Phase 0A evidence (n=1 smoke tests): thinking-on-by-default exhausted a 512-token budget with no
 * answer (A1), while think=false produced a correct answer (A2) and a valid native tool call (B).
 * Default ('auto') is therefore reasoning OFF, with explicit budgets whenever reasoning is ON, and
 * bounded escalation when a response is classified as exhausted or truncated.
 */
import { STATES } from '../validation/response-classifier.mjs';

export const REASONING_BUDGET_TOKENS = 1024;
export const MAX_OUTPUT_TOKENS_CAP = 4096;

/**
 * @param {{ requested: 'auto'|'on'|'off', capabilities: import('../providers/provider.mjs').Capabilities,
 *           baseMaxOutputTokens: number, lastState?: string|null, attempt: number }} p
 * @returns {{ mode: 'on'|'off', maxOutputTokens: number, rationale: string }}
 */
export function decideReasoning(p) {
  const base = Math.min(p.baseMaxOutputTokens, MAX_OUTPUT_TOKENS_CAP);
  if (p.capabilities.reasoning.control === 'none') {
    return { mode: 'off', maxOutputTokens: escalate(base, p), rationale: 'provider exposes no reasoning control' };
  }
  let mode = p.requested === 'on' ? 'on' : 'off';
  let rationale = p.requested === 'auto' ? 'auto: reasoning off by default (Phase 0A evidence)' : `operator requested reasoning ${p.requested}`;
  if (p.lastState === STATES.INCOMPLETE_REASONING_EXHAUSTED && mode === 'on') {
    mode = 'off';
    rationale = 'retry after reasoning exhaustion: reasoning disabled';
  }
  const budget = mode === 'on' ? Math.min(base + REASONING_BUDGET_TOKENS, MAX_OUTPUT_TOKENS_CAP) : base;
  return { mode: /** @type {'on'|'off'} */ (mode), maxOutputTokens: escalate(budget, p), rationale };
}

/**
 * @param {number} budget
 * @param {{ lastState?: string|null }} p
 */
function escalate(budget, p) {
  if (p.lastState === STATES.INCOMPLETE_TOKEN_EXHAUSTED || p.lastState === STATES.TRUNCATED) return Math.min(budget * 2, MAX_OUTPUT_TOKENS_CAP);
  return budget;
}
