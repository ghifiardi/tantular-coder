import test from 'node:test';
import assert from 'node:assert/strict';
import { slug } from '../slug.js';

test('lower case, words joined by single dashes', () => {
  assert.equal(slug('Halo, Dunia!'), 'halo-dunia');
  assert.equal(slug('  A -- B  '), 'a-b');
});

test('limited to max characters, never ending in a dash', () => {
  assert.equal(slug('x'.repeat(60)).length, 40);
  assert.equal(slug('abc def', 4), 'abc');
});
