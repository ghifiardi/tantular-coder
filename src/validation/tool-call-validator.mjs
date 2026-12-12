// @ts-check
/**
 * Native tool-call validation: structure, size, registry membership, mode allowlist and schema.
 * Runs BEFORE authorization; a call failing here is never executed.
 * PROTECTED PATH: changes require human review.
 */
import { validate } from './schema-lite.mjs';
import { TOOL_LIMITS } from '../core/budgets.mjs';

export const MAX_TOOL_CALLS_PER_RESPONSE = 8;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * @typedef {{ ok: true, id: string, name: string, arguments: Record<string, unknown> }} ValidCall
 * @typedef {{ ok: false, id: string, name: string, code: 'UNKNOWN_TOOL'|'TOOL_NOT_ALLOWED_IN_MODE'|'MALFORMED_ARGUMENTS'|'SCHEMA_VIOLATION'|'ARGUMENTS_TOO_LARGE'|'INVALID_TOOL_NAME'|'TOO_MANY_TOOL_CALLS', errors: string[] }} InvalidCall
 */

/**
 * @param {unknown} v
 * @returns {boolean}
 */
function hasForbiddenKeys(v) {
  if (Array.isArray(v)) return v.some(hasForbiddenKeys);
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) if (FORBIDDEN_KEYS.has(k) || hasForbiddenKeys(/** @type {any} */ (v)[k])) return true;
  }
  return false;
}

/**
 * @param {{ id: string, name: string, argumentsRaw: string }} call
 * @param {{ get(name: string): { schema: object } | undefined }} registry
 * @param {Set<string>} allowedInMode
 * @returns {ValidCall|InvalidCall}
 */
export function validateToolCall(call, registry, allowedInMode) {
  const id = String(call.id ?? '');
  const name = String(call.name ?? '');
  if (!NAME_RE.test(name)) return { ok: false, id, name, code: 'INVALID_TOOL_NAME', errors: ['tool name is not a valid identifier'] };
  const tool = registry.get(name);
  if (!tool) return { ok: false, id, name, code: 'UNKNOWN_TOOL', errors: [`unknown tool ${name}`] };
  if (!allowedInMode.has(name)) return { ok: false, id, name, code: 'TOOL_NOT_ALLOWED_IN_MODE', errors: [`tool ${name} is not allowed in this mode`] };
  const raw = typeof call.argumentsRaw === 'string' ? call.argumentsRaw : '';
  if (Buffer.byteLength(raw, 'utf8') > TOOL_LIMITS.argBytes) {
    return { ok: false, id, name, code: 'ARGUMENTS_TOO_LARGE', errors: [`arguments exceed ${TOOL_LIMITS.argBytes} bytes`] };
  }
  let args;
  try {
    args = raw.trim() === '' ? {} : JSON.parse(raw);
  } catch {
    return { ok: false, id, name, code: 'MALFORMED_ARGUMENTS', errors: ['arguments are not valid JSON'] };
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { ok: false, id, name, code: 'MALFORMED_ARGUMENTS', errors: ['arguments must be a JSON object'] };
  }
  if (hasForbiddenKeys(args)) return { ok: false, id, name, code: 'MALFORMED_ARGUMENTS', errors: ['arguments contain forbidden keys'] };
  const errors = validate(tool.schema, args);
  if (errors.length) return { ok: false, id, name, code: 'SCHEMA_VIOLATION', errors };
  return { ok: true, id, name, arguments: args };
}

/**
 * Validate every call in a response. Calls beyond MAX_TOOL_CALLS_PER_RESPONSE are rejected.
 * @param {{ id: string, name: string, argumentsRaw: string }[]} calls
 * @param {{ get(name: string): { schema: object } | undefined }} registry
 * @param {Set<string>} allowedInMode
 */
export function validateToolCalls(calls, registry, allowedInMode) {
  return calls.map((c, i) =>
    i >= MAX_TOOL_CALLS_PER_RESPONSE
      ? /** @type {InvalidCall} */ ({ ok: false, id: String(c.id ?? ''), name: String(c.name ?? ''), code: 'TOO_MANY_TOOL_CALLS', errors: [`more than ${MAX_TOOL_CALLS_PER_RESPONSE} tool calls in one response`] })
      : validateToolCall(c, registry, allowedInMode),
  );
}
