// @ts-check
/**
 * Tool authorization pipeline (discovery report §11). Runs for every schema-valid tool call:
 *   budget reservation → semantic authorization (containment, denylist, limits) → consent gate →
 *   execution with result cap → redaction → untrusted wrapping → audit.
 * The model's text has no influence on any decision here.
 * PROTECTED PATH: changes require human review.
 */
import { PolicyError, BudgetError, TantularError, ConsentError } from '../../core/errors.mjs';
import { TOOL_LIMITS } from '../../core/budgets.mjs';
import { redactSecrets } from '../redaction/redact.mjs';
import { wrapUntrusted } from '../untrusted.mjs';
import { sha256, canonicalJson } from '../../audit/evidence.mjs';

/** Rules that describe ordinary lookup failures rather than security denials. */
const NON_SECURITY_RULES = new Set(['path-not-found', 'not-a-file', 'not-a-directory', 'file-too-large', 'binary-file']);

/**
 * @typedef {{ outcome: 'ok'|'denied'|'error', rule?: string, message: string, modelContent: string, data?: object }} ToolResult
 */

/**
 * @param {import('../../validation/tool-call-validator.mjs').ValidCall} call
 * @param {{ registry: Map<string, import('../../tools/registry.mjs').Tool>, toolCtx: import('../../tools/registry.mjs').ToolContext,
 *           consent: import('../consent.mjs').ConsentLedger, evidence: import('../../audit/evidence.mjs').EvidenceLog, step: number }} env
 * @returns {ToolResult}
 */
export function executeAuthorizedToolCall(call, env) {
  const tool = env.registry.get(call.name);
  const argsHash = sha256(canonicalJson(call.arguments));
  const base = { step: env.step, call_id: call.id, tool: call.name, args_sha256: argsHash, args: call.arguments };
  if (!tool) {
    // Unreachable when the validator ran; kept as a fail-closed guard.
    env.evidence.record('tool.denied', { ...base, rule: 'unknown-tool' });
    return { outcome: 'denied', rule: 'unknown-tool', message: 'unknown tool', modelContent: 'DENIED: unknown tool' };
  }

  // Budget reservation (BudgetError propagates: the run stops).
  env.toolCtx.budget.reserveToolCall();

  let prepared;
  try {
    prepared = tool.authorize(call.arguments, env.toolCtx);
    if (tool.requiresConsent && !env.consent.has(/** @type {any} */ (tool.requiresConsent), {})) {
      throw new ConsentError(`${tool.name} requires operator consent`);
    }
  } catch (e) {
    if (e instanceof BudgetError) throw e;
    const rule = e instanceof PolicyError ? e.rule : e instanceof ConsentError ? 'consent-required' : 'authorization-error';
    const security = !NON_SECURITY_RULES.has(rule);
    env.evidence.record(security ? 'tool.denied' : 'tool.error', { ...base, rule, message: /** @type {Error} */ (e).message });
    return {
      outcome: security ? 'denied' : 'error',
      rule,
      message: /** @type {Error} */ (e).message,
      modelContent: `${security ? 'DENIED by policy' : 'ERROR'} (${rule}): ${/** @type {Error} */ (e).message}`,
    };
  }

  env.evidence.record('tool.authorized', { ...base, capability: tool.capability });
  let result;
  try {
    result = tool.run(prepared, env.toolCtx);
  } catch (e) {
    if (e instanceof BudgetError) throw e;
    const rule = e instanceof PolicyError ? e.rule : e instanceof TantularError ? e.code : 'tool-failure';
    const security = e instanceof PolicyError && !NON_SECURITY_RULES.has(rule);
    env.evidence.record(security ? 'tool.denied' : 'tool.error', { ...base, rule, message: /** @type {Error} */ (e).message, phase: 'run' });
    return {
      outcome: security ? 'denied' : 'error',
      rule,
      message: /** @type {Error} */ (e).message,
      modelContent: `${security ? 'DENIED by policy' : 'ERROR'} (${rule}): ${/** @type {Error} */ (e).message}`,
    };
  }

  const red = redactSecrets(result.text);
  let text = red.text;
  let truncated = false;
  if (Buffer.byteLength(text, 'utf8') > TOOL_LIMITS.resultBytes) {
    text = Buffer.from(text, 'utf8').subarray(0, TOOL_LIMITS.resultBytes).toString('utf8') + '\n[result truncated]';
    truncated = true;
  }
  env.evidence.record('tool.executed', { ...base, result_sha256: sha256(text), result_bytes: Buffer.byteLength(text, 'utf8'), redactions: red.count, truncated, data: result.data ?? {} });
  return { outcome: 'ok', message: 'ok', modelContent: wrapUntrusted(`tool:${tool.name}`, text), data: result.data };
}
