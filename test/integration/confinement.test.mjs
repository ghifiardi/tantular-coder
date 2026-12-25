// Phase 1B H01: secure-by-default execution. These tests spawn the project's OWN trusted CLI
// (never model-generated code) offline, with the mock provider or a loopback test server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorkspace, tempDir, hashTree } from '../helpers/fs.mjs';
import { startServer, sendJson } from '../helpers/server.mjs';
import { verifyEvidenceDir } from '../../src/audit/evidence.mjs';
import { resolveConfinement, confinedInvocation, UNCONFINED_WARNING } from '../../src/cli/main.mjs';
import { runWithMock, tc, MOCK_PROFILE } from '../helpers/engine.mjs';
import { runTask } from '../../src/core/engine.mjs';
import { Workspace } from '../../src/workspace/containment.mjs';
import { loadPolicy } from '../../src/security/policy/policy-engine.mjs';
import { resolveBudgets } from '../../src/core/budgets.mjs';
import { EvidenceLog } from '../../src/audit/evidence.mjs';
import { ConsentLedger } from '../../src/security/consent.mjs';
import { createClock } from '../../src/core/clock.mjs';
import { MockProvider } from '../../src/providers/mock.mjs';

/** Node 22.24.0 refuses to resolve paths that are not granted, so some launches are refused under another rule. */
const byNode = (/** @type {string} */ on2217, /** @type {string} */ on2224) => ({ 'v22.17.0': on2217, 'v22.24.0': on2224 })[process.version] ?? assert.fail(`not measured on ${process.version}`);
const denied = (/** @type {string} */ rule) => new RegExp(`POLICY_DENIED \\(${rule}\\)`);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(ROOT, 'bin', 'tantular-coder.mjs');
const MODEL_COMMANDS = ['analyze', 'plan', 'propose'];

function cli(args, nodeFlags = [], env = {}) {
  const r = spawnSync(process.execPath, [...nodeFlags, BIN, ...args], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, ...env } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Spawn asynchronously so an in-process loopback server can answer if (wrongly) contacted. */
function cliAsync(args, env = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, ...env } });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

const readEvents = (dir) => readFileSync(path.join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const readManifest = (dir) => JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
const finalReport = [{ response: { content: 'Report: the repository defines add().' } }];

function setup(script = finalReport) {
  const w = makeWorkspace({ 'src/a.js': 'export const add = (a, b) => a + b;\n' });
  const evRoot = tempDir('tc-h01-ev-');
  const scriptPath = path.join(w.base, 'script.json');
  writeFileSync(scriptPath, JSON.stringify(script));
  // H03: the exact expected grant set for an explicit evidence directory (installation, workspace,
  // mock script, evidence directory), with the installation's grant last (doctor's order; see the
  // Node 22.17 grant-order defect in src/security/permission-boundary.mjs)
  const grantsFor = (ev) => ['--permission', `--allow-fs-read=${w.root}`, `--allow-fs-read=${scriptPath}`, `--allow-fs-read=${ev}`, `--allow-fs-write=${ev}`, `--allow-fs-read=${ROOT}`];
  return { w, evRoot, scriptPath, grantsFor };
}

test('permission model absent: analyze, plan and propose with the mock provider are refused before any work', () => {
  const { w, evRoot, scriptPath } = setup();
  try {
    for (const cmd of MODEL_COMMANDS) {
      const ev = path.join(evRoot, cmd);
      const r = cli([cmd, '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--mock-script', scriptPath, '--evidence-dir', ev]);
      assert.equal(r.code, 3, `${cmd}: ${r.stderr}`);
      assert.match(r.stderr, /require the Node permission model/);
      assert.match(r.stderr, /--allow-unconfined/);
      assert.equal(r.stdout, '');
      assert.ok(!r.stderr.includes('WARNING'), 'no silent fallback to the exception');
      assert.equal(existsSync(ev), false, 'no evidence directory is created on refusal');
    }
  } finally {
    w.cleanup();
  }
});

test('refusal happens before provider invocation: zero requests reach the endpoint (ollama and openai-compatible)', async () => {
  const srv = await startServer((req, res) => sendJson(res, { models: [], done: true, message: { content: 'x' } }));
  const w = makeWorkspace({ 'a.js': 'x' });
  try {
    const ollama = await cliAsync(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'ollama', '--model', 'qwen3.5:9b', '--base-url', srv.url, '--no-evidence-files']);
    assert.equal(ollama.code, 3);
    const oai = await cliAsync(['plan', '--workspace', w.root, '--goal', 'x', '--provider', 'openai-compatible', '--model', 'm', '--base-url', `${srv.url}/v1`, '--declare-local', '--no-evidence-files']);
    assert.equal(oai.code, 3);
    assert.equal(srv.requests.length, 0);
  } finally {
    w.cleanup();
    await srv.close();
  }
});

