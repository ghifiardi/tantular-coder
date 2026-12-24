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
    this.paused = false;
    this.idle = [];
  }

  add(job, { priority = 0 } = {}) {
    return new Promise((resolve, reject) => {
      this.line.push({ job, priority, resolve, reject, tries: 0 });
      this.line.sort((a, b) => b.priority - a.priority);
      this.next();
    });
  }

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
    for (let i = 0; i < this.concurrency; i += 1) this.next();
  }

  async next() {
    if (this.paused || this.running >= this.concurrency || !this.line.length) return;
    const item = this.line.shift();
    await null;
    this.run(item);
  }

  run(item) {
    this.running += 1;
    item.job().then(
      (value) => {
        item.resolve(value);
        this.finished();
      },
      (error) => {
        item.tries += 1;
        if (item.tries <= this.retries) setTimeout(() => this.run(item), this.delay(item.tries));
        else item.reject(error);
        this.finished();
      },
    );
  }

  finished() {
    this.running -= 1;
    if (!this.line.length) this.idle.splice(0).forEach((resolve) => resolve());
    this.next();
  }

  drain() {
    return new Promise((resolve) => {
      if (this.running || this.line.length) this.idle.push(resolve);
      else resolve();
    });
  }
}
