import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { now, orig, changed } from './helpers.mjs';

function passes(source) {
  const dir = mkdtempSync(path.join(tmpdir(), 'slug-'));
  mkdirSync(path.join(dir, 'checks'));
  writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(path.join(dir, 'slug.js'), source);
  writeFileSync(path.join(dir, 'checks', 'slug.mjs'), now('checks/slug.mjs'));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ['--test', 'checks/slug.mjs'], { cwd: dir, env }).status === 0;
}

test('the tests accept the right code and reject broken code', () => {
  assert.deepEqual(changed(), ['checks/slug.mjs']);
  const good = orig('slug.js');
  assert.equal(passes(good), true, 'fails on correct code');
  for (const [a, b] of [['    .toLowerCase()\n', ''], [".replace(/[^a-z0-9]+/g, '-')", ".replace(/ /g, '-')"], ['    .slice(0, max)\n', ''], [".slice(0, max)\n    .replace(/-+$/, '')", ".replace(/-+$/, '')\n    .slice(0, max)"]]) {
    assert.ok(good.includes(a));
    assert.equal(passes(good.replace(a, b)), false, `did not notice: ${a.trim()} -> ${b.trim()}`);
  }
});
