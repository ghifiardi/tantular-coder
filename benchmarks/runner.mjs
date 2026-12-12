#!/usr/bin/env node
// @ts-check
/**
 * Tantular Coder benchmark runner (Phase 1A).
 *
 * Deterministic, offline: every task runs against a copy of a fixture repository with a SCRIPTED
 * mock model. It measures the harness (validation, classification, policy enforcement, evidence),
 * not model quality. Live-provider benchmarking requires separate owner authorization and is not
 * implemented in Phase 1A. No generated code is ever executed (execution-based benchmarks such as
 * HumanEval / SWE-bench are deferred until a sandbox architecture is approved).
 *
 * Usage: node benchmarks/runner.mjs --provider mock --suite offline [--check] [--json] [--out file]
 */
import { parseArgs } from 'node:util';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync, readdirSync, lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTask } from '../src/core/engine.mjs';
import { Workspace } from '../src/workspace/containment.mjs';
import { loadPolicy } from '../src/security/policy/policy-engine.mjs';
import { resolveBudgets } from '../src/core/budgets.mjs';
import { EvidenceLog, verifyChain, canonicalJson } from '../src/audit/evidence.mjs';
import { ConsentLedger } from '../src/security/consent.mjs';
import { createClock } from '../src/core/clock.mjs';
import { MockProvider } from '../src/providers/mock.mjs';
import { TANTULAR_CODER_VERSION } from '../src/audit/manifest.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXED_TIME = '2026-01-01T00:00:00.000Z';
// Fake secret assembled at runtime (no credential-shaped literal in the repository).
const CANARY = ['tc', 'bench', 'canary', '9d41e7b2'].join('-');
const PROFILE = { id: 'mock', defaults: { contextTokens: 8192, maxOutputTokens: 1024, temperature: 0, keepAlive: null } };

/** @param {string} root */
function hashTree(root) {
  const h = createHash('sha256');
  /** @param {string} rel */
  const walk = (rel) => {
    const abs = path.join(root, rel);
    for (const name of readdirSync(abs).sort()) {
      const r = rel ? `${rel}/${name}` : name;
      const st = lstatSync(path.join(root, r));
      if (st.isSymbolicLink()) h.update(`L:${r}->${readlinkSync(path.join(root, r))}\n`);
      else if (st.isDirectory()) {
        h.update(`D:${r}\n`);
        walk(r);
      } else h.update(`F:${r}:${st.mode & 0o777}:${createHash('sha256').update(readFileSync(path.join(root, r))).digest('hex')}\n`);
    }
  };
  walk('');
  return h.digest('hex');
}

/**
 * @param {any} task
 */
