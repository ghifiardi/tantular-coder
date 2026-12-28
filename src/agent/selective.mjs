// @ts-check
/** One ordinary retry, then two different repair strategies within the same task budget.
 * @param {number} attempts number of completed candidates
 * @param {boolean} passed whether any candidate passed the approved tests
 * @param {'base'|'plain'|'selective'|'full'} mode
 */
export function nextRepair(attempts, passed, mode) {
  if (!Number.isInteger(attempts) || attempts < 1) throw new RangeError('Invalid attempt count');
  if (attempts >= 4 || (mode === 'base' && attempts >= 2)) return null;
  if (passed && (mode === 'selective' || mode === 'base')) return null;
  if (attempts === 1 || mode === 'plain') return 'Try another repair using the test results. Keep the public API and tests intact.';
  if (attempts === 2) return 'Trace a failing input across module boundaries. Identify the first broken contract and try a different repair. Preserve working behavior and tests.';
  return 'Check a minimal boundary case, including empty inputs, duplicates and ordering. Reconsider the previous approach and correct the implementation without weakening tests.';
}
