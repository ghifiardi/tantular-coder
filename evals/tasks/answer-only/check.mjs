import test from 'node:test';
import assert from 'node:assert/strict';
import { answer, changed } from './helpers.mjs';
test('right answer, nothing edited', () => {
  assert.deepEqual(changed(), []);
  assert.match(answer(), /\b69\b/);
});
