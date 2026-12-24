import test from 'node:test';
import assert from 'node:assert/strict';
import { load, touched } from './helpers.mjs';
const { merge } = await load('src/merge.js');
const L = (s) => (s ? s.split(' ') : []);
const run = (base, ours, theirs) => { const a = [L(base), L(ours), L(theirs)]; const copy = structuredClone(a); const r = merge(...a); assert.deepEqual(a, copy, 'inputs changed'); return [r.lines.join(' '), r.conflicts]; };
const C = (o, t) => ['<<<<<<<_ours', o, '=======', t, '>>>>>>>_theirs'].filter(Boolean).join(' ');
const same = (args, text, n) => { const [lines, c] = run(...args); assert.deepEqual([lines.replaceAll('<<<<<<< ours', '<<<<<<<_ours').replaceAll('>>>>>>> theirs', '>>>>>>>_theirs'), c], [text, n], JSON.stringify(args)); };

test('one side, or the same on both', () => {
  same(['a b c', 'a b c', 'a x c'], 'a x c', 0);
  same(['a b c', 'a c', 'a b c'], 'a c', 0);
  same(['a b c', 'a x c', 'a x c'], 'a x c', 0);
  same(['', 'x y', ''], 'x y', 0);
  same(['a', '', ''], '', 0);
  same(['a b c d e', 'A b c d e', 'A b c d E'], 'A b c d E', 0);
});
test('separate changes', () => {
  same(['a b c d e', 'A b c d e', 'a b c d E'], 'A b c d E', 0);
  same(['a b c d e f', 'x a b c d e f', 'a b d e f y'], 'x a b d e f y', 0);
  same(['a b c d e f g', 'a B c d E f g', 'a b c D e f G'], 'a B c D E f G'.replace('D E', C('d E', 'D e')), 1);
  same(['a b c d e f g', 'a B c d e F g', 'a b c D e f g'], 'a B c D e F g', 0);
  same(['a b c', 'a x b c', 'a b y c'], 'a x b y c', 0);
});
test('conflicts', () => {
  same(['a b c', 'a x c', 'a y c'], `a ${C('x', 'y')} c`, 1);
  same(['a b c', 'a x b c', 'a y b c'], `a ${C('x', 'y')} b c`, 1);
  same(['a b c d', 'a c d', 'a b C d'], `a ${C('c', 'b C')} d`, 1);
  same(['a b c d', 'a X c d', 'a b Y d'], `a ${C('X c', 'b Y')} d`, 1);
  same(['a b c', 'a x b c', 'a B c'], `a ${C('x b', 'B')} c`, 1);
  same(['a b c', 'a c', 'a b x c'], `a ${C('', 'b x')} c`, 1);
  same(['a b c d e f g h', 'a X c d e f Y h', 'a P c d e f Q h'], `a ${C('X', 'P')} c d e f ${C('Y', 'Q')} h`, 2);
});
test('connected through a chain, and equal parts', () => {
  same(['a b c d e f g', 'a B c d E f g', 'a b C D e f g'], `a ${C('B c d E', 'b C D e')} f g`, 1);
  same(['a b c d e f g h', 'a B2 c d E f g h', 'a X Y Z f g h'], `a ${C('B2 c d E', 'X Y Z')} f g h`, 1);
  same(['a b c d', 'a x y d', 'a x y d'], 'a x y d', 0);
  same(['a b c d e f', 'a X c d e F', 'a X c D e f'], 'a X c D e F', 0);
  same(['a b c d e', 'a N b c d e', 'a N b c D e'], 'a N b c D e', 0);
});
test('only merge changed', () => assert.deepEqual(touched(), ['src/merge.js']));
