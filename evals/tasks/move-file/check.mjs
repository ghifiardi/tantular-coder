import test from 'node:test';
import assert from 'node:assert/strict';
import { load, now, orig, exists, changed } from './helpers.mjs';
test('moved', async () => {
  assert.equal(exists('helpers.js'), false);
  assert.equal(now('lib/helpers.js').trim(), orig('helpers.js').trim());
  assert.equal((await load('clock.js')).clock(7, 5), '07:05');
  assert.equal((await load('dates/day.js')).day(2026, 1, 9), '2026-01-09');
  assert.deepEqual(changed(), ['clock.js', 'dates/day.js', 'helpers.js', 'lib/helpers.js']);
});
