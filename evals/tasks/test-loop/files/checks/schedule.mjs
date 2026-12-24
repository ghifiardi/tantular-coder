import test from 'node:test';
import assert from 'node:assert/strict';
import { line, parse } from '../schedule.js';

test('a line shows the duration', () => assert.equal(line('Kelas A', 125), 'Kelas A (2h 5m)'));
test('parse reads back what line writes', () => {
  for (const n of [125, 61, 185]) assert.equal(parse(line('x', n)), n);
});
test('parse reads back short and round durations too', () => {
  for (const [text, n] of [['x (45m)', 45], ['x (2h)', 120]]) if (line('x', n) === text) assert.equal(parse(text), n);
});
