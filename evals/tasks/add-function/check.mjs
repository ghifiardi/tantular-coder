import test from 'node:test';
import assert from 'node:assert/strict';
import { load, now, orig, changed } from './helpers.mjs';
test('initials', async () => {
  const { initials, shout } = await load('text.js');
  assert.equal(initials('siti nur aisyah'), 'SNA');
  assert.equal(initials('  budi   santoso '), 'BS');
  assert.equal(initials(''), '');
  assert.equal(shout('a'), 'A!');
  assert.ok(now('text.js').includes(orig('text.js').trim()));
  assert.deepEqual(changed(), ['text.js']);
});
