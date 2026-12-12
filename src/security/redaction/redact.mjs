// @ts-check
import { SECRET_PATTERNS } from './patterns.mjs';

/**
 * Redact secret-looking substrings.
 * @param {string} text
 * @returns {{ text: string, count: number, rules: string[] }}
 */
export function redactSecrets(text) {
  if (typeof text !== 'string' || text.length === 0) return { text: typeof text === 'string' ? text : '', count: 0, rules: [] };
  let out = text;
  let count = 0;
  /** @type {Set<string>} */
  const rules = new Set();
  for (const p of SECRET_PATTERNS) {
    p.re.lastIndex = 0;
    out = out.replace(p.re, (...m) => {
      count += 1;
      rules.add(p.id);
      const kept = p.keepGroup ? String(m[p.keepGroup] ?? '') : '';
      return `${kept}[REDACTED:${p.id}]`;
    });
  }
  return { text: out, count, rules: [...rules].sort() };
}

/**
 * Deep-redact every string inside a JSON-compatible value (used for evidence and logs).
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function redactDeep(value) {
  if (typeof value === 'string') return /** @type {T} */ (/** @type {unknown} */ (redactSecrets(value).text));
  if (Array.isArray(value)) return /** @type {T} */ (/** @type {unknown} */ (value.map((v) => redactDeep(v))));
  if (value && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      // Never persist credential-bearing fields, whatever their content.
      if (/^(authorization|api[_-]?key|apikey|password|secret|token)$/i.test(k)) {
        out[k] = '[REDACTED:field]';
      } else {
        out[k] = redactDeep(v);
      }
    }
    return /** @type {T} */ (out);
  }
  return value;
}
