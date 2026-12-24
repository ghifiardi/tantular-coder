import { Cache } from './cache.js';

export function createLookup(load, options) {
  const cache = new Cache({ max: 100, ttl: 60_000, ...options });
  return { find: (id) => cache.fetch(id, load), forget: (id) => cache.delete(id) };
}
