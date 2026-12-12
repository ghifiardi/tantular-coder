// @ts-check
import { randomUUID } from 'node:crypto';

/**
 * Id generator. Deterministic when a prefix sequence is requested (tests and benchmarks).
 * @param {{ deterministic?: boolean, prefix?: string }} [opts]
 */
export function createIdGenerator(opts = {}) {
  let n = 0;
  const prefix = opts.prefix ?? 'id';
  return {
    /** @returns {string} */
    next() {
      n += 1;
      return opts.deterministic ? `${prefix}-${String(n).padStart(4, '0')}` : `${prefix}-${randomUUID()}`;
    },
  };
}

/** @returns {string} a run identifier safe for use as a directory name */
export function newRunId() {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  return `run-${ts}-${randomUUID().slice(0, 8)}`;
}
