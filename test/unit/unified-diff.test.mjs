import test from 'node:test';
import assert from 'node:assert/strict';
import { createUnifiedDiff, applyUnifiedDiff, diffStat } from '../../src/patch/unified-diff.mjs';

const cases = [
  ['simple change', 'a\nb\nc\n', 'a\nB\nc\n'],
  ['insert at start', 'a\nb\n', 'x\na\nb\n'],
  ['append at end', 'a\nb\n', 'a\nb\nc\n'],
  ['delete all', 'a\nb\n', ''],
  ['from empty', '', 'new\n'],
  ['no trailing newline old', 'a\nb', 'a\nb\n'],
  ['no trailing newline new', 'a\nb\n', 'a\nc'],
  ['multiple hunks', Array.from({ length: 30 }, (_, i) => `l${i}`).join('\n') + '\n', Array.from({ length: 30 }, (_, i) => (i === 2 || i === 25 ? `L${i}` : `l${i}`)).join('\n') + '\n'],
  ['sql comment lines', '-- c\nselect 1;\n', '-- changed\nselect 1;\n'],
  ['blank lines', 'a\n\n\nb\n', 'a\n\nb\n'],
];

for (const [name, oldText, newText] of cases) {
  test(`round trip: ${name}`, () => {
    const d = createUnifiedDiff('f.txt', oldText, newText);
    assert.ok(d.startsWith('--- a/f.txt\n+++ b/f.txt\n'));
    assert.equal(applyUnifiedDiff(oldText, d), newText);
  });
}

test('identical texts produce no diff; stats count only hunk lines', () => {
  assert.equal(createUnifiedDiff('f', 'x\n', 'x\n'), '');
  const d = createUnifiedDiff('f', '-- a\nb\n', '-- z\nb\nc\n');
  assert.deepEqual(diffStat(d), { added: 2, removed: 1 });
});

test('applying a diff to a different base fails', () => {
  const d = createUnifiedDiff('f', 'a\nb\nc\n', 'a\nB\nc\n');
  assert.throws(() => applyUnifiedDiff('a\nX\nc\n', d), /mismatch/);
});
