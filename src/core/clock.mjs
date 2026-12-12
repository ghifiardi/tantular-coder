// @ts-check
/**
 * Clock abstraction so evidence and benchmarks can be made deterministic.
 * @param {{ fixedIso?: string }} [opts]
 */
export function createClock(opts = {}) {
  if (opts.fixedIso) {
    const fixed = Date.parse(opts.fixedIso);
    let tick = 0;
    return {
      /** @returns {string} */
      nowIso: () => new Date(fixed).toISOString(),
      /** Monotonic fake milliseconds (advances 0 ms: durations become 0 in deterministic mode). */
      nowMs: () => tick,
      deterministic: true,
    };
  }
  return {
    nowIso: () => new Date().toISOString(),
    nowMs: () => performance.now(),
    deterministic: false,
  };
}