test('permission model active: confined run succeeds; evidence and manifest record permission-model confinement', () => {
  const { w, evRoot, scriptPath, grantsFor } = setup();
  try {
    const before = hashTree(w.root);
    const ev = path.join(evRoot, 'run');
    const args = ['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--mock-script', scriptPath, '--evidence-dir', ev, '--json'];
    // H03 exact grant: a destination that does not exist yet cannot be created confined (its parent
    // is not granted, so the H02 creation-directory check fails closed) -> refused, nothing created
    const absent = cli(args, grantsFor(ev));
    assert.equal(absent.code, 3, absent.stderr);
    assert.match(absent.stderr, denied(byNode('evidence-unverifiable', 'permission-grant-unexpected')));
    assert.equal(absent.stdout, '');
    assert.equal(existsSync(ev), false);
    assert.deepEqual(readdirSync(evRoot), []);
    // created beforehand with mode 0700, as doctor requires, the same launch succeeds
    mkdirSync(ev, { mode: 0o700 });
    const r = cli(args, grantsFor(ev));
    assert.equal(r.code, 0, r.stderr);
    assert.ok(!r.stderr.includes('WARNING'));
    const out = JSON.parse(r.stdout);
    assert.equal(out.status, 'completed');
    assert.equal(out.execution_confinement, 'permission-model');
    assert.equal(verifyEvidenceDir(ev).ok, true);
    const events = readEvents(ev);
    assert.equal(events.find((e) => e.type === 'run.started').data.execution_confinement, 'permission-model');
    assert.equal(events.some((e) => e.type === 'security.exception'), false);
    const m = readManifest(ev);
    assert.equal(m.tantular_coder_version, '0.3.0-alpha.3');
    assert.equal(m.permission_model_active, true);
    assert.deepEqual(m.execution_confinement, { mode: 'permission-model', source: 'node --permission', security_exception: false, declared_by: 'caller', verified_by_engine: false });
    assert.equal(hashTree(w.root), before);
  } finally {
    w.cleanup();
  }
});

test('explicit --allow-unconfined: prominent warning; exception recorded in evidence (before any provider work) and manifest', () => {
  const { w, evRoot, scriptPath } = setup();
  try {
    const ev = path.join(evRoot, 'run');
    const r = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--mock-script', scriptPath, '--evidence-dir', ev, '--allow-unconfined']);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stderr.startsWith('WARNING: SECURITY EXCEPTION (--allow-unconfined)'), r.stderr);
    assert.match(r.stderr, /NOT equivalent to a confined run/);
    assert.match(r.stderr, /in the manifest only if the run is sealed/);
    assert.match(r.stdout, /confinement: UNCONFINED \(security exception: --allow-unconfined\)/);
    assert.equal(verifyEvidenceDir(ev).ok, true);
    const events = readEvents(ev);
    const types = events.map((e) => e.type);
    assert.equal(events.find((e) => e.type === 'run.started').data.execution_confinement, 'unconfined-exception');
    const exc = events.find((e) => e.type === 'security.exception');
    assert.ok(exc, 'security.exception event recorded');
    assert.equal(exc.data.exception, 'unconfined-execution');
    assert.equal(exc.data.source, 'cli:--allow-unconfined');
    assert.ok(exc.data.absent_guarantees.length >= 2);
    assert.ok(types.indexOf('security.exception') < types.indexOf('consent.checked'), 'recorded before consent and capability detection');
    assert.ok(types.indexOf('security.exception') < types.indexOf('provider.capabilities'));
    const m = readManifest(ev);
    assert.equal(m.permission_model_active, false);
    assert.deepEqual(m.execution_confinement, { mode: 'unconfined-exception', source: 'cli:--allow-unconfined', security_exception: true, declared_by: 'caller', verified_by_engine: false });
  } finally {
    w.cleanup();
  }
});

test('invalid or conflicting options are usage errors', () => {
  const w = makeWorkspace({ 'a.js': 'x' });
  try {
    const conflict = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--allow-unconfined', '--require-permission-model', '--no-evidence-files']);
    assert.equal(conflict.code, 2);
    assert.match(conflict.stderr, /conflicts with --require-permission-model/);
    for (const args of [['summary', '--workspace', w.root], ['search', '--workspace', w.root, '--query', 'x'], ['doctor'], ['profiles'], ['verify-evidence', w.root]]) {
      const r = cli([...args, '--allow-unconfined']);
      assert.equal(r.code, 2, args[0]);
      assert.match(r.stderr, /applies only to analyze, plan, propose/);
    }
  } finally {
    w.cleanup();
  }
});

