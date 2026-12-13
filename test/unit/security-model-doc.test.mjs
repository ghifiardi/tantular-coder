// @ts-check
/**
 * Doc-consistency check for docs/SECURITY-MODEL.md (Phase 1B H00).
 * Every threat must trace to existing tests, or carry an explicit status. A "planned" status must
 * name a milestone that exists in the Phase 1B plan. This keeps the threat model from claiming
 * coverage that does not exist.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const doc = readFileSync(path.join(ROOT, 'docs/SECURITY-MODEL.md'), 'utf8');
const plan = readFileSync(path.join(ROOT, 'docs/PHASE_1B_SECURITY_HARDENING_PLAN.md'), 'utf8');
const suite = JSON.parse(readFileSync(path.join(ROOT, 'benchmarks/suites/offline.json'), 'utf8'));
const benchIds = new Set((Array.isArray(suite) ? suite : suite.tasks).map((/** @type {{id:string}} */ t) => t.id));
const milestones = new Set([...plan.matchAll(/^### (H\d\d) /gm)].map((m) => m[1]));

/** @param {string} heading @param {string} [until] */
function section(heading, until) {
  const start = doc.indexOf(heading);
  assert.ok(start >= 0, `missing section ${heading}`);
  const end = until ? doc.indexOf(until, start + heading.length) : -1;
  return doc.slice(start, end < 0 ? undefined : end);
}

/** @param {string} text @returns {string[][]} cells of rows whose first cell is a threat id */
function threatRows(text) {
  return text
    .split('\n')
    .filter((l) => /^\| T\d+ \|/.test(l))
    .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
}

const controls = threatRows(section('## 4. Threats, controls and tests', '## 4a.'));
const refresh = threatRows(section('### New and revised threats', '## 5.'));
const exceptions = threatRows(section('### Status of T1–T23', '### New and revised threats'));

test('threat ids are unique and contiguous across the control table and the H00 refresh', () => {
  const ids = [...controls, ...refresh].map((r) => Number(r[0].slice(1)));
  assert.deepEqual(ids, ids.map((_, i) => i + 1));
});

test('every implemented threat (T1–T23) references tests, scripts or benchmark tasks that exist', () => {
  assert.equal(controls.length, 23);
  for (const row of controls) {
    const refs = [...row[3].matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    let traced = 0;
    for (const ref of refs) {
      if (/^(unit|security|integration)\/[\w-]+$/.test(ref)) {
        assert.ok(existsSync(path.join(ROOT, 'test', `${ref}.test.mjs`)), `${row[0]}: missing test file for ${ref}`);
        traced += 1;
      } else if (/^(scripts|\.github)\//.test(ref)) {
        assert.ok(existsSync(path.join(ROOT, ref)), `${row[0]}: missing ${ref}`);
        traced += 1;
      } else if (/^(tc|rc|sec|orch|id)-[\w-]+$/.test(ref)) {
        assert.ok(benchIds.has(ref), `${row[0]}: unknown benchmark task ${ref}`);
      } else if (/^(tc|rc|sec|orch|id)-\*$/.test(ref)) {
        const prefix = ref.slice(0, -1);
        assert.ok([...benchIds].some((id) => id.startsWith(prefix)), `${row[0]}: no benchmark task matches ${ref}`);
      }
    }
    assert.ok(traced > 0, `${row[0]}: no test file or enforcement script referenced`);
  }
});

const STATUS = /^(implemented|partial|accepted|open|planned \((H\d\d)\))$/;

test('every refreshed threat has an explicit status, and planned milestones exist in the Phase 1B plan', () => {
  assert.ok(refresh.length > 0);
  for (const row of refresh) {
    const m = STATUS.exec(row[3]);
    assert.ok(m, `${row[0]}: invalid status "${row[3]}"`);
    if (m[2]) assert.ok(milestones.has(m[2]), `${row[0]}: unknown milestone ${m[2]}`);
    assert.ok(row[4].length > 0, `${row[0]}: missing planned control or rationale`);
    for (const h of row[4].matchAll(/\bH\d\d\b/g)) assert.ok(milestones.has(h[0]), `${row[0]}: unknown milestone ${h[0]}`);
  }
});

test('T1–T23 status exceptions refer to existing threats and use a non-implemented status', () => {
  const known = new Set(controls.map((r) => r[0]));
  for (const row of exceptions) {
    assert.ok(known.has(row[0]), `unknown threat ${row[0]}`);
    assert.match(row[1], /^(partial|accepted|open)$/);
    assert.ok(row[2].length > 0);
  }
});
