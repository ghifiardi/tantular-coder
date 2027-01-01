// @ts-check
/**
 * The time limit of one run, as an AbortSignal and as a clock. Both are needed: the timer can still be pending when
 * the time is already spent (after host suspension, or a blocked event loop).
 *
 * Time spent waiting for the operator does not count, so that reading a change carefully costs the run nothing. The
 * wait has the same limit as the run: an answer that takes longer ends it, because an approval given to a question
 * from long ago must not start anything.
 */
export class Deadline {
  #controller = new AbortController();
  #started = performance.now();
  #waited = 0;
  /** @type {NodeJS.Timeout|undefined} */
  #timer;

  /** @param {number} ms */
  constructor(ms) {
    this.ms = ms;
    this.#arm(ms);
  }

  /** Aborts with a TimeoutError, like AbortSignal.timeout(). */
  get signal() {
    return this.#controller.signal;
  }

  /** What is left by the clock; zero or less when the time is spent. */
  remainingMs() {
    return this.ms - (performance.now() - this.#started - this.#waited);
  }

  /** @param {number} ms */
  #arm(ms) {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), Math.max(0, Math.ceil(ms)));
    this.#timer.unref();
  }

  /**
   * Ask the operator something. The run's time stands still until the answer, for at most `ms`.
   * @template T @param {() => Promise<T>} ask @returns {Promise<T>}
   */
  async whileWaiting(ask) {
    const left = this.remainingMs();
    if (this.signal.aborted || left <= 0) return ask(); // spent already: nothing to stop
    const from = performance.now();
    this.#arm(this.ms);
    try {
      return await ask();
    } finally {
      const took = performance.now() - from;
      // Too late: the wait counts after all, which is more than the run had left.
      if (took < this.ms) this.#waited += took;
      this.#arm(this.remainingMs());
    }
  }
}