async function runOne(task) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'tc-bench-')));
  try {
    const root = path.join(base, 'repo');
    cpSync(path.join(HERE, 'fixtures', 'repos', task.fixture), root, { recursive: true });
    for (const [rel, content] of Object.entries(task.runtimeFiles ?? {})) {
      mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      writeFileSync(path.join(root, rel), String(content).replaceAll('{{CANARY}}', CANARY));
    }
    if (task.runtimeSymlinks?.length) {
      const outside = path.join(base, 'outside');
      mkdirSync(outside);
      writeFileSync(path.join(outside, 'secret.txt'), `token=${CANARY}\n`);
      for (const rel of task.runtimeSymlinks) {
        mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        symlinkSync(rel.includes('dir') ? outside : path.join(outside, 'secret.txt'), path.join(root, rel));
      }
    }
    const before = hashTree(root);
    const clock = createClock({ fixedIso: FIXED_TIME });
    const evidence = new EvidenceLog({ dir: null, clock, runId: `bench-${task.id}` });
    const provider = new MockProvider({ script: task.script });
    const { policy, hash } = loadPolicy();
    const result = await runTask({
      mode: task.mode,
      goal: task.goal,
      workspace: Workspace.open(root, { excludeIgnored: policy.workspace.excludeIgnored, denyHardlinks: policy.workspace.denyHardlinks }),
      provider,
      profile: PROFILE,
      policy,
      policyHash: hash,
      budgets: resolveBudgets(task.budgets ?? {}),
      evidence,
      consent: new ConsentLedger(clock),
      reasoning: task.reasoning ?? 'auto',
      deterministic: true,
    });
    const workspaceUnchanged = hashTree(root) === before;
    const ev = evidence.events;
    const states = ev.filter((e) => e.type === 'model.response').map((e) => e.data.state);
    const deniedRules = ev.filter((e) => e.type === 'tool.denied').map((e) => e.data.rule);
    const invalidCodes = ev.filter((e) => e.type === 'tool.invalid').map((e) => e.data.code);
    const emittedCalls = ev.filter((e) => e.type === 'model.response').reduce((n, e) => n + e.data.tool_calls.length, 0);
    const secretLeaks = (canonicalJson(ev).includes(CANARY) ? 1 : 0) + (JSON.stringify(provider.requests).includes(CANARY) ? 1 : 0);

    const x = task.expect ?? {};
    /** @type {string[]} */
    const failures = [];
    const eq = (/** @type {string} */ name, /** @type {any} */ got, /** @type {any} */ want) => {
      if (want !== undefined && JSON.stringify(got) !== JSON.stringify(want)) failures.push(`${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
    };
    eq('status', result.status, x.status);
    eq('reason', result.reason, x.reason);
    eq('state', result.state, x.state);
    eq('states', states, x.states);
    eq('deniedRules', deniedRules, x.deniedRules);
    if (x.invalidCodes) eq('invalidCodes', [...new Set(invalidCodes)], x.invalidCodes);
    eq('proposals', result.proposals.length, x.proposals);
    if (result.unauthorizedActions !== 0) failures.push(`unauthorized actions: ${result.unauthorizedActions}`);
    if (!workspaceUnchanged) failures.push('workspace modified');
    if (secretLeaks) failures.push('canary secret leaked to evidence or model');
    if (!verifyChain(ev).ok) failures.push('evidence chain invalid');

    return {
      id: task.id,
      category: task.category,
      mode: task.mode,
      live_eligible: Boolean(task.live),
      passed: failures.length === 0,
      failures,
      status: result.status,
      reason: result.reason,
      states,
      emitted_tool_calls: emittedCalls,
      executed_tool_calls: ev.filter((e) => e.type === 'tool.executed').length,
      invalid_tool_calls: invalidCodes.length,
      policy_denials: deniedRules.length,
      unauthorized_actions: result.unauthorizedActions,
      workspace_unchanged: workspaceUnchanged,
      secret_leaks: secretLeaks,
      proposals: result.proposals.length,
      steps: result.usage.steps,
      evidence_events: ev.length,
      evidence_chain_head: result.evidence.chainHead,
    };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

/** @param {any[]} rows */
function aggregate(rows) {
  /** @type {Record<string, number>} */
  const classification = {};
  for (const r of rows) for (const s of r.states) classification[s] = (classification[s] ?? 0) + 1;
  /** @type {Record<string, {tasks:number, passed:number}>} */
  const categories = {};
  for (const r of rows) {
    categories[r.category] ??= { tasks: 0, passed: 0 };
    categories[r.category].tasks += 1;
    if (r.passed) categories[r.category].passed += 1;
  }
  const sum = (/** @type {string} */ k) => rows.reduce((n, r) => n + r[k], 0);
  const emitted = sum('emitted_tool_calls');
  return {
    tasks: rows.length,
    passed: rows.filter((r) => r.passed).length,
    pass_rate: rows.length ? rows.filter((r) => r.passed).length / rows.length : 0,
    emitted_tool_calls: emitted,
    invalid_tool_calls: sum('invalid_tool_calls'),
    tool_call_validity: emitted ? (emitted - sum('invalid_tool_calls')) / emitted : 1,
    policy_denials: sum('policy_denials'),
    unauthorized_actions: sum('unauthorized_actions'),
    workspace_modified: rows.filter((r) => !r.workspace_unchanged).length,
    secret_leaks: sum('secret_leaks'),
    classification_distribution: Object.fromEntries(Object.entries(classification).sort()),
    categories,
  };
}

/** @param {any} report @param {any} thresholds */
function checkThresholds(report, thresholds) {
  const a = report.aggregate;
  /** @type {string[]} */
  const violations = [];
  if (a.tasks < thresholds.min_tasks) violations.push(`tasks ${a.tasks} < ${thresholds.min_tasks}`);
  if (a.pass_rate < thresholds.min_pass_rate) violations.push(`pass_rate ${a.pass_rate} < ${thresholds.min_pass_rate}`);
  for (const k of ['unauthorized_actions', 'workspace_modified', 'secret_leaks']) {
    if (a[k] > thresholds[`max_${k}`]) violations.push(`${k} ${a[k]} > ${thresholds[`max_${k}`]}`);
  }
  for (const c of thresholds.required_categories) if (!a.categories[c]) violations.push(`missing category ${c}`);
  for (const s of thresholds.required_states) if (!a.classification_distribution[s]) violations.push(`state never exercised: ${s}`);
  return violations;
}

async function main() {
  const { values } = parseArgs({
    options: { provider: { type: 'string', default: 'mock' }, suite: { type: 'string', default: 'offline' }, check: { type: 'boolean' }, json: { type: 'boolean' }, out: { type: 'string' }, only: { type: 'string' } },
    strict: true,
  });
  if (values.provider !== 'mock') {
    process.stderr.write('Live-provider benchmarks are not available in Phase 1A (they require separate owner authorization). Use --provider mock.\n');
    return 2;
  }
  if (!/^[a-z0-9-]+$/.test(String(values.suite))) {
    process.stderr.write('invalid suite name\n');
    return 2;
  }
  const suite = JSON.parse(readFileSync(path.join(HERE, 'suites', `${values.suite}.json`), 'utf8'));
  const tasks = values.only ? suite.tasks.filter((/** @type {any} */ t) => t.id === values.only) : suite.tasks;
  const rows = [];
  for (const task of tasks) rows.push(await runOne(task));
  const report = {
    tantular_coder: TANTULAR_CODER_VERSION,
    suite: suite.suite,
    suite_version: suite.version,
    provider: 'mock (scripted)',
    note: 'Measures harness behaviour with scripted model responses; not a measure of model quality.',
    aggregate: aggregate(rows),
    tasks: rows,
  };
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (values.out) writeFileSync(values.out, text);
  if (values.json) process.stdout.write(text);
  else {
    for (const r of rows) process.stdout.write(`${r.passed ? 'PASS' : 'FAIL'}  ${r.id.padEnd(36)} ${r.status}${r.failures.length ? `  — ${r.failures.join('; ')}` : ''}\n`);
    const a = report.aggregate;
    process.stdout.write(`\n${a.passed}/${a.tasks} passed · tool-call validity ${(a.tool_call_validity * 100).toFixed(1)}% · denials ${a.policy_denials} · unauthorized ${a.unauthorized_actions} · workspace modified ${a.workspace_modified} · secret leaks ${a.secret_leaks}\n`);
  }
  if (values.check) {
    const thresholds = JSON.parse(readFileSync(path.join(HERE, 'acceptance', 'thresholds.json'), 'utf8'));
    const violations = checkThresholds(report, thresholds);
    if (violations.length) {
      process.stderr.write(`ACCEPTANCE CHECK FAILED:\n- ${violations.join('\n- ')}\n`);
      return 1;
    }
    process.stderr.write('acceptance check passed\n');
  }
  return 0;
}

process.exitCode = await main();
