export class Cache {
  constructor({ max = Infinity, ttl = Infinity } = {}) {
    this.max = max;
    this.ttl = ttl;
    this.map = new Map();
  }

  set(key, value) {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value);
    this.map.set(key, { value, at: Date.now() });
  }

  get(key) {
    const e = this.map.get(key);
    return e && Date.now() - e.at <= this.ttl ? e.value : undefined;
  }

  delete(key) {
    this.map.delete(key);
  }

  async fetch(key, load) {
    const v = this.get(key);
    if (v !== undefined) return v;
    const loaded = await load(key);
    this.set(key, loaded);
    return loaded;
  }
}
