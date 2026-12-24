import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { now, orig, changed } from './helpers.mjs';
function passes(source) {
  const dir = mkdtempSync(path.join(tmpdir(), 'blocks-'));
  mkdirSync(path.join(dir, 'checks'));
  writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(path.join(dir, 'blocks.js'), source);
  writeFileSync(path.join(dir, 'checks', 'blocks.mjs'), now('checks/blocks.mjs'));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ['--test', 'checks/blocks.mjs'], { cwd: dir, env, timeout: 20_000 }).status === 0;
}
test('correct versions are accepted', () => {
  assert.deepEqual(changed(), ['checks/blocks.mjs']);
  assert.equal(passes(orig('blocks.js')), true, 'fails on the original');
  // Another correct version: other method, other message.
  assert.equal(passes(`export function join(blocks) {
    if (blocks.some((b) => b[0] > b[1])) throw new RangeError('no');
    let out = [];
    for (const [s, e] of blocks) {
      if (s === e) continue;
      let a = s; let b = e;
      out = out.filter(([x, y]) => { if (y < a || x > b) return true; a = Math.min(a, x); b = Math.max(b, y); return false; });
      out.push([a, b]);
    }
    return out.sort((x, y) => x[0] - y[0]);
  }`), true, 'fails on another correct version');
});
const broken = {
  'touching blocks stay apart': ['start <= last[1]', 'start < last[1]'],
  'neighbours with a gap of one are joined': ['start <= last[1]', 'start <= last[1] + 1'],
  'a block inside another one shortens it': ['Math.max(last[1], end)', 'end'],
  'not sorted': ['.sort((a, b) => a[0] - b[0])', ''],
  'sorted as text': ['.sort((a, b) => a[0] - b[0])', '.sort()'],
  'empty blocks are kept': ['.filter(([s, e]) => s !== e)', '.filter(() => true)'],
  'a wrong block is ignored': ["throw new RangeError(`bad block ${start}-${end}`)", 'return []'],
  'an ordinary Error': ['new RangeError', 'new Error'],
  'an empty block is an error': ['if (end < start)', 'if (end <= start)'],
  'the argument is sorted': ['blocks.filter(([s, e]) => s !== e).sort((a, b) => a[0] - b[0])', 'blocks.sort((a, b) => a[0] - b[0]).filter(([s, e]) => s !== e)'],
  'the blocks are shared': ['for (const [start, end] of blocks.filter(([s, e]) => s !== e).sort((a, b) => a[0] - b[0])) {', 'for (const block of blocks.filter(([s, e]) => s !== e).sort((a, b) => a[0] - b[0])) {\n    const [start, end] = block;'],
};
test('broken versions are noticed', () => {
  const missed = [];
  for (const [name, [a, b]] of Object.entries(broken)) {
    let source = orig('blocks.js');
    assert.ok(source.includes(a), name);
    source = source.replace(a, b);
    if (name === 'the blocks are shared') source = source.replace('result.push([start, end])', 'result.push(block)').replace('last[1] = Math.max(last[1], end)', 'result[result.length - 1] = [last[0], Math.max(last[1], end)]');
    if (passes(source)) missed.push(name);
  }
  assert.deepEqual(missed, []);
});
