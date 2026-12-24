/**
 * Runs jobs, at most `concurrency` at the same time.
 *
 * - add(job, { priority }) returns a promise for the result of the job. A job is a function that returns a value or a
 *   promise, or throws. Higher priorities start first (default 0); equal ones in the order in which they were added.
 * - A job that fails is tried again, up to `retries` more times. Before its retry number n (1, 2, ...) it waits delay(n)
 *   milliseconds, without taking one of the places. Then it joins the line again: before lower priorities, behind the jobs
 *   with the same priority that already wait. When the last try fails, the promise is rejected with that last error.
 * - After pause() no job starts, not even a retry, until resume(). Jobs that already run go on.
 * - drain() returns a promise that resolves once nothing runs, waits in line or waits for a retry; at once if that is so now.
 */
export class Queue {
  constructor({ concurrency = 1, retries = 0, delay = () => 0 } = {}) {
    Object.assign(this, { concurrency, retries, delay });
    this.line = [];
    this.running = 0;
    this.resting = 0; // jobs that wait for their retry
    this.paused = false;
    this.idle = [];
  }

  add(job, { priority = 0 } = {}) {
    return new Promise((resolve, reject) => {
      this.enqueue({ job, priority, resolve, reject, tries: 0 });
    });
  }

  enqueue(item) {
    const at = this.line.findIndex((other) => other.priority < item.priority);
    this.line.splice(at < 0 ? this.line.length : at, 0, item);
    this.fill();
  }

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
    this.fill();
  }

  fill() {
    while (!this.paused && this.running < this.concurrency && this.line.length) {
      this.running += 1;
      this.run(this.line.shift());
    }
    if (!this.running && !this.resting && !this.line.length) this.idle.splice(0).forEach((resolve) => resolve());
  }

  async run(item) {
    try {
      item.resolve(await (async () => item.job())());
    } catch (error) {
      item.tries += 1;
      if (item.tries <= this.retries) {
        this.resting += 1;
        setTimeout(() => {
          this.resting -= 1;
          this.enqueue(item);
        }, this.delay(item.tries));
      } else item.reject(error);
    }
    this.running -= 1;
    this.fill();
  }

  drain() {
    return new Promise((resolve) => {
      this.idle.push(resolve);
      this.fill();
    });
  }
}
