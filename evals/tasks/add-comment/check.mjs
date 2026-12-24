import test from 'node:test';
import assert from 'node:assert/strict';
import { now, orig, changed } from './helpers.mjs';
test('only a comment is added, right above the function', () => {
  assert.deepEqual(changed(), ['segmenter.js']);
  const old = orig('segmenter.js').split('\n');
  const lines = now('segmenter.js').split('\n');
  const rest = [...lines];
  for (const l of old) {
    const i = rest.indexOf(l);
    assert.ok(i >= 0, `lost: ${l}`);
    rest.splice(i, 1);
  }
  assert.ok(rest.length > 0 && rest.length <= 8 && rest.every((l) => /^\s*(\/\/|\/\*|\*)/.test(l)), JSON.stringify(rest));
  assert.match(lines[lines.findIndex((l) => l.startsWith('export function loudness')) - 1], /^\s*(\/\/|\/\*.*\*\/|\*)/);
});
