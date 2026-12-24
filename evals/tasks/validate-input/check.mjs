import test from 'node:test';
import assert from 'node:assert/strict';
import { load, changed } from './helpers.mjs';
test('validation', async () => {
  const { discounted } = await load('price.js');
  assert.deepEqual([discounted(200, 10), discounted(0, 50), discounted(80, 0), discounted(80, 100)], [180, 0, 80, 0]);
  for (const a of [[-1, 10], [10, -1], [10, 101], [NaN, 10], [10, NaN], [Infinity, 10], ['10', 10], [10, undefined], [null, 5]]) assert.throws(() => discounted(...a), RangeError, JSON.stringify(a));
  assert.deepEqual(changed(), ['price.js']);
});
