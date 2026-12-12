// Repository hygiene: no project source may be silently excluded by .gitignore (e.g. its
// `secrets/`, `models/`, `cache/`, `logs/`, `build/` rules apply at any depth), and no local
// absolute paths may appear in tracked content.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIRS = ['bin', 'src', 'benchmarks', 'test', 'scripts', 'docs'];

function listFiles(rel) {
  const out = [];
  for (const name of readdirSync(path.join(ROOT, rel))) {
    const r = `${rel}/${name}`;
    if (statSync(path.join(ROOT, r)).isDirectory()) out.push(...listFiles(r));
    else out.push(r);
  }
  return out;
}

test('no project source, test, benchmark or doc file is git-ignored', (t) => {
  const probe = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: ROOT, encoding: 'utf8' });
  if (probe.status !== 0) return t.skip('not a git work tree');
  const files = DIRS.flatMap(listFiles);
  const r = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], { cwd: ROOT, input: files.join('\n'), encoding: 'utf8' });
  const ignored = r.stdout.split('\n').filter(Boolean);
  assert.deepEqual(ignored, [], `git-ignored project files: ${ignored.join(', ')}`);
});

test('project files contain no local absolute home paths', () => {
  const offenders = DIRS.flatMap(listFiles).filter((f) => /\/(Users|home)\/[a-z0-9._-]+\//i.test(readFileSync(path.join(ROOT, f), 'utf8').replaceAll('/Users/victim/', '')));
  assert.deepEqual(offenders, []);
});
