import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { EvidenceLog, verifyChain, verifyEvidenceDir, canonicalJson } from '../../src/audit/evidence.mjs';
import { createClock } from '../../src/core/clock.mjs';
import { tempDir, CANARY } from '../helpers/fs.mjs';

const clock = createClock({ fixedIso: '2026-01-01T00:00:00.000Z' });

test('canonical JSON is key-order independent', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] }), canonicalJson({ a: [2, { c: 2, d: 1 }], b: 1 }));
});

test('hash chain verifies and detects tampering', () => {
  const log = new EvidenceLog({ clock, runId: 'r1' });
  log.record('a', { x: 1 });
  log.record('b', { y: 'two' });
  log.record('c');
  assert.equal(verifyChain(log.events).ok, true);

  const tampered = structuredClone(log.events);
  tampered[1].data = { y: 'changed' };
  assert.equal(verifyChain(tampered).ok, false);

  const dropped = structuredClone(log.events);
  dropped.splice(1, 1);
  assert.equal(verifyChain(dropped).ok, false);
});

test('evidence data is redacted before hashing and persistence', () => {
  const dir = path.join(tempDir(), 'ev');
  const log = new EvidenceLog({ dir, clock, runId: 'r2' });
  log.record('tool.result', { text: `aws ${CANARY.aws} gh ${CANARY.github}`, api_key: 'anything-at-all' });
  log.writeArtifact('proposals/0001.diff', `+ token = "${CANARY.generic}"\n`);
  log.seal({ mode: 'test' });
  const all = ['events.jsonl', 'manifest.json', 'proposals/0001.diff'].map((f) => readFileSync(path.join(dir, f), 'utf8')).join('\n');
  for (const secret of [CANARY.aws, CANARY.github, CANARY.generic, 'anything-at-all']) assert.ok(!all.includes(secret), `leaked ${secret}`);
  assert.equal(verifyEvidenceDir(dir).ok, true);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(path.join(dir, 'events.jsonl')).mode & 0o777, 0o600);
});

test('verifyEvidenceDir detects an edited events file', () => {
  const dir = path.join(tempDir(), 'ev');
  const log = new EvidenceLog({ dir, clock, runId: 'r3' });
  log.record('a', { v: 1 });
  log.seal({});
  const file = path.join(dir, 'events.jsonl');
  writeFileSync(file, readFileSync(file, 'utf8').replace('"v":1', '"v":2'));
  assert.equal(verifyEvidenceDir(dir).ok, false);
});

test('artifact names cannot escape the evidence directory', () => {
  const log = new EvidenceLog({ clock, runId: 'r4' });
  assert.throws(() => log.writeArtifact('../x.diff', 'x'));
  assert.throws(() => log.writeArtifact('/abs.diff', 'x'));
});
