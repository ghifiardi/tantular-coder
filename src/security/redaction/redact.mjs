// @ts-check
import { SECRET_PATTERNS, ENCODED_PATTERNS, ENTROPY_ASSIGNMENT } from './patterns.mjs';

/** Non-global copies of the known-format rules, for testing decoded text. */
const DECODED_TESTS = SECRET_PATTERNS.map((p) => ({ id: p.id, re: new RegExp(p.re.source, p.re.flags.replace('g', '')) }));

/** Decoded text shorter than this cannot hold a known format; less printable text is skipped. */
const MIN_DECODED = 16;
const MIN_PRINTABLE = 0.85;

/**
 * The known-format rule found in a decoded base64 or hex run, or null.
 * @param {string} run
 * @param {'base64'|'hex'} encoding
 */
function decodedSecretRule(run, encoding) {
  const bytes = Buffer.from(run, encoding);
  if (bytes.length < MIN_DECODED) return null;
  let printable = 0;
  for (const b of bytes) if ((b >= 0x20 && b < 0x7f) || b === 0x0a || b === 0x0d || b === 0x09) printable += 1;
  if (printable / bytes.length < MIN_PRINTABLE) return null;
  const text = bytes.toString('latin1');
  for (const t of DECODED_TESTS) if (t.re.test(text)) return t.id;
  return null;
}

/**
 * Shannon entropy of a string, in bits per character.
 * @param {string} s
 */
export function shannonEntropy(s) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * Whether an assignment value is high-entropy enough to redact (opt-in rule).
 * @param {string} value
 */
export function highEntropyValue(value) {
  const t = ENTROPY_ASSIGNMENT.thresholds;
  if (/^[0-9a-fA-F]+$/.test(value)) return value.length >= t.hex.minLength && /[a-fA-F]/.test(value) && /\d/.test(value) && shannonEntropy(value) >= t.hex.bits;
  // structured identifiers (model names, versions, paths) are several short segments joined by
  // separators; random secrets have long separator-free runs
  const segments = value.split(/[-./_:~]+/);
  if (segments.length >= 3 && Math.max(...segments.map((s) => s.length)) < 16) return false;
  // a mixed value must contain letters and digits (identifiers and words rarely do both densely)
  return value.length >= t.mixed.minLength && /[A-Za-z]/.test(value) && /\d/.test(value) && shannonEntropy(value) >= t.mixed.bits;
}

/**
 * Redact secret-looking substrings.
 * @param {string} text
 * @param {{ entropy?: boolean }} [opts] entropy: also redact high-entropy assignment values (opt-in)
 * @returns {{ text: string, count: number, rules: string[] }}
 */
export function redactSecrets(text, opts = {}) {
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
  // Encoded copies of known formats: the whole encoded run is replaced.
  for (const p of ENCODED_PATTERNS) {
    p.re.lastIndex = 0;
    out = out.replace(p.re, (run) => {
      if (!decodedSecretRule(run, p.encoding)) return run;
      count += 1;
      rules.add(p.id);
      return `[REDACTED:${p.id}]`;
    });
  }
  if (opts.entropy) {
    const e = ENTROPY_ASSIGNMENT;
    e.re.lastIndex = 0;
    out = out.replace(e.re, (whole, key, value) => {
      const keyName = key.replace(/["'\s:=]+$/, '');
      if (e.benignKey.test(keyName) || e.benignValue.test(value) || !highEntropyValue(value)) return whole;
      count += 1;
      rules.add(e.id);
      return `${key}[REDACTED:${e.id}]`;
    });
  }
  return { text: out, count, rules: [...rules].sort() };
}

/**
 * Deep-redact every string inside a JSON-compatible value (used for evidence and logs).
 * @template T
 * @param {T} value
 * @param {{ entropy?: boolean }} [opts]
 * @returns {T}
 */
export function redactDeep(value, opts = {}) {
  if (typeof value === 'string') return /** @type {T} */ (/** @type {unknown} */ (redactSecrets(value, opts).text));
  if (Array.isArray(value)) return /** @type {T} */ (/** @type {unknown} */ (value.map((v) => redactDeep(v, opts))));
  if (value && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      // Never persist credential-bearing fields, whatever their content.
      if (/^(authorization|api[_-]?key|apikey|password|secret|token)$/i.test(k)) {
        out[k] = '[REDACTED:field]';
      } else {
        out[k] = redactDeep(v, opts);
      }
    }
    return /** @type {T} */ (out);
  }
  return value;
}
