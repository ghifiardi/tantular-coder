import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync, appendFileSync, rmSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { EvidenceLog, verifyChain, verifyEvidenceDir, canonicalJson, manifestDigest, SIGNATURE_FILE } from '../../src/audit/evidence.mjs';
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

// ---------------------------------------------------------------------------------------------
// Phase 1B H06 (T27): a complete verification requires a sealed final event and a manifest, and the
// sealed final event binds the manifest digest.

/** @param {string} s */
const createHashHex = (s) => createHash('sha256').update(s).digest('hex');

/** A sealed evidence directory with a few events. @param {'standard'|'minimal'} [level] */
function sealedDir(level = 'standard') {
  const dir = path.join(tempDir(), 'ev');
  const log = new EvidenceLog({ dir, clock, runId: 'h06-run', level });
  log.record('run.started', { mode: 'analyze' });
  log.record('tool.executed', { tool: 'read_file', bytes: 3 });
  log.seal({ mode: 'analyze', outcome: { status: 'completed' } });
  return dir;
}
const readEvents = (/** @type {string} */ dir) => readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const readManifest = (/** @type {string} */ dir) => JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
const writeEvents = (/** @type {string} */ dir, /** @type {any[]} */ events) => writeFileSync(path.join(dir, 'events.jsonl'), events.map((e) => `${JSON.stringify(e)}\n`).join(''));

test('H06: the sealed final event binds the manifest digest (manifest without chain_head); the manifest records the chain head', () => {
  for (const level of /** @type {const} */ (['standard', 'minimal'])) {
    const dir = sealedDir(level);
    const events = readEvents(dir);
    const manifest = readManifest(dir);
    const sealed = events.at(-1);
    assert.equal(sealed.type, 'run.sealed');
    assert.equal(sealed.data.events, events.length);
    assert.match(sealed.data.manifest_sha256, /^[0-9a-f]{64}$/, level);
    assert.equal(sealed.data.manifest_sha256, manifestDigest(manifest));
    const { chain_head: _h, ...body } = manifest;
    assert.equal(sealed.data.manifest_sha256, createHashHex(canonicalJson(body)), 'canonical bytes: canonical JSON of the manifest without chain_head');
    assert.equal(manifest.chain_head, sealed.hash);
    const v = verifyEvidenceDir(dir);
    assert.deepEqual([v.ok, v.status, v.complete, v.bound], [true, 'unsigned', true, true], level);
  }
});

test('H06: missing seal or manifest is incomplete, never complete', () => {
  // not sealed at all: events only
  const dir = path.join(tempDir(), 'ev');
  const log = new EvidenceLog({ dir, clock, runId: 'h06-unsealed' });
  log.record('run.started', {});
  let v = verifyEvidenceDir(dir);
  assert.deepEqual([v.ok, v.status, v.complete], [false, 'incomplete', false]);
  assert.match(String(v.error), /no sealed final event/);
  // sealed, manifest deleted
  const d2 = sealedDir();
  rmSync(path.join(d2, 'manifest.json'));
  v = verifyEvidenceDir(d2);
  assert.deepEqual([v.ok, v.status], [false, 'incomplete']);
  assert.match(String(v.error), /manifest\.json is missing/);
  // events.jsonl deleted
  const d3 = sealedDir();
  rmSync(path.join(d3, 'events.jsonl'));
  v = verifyEvidenceDir(d3);
  assert.deepEqual([v.ok, v.status], [false, 'invalid']);
});

test('H06: truncation, removed seal, tampered events, manifest fields or chain head are invalid', () => {
  /** @type {[string, (dir: string) => void, RegExp][]} */
  const cases = [
    ['last event (the seal) removed, manifest kept', (d) => writeEvents(d, readEvents(d).slice(0, -1)), /no sealed final event/],
    ['partial final line', (d) => writeFileSync(path.join(d, 'events.jsonl'), readFileSync(path.join(d, 'events.jsonl'), 'utf8').slice(0, -20)), /partial line/],
    ['middle event removed', (d) => writeEvents(d, readEvents(d).filter((_, i) => i !== 1)), /sequence gap|broken link/],
    ['event data edited', (d) => writeFileSync(path.join(d, 'events.jsonl'), readFileSync(path.join(d, 'events.jsonl'), 'utf8').replace('"bytes":3', '"bytes":4')), /hash mismatch/],
    ['manifest field edited', (d) => writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ ...readManifest(d), mode: 'propose' })), /does not match the digest bound/],
    ['manifest field added', (d) => writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ ...readManifest(d), extra: 1 })), /does not match the digest bound/],
    ['manifest chain_head edited', (d) => writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ ...readManifest(d), chain_head: 'f'.repeat(64) })), /chain_head does not match/],
    ['manifest event_count edited', (d) => writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ ...readManifest(d), event_count: 99 })), /event_count does not match/],
    ['manifest not JSON', (d) => writeFileSync(path.join(d, 'manifest.json'), '{'), /not valid JSON/],
    ['event appended after the seal', (d) => {
      const ev = readEvents(d);
      const last = ev.at(-1);
      const body = { seq: last.seq + 1, ts: last.ts, type: 'late', data: {}, prev: last.hash };
      appendFileSync(path.join(d, 'events.jsonl'), `${JSON.stringify({ ...body, hash: createHashHex(canonicalJson(body)) })}\n`);
    }, /chain_head does not match|follow the sealed/],
  ];
  for (const [name, mutate, error] of cases) {
    const dir = sealedDir();
    mutate(dir);
    const v = verifyEvidenceDir(dir);
    assert.equal(v.ok, false, name);
    assert.equal(v.status, 'invalid', name);
    assert.match(String(v.error), error, name);
  }
});

test('H06: legacy (pre-H06) evidence verifies as legacy, never as signed or bound', () => {
  // A pre-H06 seal: the final event carries only the event count; the manifest holds the chain head.
  const dir = path.join(tempDir(), 'ev');
  const log = new EvidenceLog({ dir, clock, runId: 'legacy-run' });
  log.record('run.started', {});
  const final = log.record('run.sealed', { events: 2 });
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ schema: 'tantular-coder.run-manifest/1', run_id: 'legacy-run', chain_head: final.hash, event_count: 2 }, null, 2));
  let v = verifyEvidenceDir(dir);
  assert.deepEqual([v.ok, v.status, v.complete, v.bound, v.signature.verified], [true, 'legacy', true, false, false]);
  // a legacy manifest field edit is NOT detectable (that is the T27 gap H06 closes for new evidence)
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...readManifest(dir), mode: 'edited' }));
  assert.equal(verifyEvidenceDir(dir).status, 'legacy');
  // a signature file next to legacy evidence is rejected
  writeFileSync(path.join(dir, SIGNATURE_FILE), JSON.stringify({ schema: 'tantular-coder.evidence-signature/1' }));
  v = verifyEvidenceDir(dir);
  assert.deepEqual([v.ok, v.status], [false, 'invalid']);
  assert.match(String(v.error), /legacy/);
  assert.ok(readdirSync(dir).includes(SIGNATURE_FILE));
});
