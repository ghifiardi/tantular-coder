export class Cache {
  constructor({ max = Infinity, ttl = Infinity, stale = 0, now = Date.now } = {}) {
    Object.assign(this, { max, ttl, stale, now });
    this.map = new Map(); // least recently used first
    this.loads = new Map();
  }

  #age(e) {
    return this.now() - e.at;
  }

  #expired(e) {
    return this.#age(e) >= this.ttl + this.stale;
  }

  #entry(key, use) {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (this.#expired(e)) {
      this.map.delete(key);
      return undefined;
    }
    if (use) {
      this.map.delete(key);
      this.map.set(key, e);
    }
    return e;
  }

  #fresh(key, use) {
    const e = this.#entry(key, false);
    if (!e || this.#age(e) >= this.ttl) return undefined;
    return this.#entry(key, use);
  }

  #store(key, value) {
    this.map.delete(key);
    if (this.map.size >= this.max) {
      const old = [...this.map].find(([, e]) => this.#expired(e));
      this.map.delete(old ? old[0] : this.map.keys().next().value);
    }
    this.map.set(key, { value, at: this.now() });
  }

  set(key, value) {
    this.loads.delete(key);
    this.#store(key, value);
  }

  get(key) {
    return this.#fresh(key, true)?.value;
  }

  peek(key) {
    return this.#fresh(key, false)?.value;
  }

  has(key) {
    return this.#fresh(key, false) !== undefined;
  }

  delete(key) {
    this.loads.delete(key);
    return this.map.delete(key);
  }

  get size() {
    return [...this.map.values()].filter((e) => !this.#expired(e)).length;
  }

  #load(key, load) {
    const running = this.loads.get(key);
    if (running) return running;
    const p = (async () => load(key))().then(
      (value) => {
        if (this.loads.get(key) === p) {
          this.loads.delete(key);
          this.#store(key, value);
        }
        return value;
      },
      (error) => {
        if (this.loads.get(key) === p) this.loads.delete(key);
        throw error;
      },
    );
    this.loads.set(key, p);
    return p;
  }

  async fetch(key, load) {
    const e = this.#entry(key, true);
    if (!e) return this.#load(key, load);
    if (this.#age(e) >= this.ttl) this.#load(key, load).catch(() => {});
    return e.value;
  }
}
