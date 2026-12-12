// @ts-check
/**
 * Policy loading. The default policy is authoritative; a local override may only TIGHTEN it
 * (remove tools, lower limits). Any loosening attempt is refused.
 * PROTECTED PATH: changes require human review.
 */
import { readFileSync } from 'node:fs';
import { PolicyError } from '../../core/errors.mjs';
import { canonicalJson, sha256 } from '../../audit/evidence.mjs';

const DEFAULT_URL = new URL('./default-policy.json', import.meta.url);

/** @returns {any} */
export function loadDefaultPolicy() {
  return JSON.parse(readFileSync(DEFAULT_URL, 'utf8'));
}

/**
 * @param {any} base
 * @param {any} override
 * @param {string} at
 * @returns {any}
 */
function tighten(base, override, at) {
  if (override === undefined) return base;
  if (at === 'policy.version' || at === 'policy.description') {
    if (override !== base) throw new PolicyError('policy-invalid', `${at} cannot be changed`);
    return base;
  }
  if (Array.isArray(base)) {
    if (!Array.isArray(override)) throw new PolicyError('policy-invalid', `${at} must be a list`);
    const extra = override.filter((x) => !base.includes(x));
    if (extra.length) throw new PolicyError('policy-loosening', `${at} cannot add ${extra.join(', ')}`);
    return base.filter((x) => override.includes(x));
  }
  if (typeof base === 'number') {
    if (typeof override !== 'number' || !Number.isFinite(override) || override < 0) throw new PolicyError('policy-invalid', `${at} must be a non-negative number`);
    if (override > base) throw new PolicyError('policy-loosening', `${at} cannot be raised above ${base}`);
    return override;
  }
  if (typeof base === 'boolean') {
    if (typeof override !== 'boolean') throw new PolicyError('policy-invalid', `${at} must be a boolean`);
    // Security booleans: the restrictive value is the one in the default policy for "deny"/"require"
    // style flags (true) and "follow"/"allow"/"retain" style flags (false).
    const restrictiveIsTrue = /^(exclude|deny|require)/i.test(at.split('.').pop() ?? '');
    const restrictive = restrictiveIsTrue ? true : false;
    if (base === restrictive && override !== restrictive) throw new PolicyError('policy-loosening', `${at} cannot be relaxed`);
    return override;
  }
  if (base && typeof base === 'object') {
    if (!override || typeof override !== 'object' || Array.isArray(override)) throw new PolicyError('policy-invalid', `${at} must be an object`);
    for (const k of Object.keys(override)) if (!(k in base)) throw new PolicyError('policy-invalid', `${at}.${k} is not a policy key`);
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const k of Object.keys(base)) out[k] = tighten(base[k], override[k], `${at}.${k}`);
    return out;
  }
  if (override !== base) throw new PolicyError('policy-invalid', `${at} cannot be changed`);
  return base;
}

/**
 * @param {{ override?: any }} [opts]
 * @returns {{ policy: any, hash: string }}
 */
export function loadPolicy(opts = {}) {
  const base = loadDefaultPolicy();
  const policy = opts.override ? tighten(base, opts.override, 'policy') : base;
  return { policy: Object.freeze(policy), hash: sha256(canonicalJson(policy)) };
}

/**
 * @param {any} policy
 * @param {string} mode
 * @returns {Set<string>}
 */
export function toolsForMode(policy, mode) {
  const list = policy.modes?.[mode];
  if (!Array.isArray(list)) throw new PolicyError('mode-unknown', `unknown mode ${mode}`);
  return new Set(list);
}
