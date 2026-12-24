import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from '../blocks.js';

test('overlapping and touching blocks become one, others stay apart', () => {
  assert.deepEqual(join([[1, 3], [3, 5]]), [[1, 5]]);
  assert.deepEqual(join([[1, 4], [2, 6]]), [[1, 6]]);
  assert.deepEqual(join([[1, 9], [2, 3]]), [[1, 9]]);
  assert.deepEqual(join([[1, 2], [3, 4]]), [[1, 2], [3, 4]]);
  assert.deepEqual(join([]), []);
});

test('sorted by number', () => {
  assert.deepEqual(join([[10, 11], [2, 3], [-5, -4]]), [[-5, -4], [2, 3], [10, 11]]);
});

test('empty blocks are left out, wrong ones are an error', () => {
  assert.deepEqual(join([[1, 1], [2, 3], [7, 7]]), [[2, 3]]);
  assert.throws(() => join([[1, 2], [5, 4]]), RangeError);
});

test('the argument is not changed and nothing is shared', () => {
  const blocks = [[5, 6], [1, 2], [2, 3]];
  const copy = structuredClone(blocks);
  const result = join(blocks);
  assert.deepEqual(blocks, copy);
  for (const b of result) b[0] = 99;
  assert.deepEqual(blocks, copy);
});
