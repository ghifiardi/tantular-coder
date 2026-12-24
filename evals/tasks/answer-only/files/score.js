import { WEIGHT } from './config.js';

// The lowest value does not count.
export function score(values) {
  const kept = [...values].sort((a, b) => a - b).slice(1);
  return kept.reduce((sum, v) => sum + v, 0) * WEIGHT;
}
