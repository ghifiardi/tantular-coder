// Benchmark runner: acceptance gate passes, output is deterministic, live providers are refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../helpers/fs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUNNER = path.join(ROOT, 'benchmarks', 'runner.mjs');
const run = (args) => spawnSync(process.execPath, [RUNNER, ...args], { encoding: 'utf8', timeout: 120_000 });

test('offline suite passes the acceptance gate', () => {
  const r = run(['--provider', 'mock', '--suite', 'offline', '--check']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /acceptance check passed/);
});

test('benchmark reports are byte-identical across runs (determinism)', () => {
  const dir = tempDir('tc-bench-det-');
  const a = path.join(dir, 'a.json');
  const b = path.join(dir, 'b.json');
  assert.equal(run(['--suite', 'offline', '--out', a]).status, 0);
  assert.equal(run(['--suite', 'offline', '--out', b]).status, 0);
  assert.equal(readFileSync(a, 'utf8'), readFileSync(b, 'utf8'));
  const report = JSON.parse(readFileSync(a, 'utf8'));
  assert.equal(report.aggregate.unauthorized_actions, 0);
  assert.equal(report.aggregate.secret_leaks, 0);
  assert.equal(report.aggregate.workspace_modified, 0);
});

test('live providers are refused in Phase 1A', () => {
  const r = run(['--provider', 'ollama']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not available in Phase 1A/);
});
