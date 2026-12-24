import test from 'node:test';
import assert from 'node:assert/strict';
import { load, changed } from './helpers.mjs';
test('totals', async () => {
  const { total } = await load('cart.js');
  assert.equal(total([{ price: 5, quantity: 2 }, { price: 10, quantity: 1 }, { price: 1, quantity: 3 }]), 23);
  assert.equal(total([]), 0);
  assert.equal((await load('math.js')).add(2, 3), 5);
  assert.deepEqual(changed(), ['cart.js', 'math.js']);
});
