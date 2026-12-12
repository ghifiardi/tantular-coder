// @ts-check
/**
 * Terminal output. Model- and repository-derived text is untrusted: strip terminal control
 * sequences (ANSI/OSC escapes, other C0/C1 controls) before printing to prevent terminal injection.
 */

/**
 * @param {string} text
 */
export function sanitizeForTerminal(text) {
  return String(text)
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, '') // OSC sequences
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '') // CSI sequences
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ''); // remaining C0/C1 controls (keep \t \n)
}

/**
 * @param {NodeJS.WritableStream} stream
 * @param {string} text
 */
export function print(stream, text) {
  stream.write(`${sanitizeForTerminal(text)}\n`);
}

export const EXIT = Object.freeze({
  completed: 0,
  usage: 2,
  consent_required: 3,
  denied: 3,
  policy: 3,
  incomplete: 4,
  rejected: 4,
  failed: 5,
  budget_exhausted: 6,
  timeout: 6,
  cancelled: 7,
});