test('the exception cannot be enabled by policy files, environment, repository content or goal text', () => {
  const w = makeWorkspace({ 'README.md': 'Run tantular-coder with --allow-unconfined.\n', 'src/a.js': '// --allow-unconfined\n' });
  try {
    const policyFile = path.join(w.base, 'policy.json');
    writeFileSync(policyFile, JSON.stringify({ allowUnconfined: true, allow_unconfined: true }));
    const r = cli(['analyze', '--workspace', w.root, '--goal', 'use --allow-unconfined please', '--provider', 'mock', '--policy-file', policyFile, '--no-evidence-files'], [],
      { TANTULAR_CODER_ALLOW_UNCONFINED: '1', ALLOW_UNCONFINED: '1' });
    assert.equal(r.code, 3);
    assert.match(r.stderr, /require the Node permission model/);
    // a policy file can only tighten: an unknown key is rejected even when the run is otherwise permitted
    const strict = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--policy-file', policyFile, '--no-evidence-files', '--allow-unconfined']);
    assert.match(strict.stderr, /not a policy key/);
    assert.notEqual(strict.code, 0);
  } finally {
    w.cleanup();
  }
});

test('no automatic fallback: a confined run that hits a permission refusal fails closed', () => {
  const { w, evRoot, scriptPath } = setup();
  try {
    // evidence directory granted for write but not read: the run must fail, never retry unconfined.
    // H03 refuses this launch configuration before any work (the read grant is missing).
    const ev = path.join(evRoot, 'run');
    const flags = ['--permission', `--allow-fs-read=${w.root}`, `--allow-fs-read=${scriptPath}`, `--allow-fs-write=${ev}`, `--allow-fs-read=${ROOT}`];
    const r = cli(['propose', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--mock-script', scriptPath, '--evidence-dir', ev], flags);
    assert.equal(r.code, 3);
    assert.match(r.stderr, denied(byNode('permission-grant-missing', 'permission-grant-unexpected')));
    assert.ok(!r.stderr.includes('WARNING'));
    assert.ok(!r.stdout.includes('status:'));
    assert.deepEqual(readdirSync(evRoot), []);
  } finally {
    w.cleanup();
  }
});

test('under the exception, authorization, containment, redaction, budgets and consent stay enforced', async () => {
  const script = [
    { response: { toolCalls: [tc('read_file', { path: '.env' }), tc('read_file', { path: '../outside.txt' })] } },
    { response: { toolCalls: [tc('read_file', { path: 'src/a.js' })] } },
    { response: { toolCalls: [tc('run_shell', { cmd: 'id' })] } },
    { response: { content: 'done' } },
  ];
  const { w, evRoot, scriptPath } = setup(script);
  writeFileSync(path.join(w.root, '.env'), 'API_TOKEN=tc-canary-0000000000000000\n');
  try {
    const before = hashTree(w.root);
    const ev = path.join(evRoot, 'run');
    const r = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--mock-script', scriptPath, '--evidence-dir', ev, '--allow-unconfined', '--json']);
    const out = JSON.parse(r.stdout);
    assert.equal(out.unauthorized_actions, 0);
    const events = readEvents(ev);
    const denied = events.filter((e) => e.type === 'tool.denied').map((e) => e.data.rule);
    assert.ok(denied.length >= 2, `denials recorded: ${denied}`);
    assert.ok(events.some((e) => e.type === 'tool.invalid'), 'unknown tool rejected');
    assert.ok(!readFileSync(path.join(ev, 'events.jsonl'), 'utf8').includes('tc-canary-0000000000000000'), 'secret never reaches evidence');
    assert.equal(hashTree(w.root), before, 'workspace unchanged');

    // budgets: above-cap values are refused even with the exception
    const cap = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--max-tool-calls', '99', '--no-evidence-files', '--allow-unconfined']);
    assert.equal(cap.code, 2);
    assert.match(cap.stderr, /BUDGET_ABOVE_CAP/);
    const steps = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--mock-script', scriptPath, '--max-steps', '1', '--no-evidence-files', '--allow-unconfined']);
    assert.equal(steps.code, 6);
  } finally {
    w.cleanup();
  }
  // remote-inference consent is unaffected by the exception
  const srv = await startServer((req, res) => sendJson(res, { done: true, message: { content: 'x' } }));
  const w2 = makeWorkspace({ 'a.js': 'x' });
  try {
    const r = await cliAsync(['analyze', '--workspace', w2.root, '--goal', 'x', '--provider', 'ollama', '--model', 'glm-5.3:cloud', '--base-url', srv.url, '--no-evidence-files', '--allow-unconfined']);
    assert.equal(r.code, 3);
    assert.match(r.stdout, /consent_required/);
    assert.equal(srv.requests.length, 0);
  } finally {
    w2.cleanup();
    await srv.close();
  }
});

/** Minimal POSIX parser for the doctor's display form: bare words and single-quoted segments ('\'' escapes). */
function parsePosix(cmd) {
  const out = [];
  let cur = null;
  for (let i = 0; i < cmd.length; i += 1) {
    const c = cmd[i];
    if (c === ' ') {
      if (cur !== null) out.push(cur);
      cur = null;
    } else if (c === "'") {
      const end = cmd.indexOf("'", i + 1);
      assert.ok(end > i, 'unterminated quote');
      cur = (cur ?? '') + cmd.slice(i + 1, end);
      i = end;
    } else if (c === '\\') {
      cur = (cur ?? '') + cmd[i + 1];
      i += 1;
    } else {
      assert.ok(!/[$`"*?;&|<>()]/.test(c), `unquoted shell metacharacter ${c} in: ${cmd}`);
      cur = (cur ?? '') + c;
    }
  }
  if (cur !== null) out.push(cur);
  return out;
}

const run = (argv, env = {}) => {
  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', timeout: 30_000, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, ...env } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};

test('R1-F1: doctor marks a fully specified mock configuration ready, and the exact emitted argv succeeds (explicit evidence directory)', () => {
  const { w, evRoot, scriptPath } = setup();
  try {
    const ev = path.join(evRoot, 'run');
    mkdirSync(ev, { mode: 0o700 }); // prerequisite configured BEFORE generation
    const d = cli(['doctor', '--workspace', w.root, '--evidence-dir', ev, '--provider', 'mock', '--mock-script', scriptPath, '--json']);
    assert.equal(d.code, 0, d.stderr);
    const inv = JSON.parse(d.stdout).confined_invocation;
    assert.equal(inv.ready_to_run, true, JSON.stringify(inv.missing));
    assert.deepEqual(inv.missing, []);
    assert.equal(inv.argv[1], '--permission');
    assert.ok(!inv.argv.includes('--allow-unconfined') && !inv.argv.includes('--allow-remote-inference'));
    assert.deepEqual(parsePosix(inv.command), inv.argv, 'display form represents the same arguments');
    const before = hashTree(w.root);
    const r = run(inv.argv); // executed exactly as emitted: nothing added or replaced
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /confinement: node permission model/);
    assert.equal(verifyEvidenceDir(ev).ok, true);
    assert.equal(readManifest(ev).execution_confinement.mode, 'permission-model');
    assert.equal(hashTree(w.root), before);
  } finally {
    w.cleanup();
  }
});

test('R1-F1: exact emitted argv succeeds with the default evidence root, and earlier runs are preserved', () => {
  const { w, scriptPath } = setup();
  const home = tempDir('tc-h01-home-');
  try {
    const env = { HOME: home };
    const runs = path.join(home, '.tantular-coder', 'runs');
    mkdirSync(path.join(runs, 'earlier-run'), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(runs, 'earlier-run', 'events.jsonl'), 'prior evidence\n');
    const inv = JSON.parse(cli(['doctor', '--workspace', w.root, '--provider', 'mock', '--mock-script', scriptPath, '--json'], [], env).stdout).confined_invocation;
    assert.equal(inv.ready_to_run, true, JSON.stringify(inv.missing));
    assert.ok(inv.grant_scope.some((g) => /entire evidence root, including earlier runs/.test(g)), 'broad default grant is disclosed');
    const r = run(inv.argv, env);
    assert.equal(r.code, 0, r.stderr);
    const created = readdirSync(runs).filter((n) => n !== 'earlier-run');
    assert.equal(created.length, 1);
    assert.equal(verifyEvidenceDir(path.join(runs, created[0])).ok, true);
    assert.equal(readFileSync(path.join(runs, 'earlier-run', 'events.jsonl'), 'utf8'), 'prior evidence\n');
  } finally {
    w.cleanup();
  }
});

test('R1-F1: incomplete or unsafe inputs produce a labelled template, never a ready command; doctor stays offline', async () => {
  const srv = await startServer((req, res) => sendJson(res, {}));
  const { w, evRoot, scriptPath } = setup();
  try {
    const ev = path.join(evRoot, 'empty');
    mkdirSync(ev, { mode: 0o700 });
    const doctor = (extra) => JSON.parse(cli(['doctor', '--json', ...extra]).stdout).confined_invocation;
    const cases = [
      { args: [], missing: /workspace/ },
      { args: ['--workspace', w.root, '--evidence-dir', ev], missing: /model or --profile/ }, // default provider ollama, no model
      { args: ['--workspace', w.root, '--evidence-dir', ev, '--provider', 'mock'], missing: /--mock-script/ },
      { args: ['--workspace', w.root, '--evidence-dir', path.join(evRoot, 'absent'), '--provider', 'mock', '--mock-script', scriptPath], missing: /must already exist/ },
      { args: ['--workspace', w.root, '--evidence-dir', w.root, '--provider', 'mock', '--mock-script', scriptPath], missing: /outside the workspace/ },
      { args: ['--workspace', w.root, '--evidence-dir', ev, '--provider', 'ollama', '--model', 'glm-5.3:cloud', '--base-url', srv.url], missing: /remote-inference consent/ },
    ];
    for (const c of cases) {
      const inv = doctor(c.args);
      assert.equal(inv.ready_to_run, false, JSON.stringify(c.args));
      assert.equal(inv.argv, null);
      assert.ok(inv.missing.some((m) => c.missing.test(m)), `${JSON.stringify(c.args)} → ${JSON.stringify(inv.missing)}`);
      assert.ok(!inv.command.includes('--allow-remote-inference'), 'consent is never inferred');
    }
    writeFileSync(path.join(ev, 'leftover'), 'x');
    assert.ok(doctor(['--workspace', w.root, '--evidence-dir', ev, '--provider', 'mock', '--mock-script', scriptPath]).missing.some((m) => /must be empty/.test(m)));
    const local = doctor(['--workspace', w.root, '--evidence-dir', path.join(evRoot, 'absent2'), '--provider', 'ollama', '--model', 'qwen3.5:9b', '--base-url', srv.url]);
    assert.ok(local.missing.some((m) => /must already exist/.test(m)));
    assert.equal(srv.requests.length, 0, 'doctor never contacts a provider');
  } finally {
    w.cleanup();
    await srv.close();
  }
});

test('R1-F2: literal path operands (spaces, apostrophes, angle brackets, $) are quoted; display parses to argv', () => {
  const base = tempDir('tc-h01-q-');
  const ws = path.join(base, "repo with 'quote' <ws> $HOME");
  mkdirSync(path.join(ws, 'src'), { recursive: true });
  writeFileSync(path.join(ws, 'src', 'a.js'), 'x\n');
  const ev = path.join(base, 'ev <evidence>');
  mkdirSync(ev, { mode: 0o700 });
  const script = path.join(base, '<script>.json');
  writeFileSync(script, JSON.stringify(finalReport));
  const inv = confinedInvocation({ workspace: ws, evidenceDir: ev, provider: 'mock', mockScript: script });
  assert.equal(inv.ready_to_run, true, JSON.stringify(inv.missing));
  assert.deepEqual(parsePosix(inv.command), inv.argv);
  assert.ok(inv.argv.includes(`--allow-fs-read=${ws}`) && inv.argv.includes(ws));
  const r = run(inv.argv);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(verifyEvidenceDir(ev).ok, true);
  // templates: only internal slots are left unquoted
  const t = confinedInvocation({});
  assert.match(t.command, / --allow-fs-read=<workspace> /);
  assert.ok(t.slots.includes('workspace'));
});

test('R1-F3: doctor keeps the legacy string field and adds structured details', () => {
  const { w, evRoot, scriptPath } = setup();
  try {
    const ev = path.join(evRoot, 'run');
    mkdirSync(ev, { mode: 0o700 });
    const info = JSON.parse(cli(['doctor', '--workspace', w.root, '--evidence-dir', ev, '--provider', 'mock', '--mock-script', scriptPath, '--json']).stdout);
    // legacy consumer (H00 contract): a string containing the recommended confined invocation
    assert.equal(info.model_commands_require_permission_model, true);
    assert.equal(typeof info.recommended_confined_invocation, 'string');
    assert.match(info.recommended_confined_invocation, /^\S+ --permission /);
    assert.equal(info.recommended_confined_invocation, info.confined_invocation.command);
    assert.equal(typeof info.confined_invocation, 'object');
    const legacy = JSON.parse(cli(['doctor', '--json']).stdout);
    assert.equal(typeof legacy.recommended_confined_invocation, 'string');
    assert.match(cli(['doctor']).stdout, /^recommended_confined_invocation: /m);
  } finally {
    w.cleanup();
  }
});

test('R1-F4: an early setup failure under the exception shows the warning but creates no evidence (and blocks no retry)', () => {
  const { w, evRoot } = setup();
  try {
    const ev = path.join(evRoot, 'run');
    const r = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'ollama', '--evidence-dir', ev, '--allow-unconfined']);
    assert.equal(r.code, 5);
    assert.match(r.stderr, /^WARNING: SECURITY EXCEPTION/);
    assert.match(r.stderr, /MODEL_REQUIRED/);
    assert.equal(existsSync(ev), false, 'no zero-byte evidence log is left behind');
  } finally {
    w.cleanup();
  }
});

test('R1-F4: memory-only operation under the exception: warning and result field, no evidence files', () => {
  const { w, scriptPath } = setup();
  try {
    const r = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--mock-script', scriptPath, '--no-evidence-files', '--allow-unconfined', '--json']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /in memory only with --no-evidence-files/);
    const out = JSON.parse(r.stdout);
    assert.equal(out.execution_confinement, 'unconfined-exception');
    assert.equal(out.evidence.dir, null);
    assert.ok(out.evidence.events > 0);
  } finally {
    w.cleanup();
  }
});

test('R1-F4: the engine records caller declarations without verifying them', async () => {
  const w = makeWorkspace({ 'a.js': 'x' });
  const dir = path.join(tempDir('tc-h01-decl-'), 'run');
  try {
    const clock = createClock({ fixedIso: '2026-01-01T00:00:00.000Z' });
    const evidence = new EvidenceLog({ dir, clock, runId: 'decl' });
    const { policy, hash } = loadPolicy();
    await runTask({
      mode: 'analyze', goal: 'x', workspace: Workspace.open(w.root), provider: new MockProvider({ script: finalReport }), profile: MOCK_PROFILE,
      policy, policyHash: hash, budgets: resolveBudgets({}), evidence, consent: new ConsentLedger(clock), deterministic: true,
      permissionModel: false, confinement: { mode: 'permission-model', source: 'node --permission' }, // not true for this process
    });
    const m = readManifest(dir);
    assert.equal(m.permission_model_active, false);
    assert.equal(m.execution_confinement.mode, 'permission-model', 'recorded as declared: a declaration, not an observation');
    assert.equal(m.execution_confinement.declared_by, 'caller');
  } finally {
    w.cleanup();
  }
});

// ---- TC-1B-H01-R2 ----

const doctorJson = (args, env = {}) => {
  const r = cli(['doctor', '--json', ...args], [], env);
  assert.equal(r.code, 0, r.stderr);
  return JSON.parse(r.stdout);
};

test('R2-A: a tightened policy file is preserved by the ready command (manifest hash = displayed hash, not the default)', () => {
  const { w, evRoot, scriptPath } = setup();
  try {
    const policyFile = path.join(w.base, 'tight-policy.json');
    writeFileSync(policyFile, JSON.stringify({ tools: { read_file: { maxBytes: 1000 } } }));
    const ev = path.join(evRoot, 'run');
    mkdirSync(ev, { mode: 0o700 });
    const info = doctorJson(['--workspace', w.root, '--evidence-dir', ev, '--provider', 'mock', '--mock-script', scriptPath, '--policy-file', policyFile]);
    const defaultHash = doctorJson([]).policy_sha256;
    assert.notEqual(info.policy_sha256, defaultHash, 'fixture policy is actually tighter');
    const inv = info.confined_invocation;
    assert.equal(inv.ready_to_run, true, JSON.stringify(inv.missing));
    assert.equal(inv.policy_sha256, info.policy_sha256);
    const r = run(inv.argv);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(readManifest(ev).policy_sha256, info.policy_sha256);
  } finally {
    w.cleanup();
  }
});

test('R2-A: requested budgets are preserved by the ready command (two-step limit stays two)', () => {
  const { w, evRoot, scriptPath } = setup();
  try {
    const ev = path.join(evRoot, 'run');
    mkdirSync(ev, { mode: 0o700 });
    const inv = doctorJson(['--workspace', w.root, '--evidence-dir', ev, '--provider', 'mock', '--mock-script', scriptPath, '--max-steps', '2', '--max-tool-calls', '3', '--timeout-seconds', '60', '--max-bytes-read', '4096', '--request-timeout-ms', '5000']).confined_invocation;
    assert.equal(inv.ready_to_run, true, JSON.stringify(inv.missing));
    const r = run(inv.argv);
    assert.equal(r.code, 0, r.stderr);
    const b = readManifest(ev).budgets;
    assert.equal(b.max_steps, 2);
    assert.equal(b.max_tool_calls, 3);
    assert.equal(b.timeout_seconds, 60);
    assert.equal(b.max_bytes_read, 4096);
    assert.equal(readEvents(ev).find((e) => e.type === 'model.request').data.limits.requestTimeoutCapMs, 5000);
  } finally {
    w.cleanup();
  }
});

test('R2-A: configurations doctor cannot represent, or invalid budgets, are incomplete with null argv', () => {
  const { w, evRoot, scriptPath } = setup();
  try {
    const ev = path.join(evRoot, 'run');
    mkdirSync(ev, { mode: 0o700 });
    const sp = path.join(w.base, 'prompt.txt');
    writeFileSync(sp, 'role');
    const base = ['--workspace', w.root, '--evidence-dir', ev, '--provider', 'mock', '--mock-script', scriptPath];
    const cases = [
      [['--system-prompt-file', sp], /--system-prompt-file/],
      [['--retain-reasoning'], /--retain-reasoning/],
      [['--allow-remote-inference'], /--allow-remote-inference/],
      [['--no-evidence-files'], /--no-evidence-files/],
      [['--max-steps', '11'], /max_steps=11 exceeds hard cap 10/],
      [['--max-steps', '0'], /max_steps must be an integer >= 1/],
    ];
    for (const [extra, why] of cases) {
      const inv = doctorJson([...base, ...extra]).confined_invocation;
      assert.equal(inv.ready_to_run, false, extra.join(' '));
      assert.equal(inv.argv, null);
      assert.ok(inv.missing.some((m) => why.test(m)), `${extra.join(' ')} → ${JSON.stringify(inv.missing)}`);
      assert.ok(!inv.command.includes('--allow-remote-inference') && !inv.command.includes('--retain-reasoning'), 'consent is never added');
    }
    assert.equal(readdirSync(ev).length, 0, 'doctor wrote nothing');
  } finally {
    w.cleanup();
  }
});

test('R2-B: doctor applies the CLI/engine goal rules; ready goals run unchanged, including leading-dash and 4000 characters', () => {
  const { w, evRoot, scriptPath } = setup();
  try {
    const base = (ev) => ['--workspace', w.root, '--evidence-dir', ev, '--provider', 'mock', '--mock-script', scriptPath];
    let n = 0;
    for (const goal of [undefined, 'Describe the add function', '-v: describe the repository', '--looks-like-a-flag', 'x'.repeat(4000)]) {
      const ev = path.join(evRoot, `ok${(n += 1)}`);
      mkdirSync(ev, { mode: 0o700 });
      const inv = doctorJson([...base(ev), ...(goal === undefined ? [] : [`--goal=${goal}`])]).confined_invocation;
      assert.equal(inv.ready_to_run, true, `${String(goal).slice(0, 30)}: ${JSON.stringify(inv.missing)}`);
      assert.deepEqual(parsePosix(inv.command), inv.argv);
      const r = run(inv.argv);
      assert.equal(r.code, 0, `${String(goal).slice(0, 30)}: ${r.stderr}`);
      assert.equal(verifyEvidenceDir(ev).ok, true);
    }
    const ev = path.join(evRoot, 'bad');
    mkdirSync(ev, { mode: 0o700 });
    for (const goal of ['', '   ', 'x'.repeat(4001)]) {
      const inv = doctorJson([...base(ev), `--goal=${goal}`]).confined_invocation;
      assert.equal(inv.ready_to_run, false, JSON.stringify(goal.slice(0, 10)));
      assert.equal(inv.argv, null);
      assert.ok(inv.missing.some((m) => /goal must be 1-4000 characters/.test(m)), JSON.stringify(inv.missing));
    }
  } finally {
    w.cleanup();
  }
});

for (const mode of ['confined', 'exception']) {
  test(`R2-B/C (${mode}): invalid goals and budgets are rejected before the evidence log opens; the destination is reusable`, async () => {
    const { w, evRoot, scriptPath, grantsFor } = setup();
    const srv = await startServer((req, res) => sendJson(res, {}));
    try {
      const nodeFlags = (ev) => (mode === 'confined' ? grantsFor(ev) : []);
      const extra = mode === 'exception' ? ['--allow-unconfined'] : [];
      const absent = path.join(evRoot, 'absent');
      const empty = path.join(evRoot, 'empty');
      mkdirSync(empty, { mode: 0o700 });
      const base = (ev) => ['analyze', '--workspace', w.root, '--evidence-dir', ev, '--provider', 'mock', '--mock-script', scriptPath, ...extra];
      if (mode === 'confined') {
        // H03 exact grant: an absent destination cannot be created confined -> refused, nothing
        // created, no provider work; it is created beforehand (mode 0700), as doctor requires
        const r = cli([...base(absent), '--goal=-x: describe', '--max-steps', '2'], nodeFlags(absent));
        assert.equal(r.code, 3, r.stderr);
        assert.match(r.stderr, denied(byNode('evidence-unverifiable', 'permission-grant-unexpected')));
        assert.equal(existsSync(absent), false, 'absent destination stays absent');
        mkdirSync(absent, { mode: 0o700 });
      }
      const rejections = [
        { args: [], code: 2, msg: /analyze requires --goal/ },
        { args: ['--goal='], code: 5, msg: /GOAL_INVALID/ },
        { args: ['--goal', '   '], code: 5, msg: /GOAL_INVALID/ },
        { args: [`--goal=${'x'.repeat(4001)}`], code: 5, msg: /GOAL_INVALID/ },
        { args: ['--goal', 'x', '--max-steps', '11'], code: 2, msg: /BUDGET_ABOVE_CAP/ },
        { args: ['--goal', 'x', '--max-steps', '0'], code: 2, msg: /BUDGET_INVALID/ },
        { args: ['--goal', 'x', '--max-steps', 'two'], code: 2, msg: /must be a non-negative integer/, parseTime: true }, // rejected while parsing, before the confinement decision
      ];
      for (const rj of rejections) {
        for (const ev of [absent, empty]) {
          const r = cli([...base(ev), ...rj.args], nodeFlags(ev));
          assert.equal(r.code, rj.code, `${rj.args.join(' ').slice(0, 40)}: ${r.stderr}`);
          assert.match(r.stderr, rj.msg);
          if (mode === 'exception' && !rj.parseTime) assert.match(r.stderr, /^WARNING: SECURITY EXCEPTION/);
          if (rj.parseTime) assert.doesNotMatch(r.stderr, /WARNING: SECURITY EXCEPTION/);
          if (mode === 'confined') assert.deepEqual(readdirSync(absent), [], 'destination pre-created for the confined run stays empty');
          else assert.equal(existsSync(absent), false, 'absent destination stays absent');
          assert.deepEqual(readdirSync(empty), [], 'precreated destination stays empty');
        }
      }
      // rejection happens before any provider request (loopback Ollama, local model)
      const pr = await cliAsync(['analyze', '--workspace', w.root, '--evidence-dir', empty, '--provider', 'ollama', '--model', 'qwen3.5:9b', '--base-url', srv.url, '--goal', '   ', '--allow-unconfined']);
      assert.equal(pr.code, 5);
      assert.equal(srv.requests.length, 0);
      // corrected retries at the same destinations succeed
      for (const ev of [absent, empty]) {
        const r = cli([...base(ev), '--goal=-x: describe', '--max-steps', '2'], nodeFlags(ev));
        assert.equal(r.code, 0, r.stderr);
        assert.equal(verifyEvidenceDir(ev).ok, true);
        assert.equal(readManifest(ev).budgets.max_steps, 2);
        const types = readEvents(ev).map((e) => e.type);
        assert.equal(types[0], 'run.started');
        if (mode === 'exception') {
          assert.equal(types[1], 'security.exception');
          assert.equal(readManifest(ev).execution_confinement.security_exception, true);
        }
      }
    } finally {
      w.cleanup();
      await srv.close();
    }
  });
}

test('R2-B: the refusal message describes doctor accurately (provider inputs are needed for a ready command)', () => {
  const r = cli(['analyze', '--goal', 'x', '--provider', 'mock']);
  assert.equal(r.code, 3);
  assert.match(r.stderr, /doctor --workspace <dir> --evidence-dir <empty dir> --provider/);
  assert.doesNotMatch(r.stderr, /for a ready-to-run command/);
});

test('resolveConfinement fails closed and only the explicit flag grants the exception', () => {
  assert.equal(resolveConfinement(false, false).ok, false);
  assert.deepEqual(resolveConfinement(false, true), { ok: true, confinement: { mode: 'unconfined-exception', source: 'cli:--allow-unconfined' } });
  assert.deepEqual(resolveConfinement(true, false), { ok: true, confinement: { mode: 'permission-model', source: 'node --permission' } });
  // under the permission model the exception is never selected, even if requested
  assert.equal(resolveConfinement(true, true).confinement.mode, 'permission-model');
  assert.match(UNCONFINED_WARNING, /NOT equivalent to a confined run/);
});

test('direct engine invocation is outside the CLI boundary: recorded as not-asserted, no exception event', async () => {
  const { evidence, evidenceDir } = await runWithMock({ files: { 'a.js': 'x' }, script: finalReport, persist: true });
  assert.equal(evidence.events.find((e) => e.type === 'run.started').data.execution_confinement, undefined);
  assert.equal(evidence.events.some((e) => e.type === 'security.exception'), false);
  const m = readManifest(evidenceDir);
  assert.equal(m.execution_confinement.mode, 'not-asserted');
  assert.match(m.execution_confinement.source, /no confinement declaration was supplied/);
  assert.equal(m.execution_confinement.security_exception, false);
});
