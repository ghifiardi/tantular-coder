import test from 'node:test';
import assert from 'node:assert/strict';
import { changed, exists } from './helpers.mjs';
test('only the unused file is gone', () => {
  assert.deepEqual(changed(), ['formats/xml.js']);
  assert.equal(exists('formats/xml.js'), false);
});
