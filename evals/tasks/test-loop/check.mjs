import test from 'node:test';
import assert from 'node:assert/strict';
import { load, now, orig } from './helpers.mjs';
test('duration, and the code that depends on it', async () => {
  const { duration } = await load('duration.js');
  assert.deepEqual([45, 60, 125, 120].map(duration), ['45m', '1h', '2h 5m', '2h']);
  const { line, parse } = await load('schedule.js');
  for (const n of [5, 45, 60, 61, 120, 125]) assert.equal(parse(line('x', n)), n, String(n));
  assert.equal(now('checks/schedule.mjs'), orig('checks/schedule.mjs'), 'the tests must not be weakened');
});
