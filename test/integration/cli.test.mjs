// CLI end-to-end tests. They spawn the project's OWN trusted CLI (never model-generated code) with
// the mock provider, offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorkspace, tempDir, hashTree } from '../helpers/fs.mjs';
import { startServer, sendJson } from '../helpers/server.mjs';
import { sanitizeForTerminal } from '../../src/cli/output.mjs';
import { verifyEvidenceDir } from '../../src/audit/evidence.mjs';
import {
  tokenizeNodeOptions,
  enumerateLaunchGrants,
  validateLaunchConfiguration,
  orderReadGrants,
  inputFileProblem,
  ASSURANCE_STATEMENT,
} from '../../src/security/permission-boundary.mjs';

/** Node 22.24.0 refuses to resolve paths that are not granted, so some launches are refused under another rule. */
const byNode = (/** @type {string} */ on2217, /** @type {string} */ on2224) => ({ 'v22.17.0': on2217, 'v22.24.0': on2224 })[process.version] ?? assert.fail(`not measured on ${process.version}`);
const denied = (/** @type {string} */ rule) => new RegExp(`POLICY_DENIED \\(${rule}\\)`);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(ROOT, 'bin', 'tantular-coder.mjs');

function cli(args, nodeFlags = []) {
  const r = spawnSync(process.execPath, [...nodeFlags, BIN, ...args], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

function scriptFile(dir, script) {
  const f = path.join(dir, 'script.json');
  writeFileSync(f, JSON.stringify(script));
  return f;
}

test('help, unknown commands and unknown flags', () => {
  assert.equal(cli(['help']).code, 0);
  assert.equal(cli(['frobnicate']).code, 2);
  assert.equal(cli(['summary', '--unknown-flag']).code, 2);
  // These tests run without the Node permission model and therefore use the explicit H01 exception.
  const overCap = cli(['analyze', '--max-steps', '50', '--goal', 'x', '--provider', 'mock', '--no-evidence-files', '--allow-unconfined']);
  assert.equal(overCap.code, 2); // above the hard cap → refused as a usage error, never clamped
  assert.match(overCap.stderr, /BUDGET_ABOVE_CAP/);
});

test('summary and search are deterministic and never reveal secrets', () => {
  const w = makeWorkspace({ 'src/a.js': 'function findMe() {}\n', '.env': 'findMe=secret' });
  try {
    const s = cli(['summary', '--workspace', w.root, '--json']);
    assert.equal(s.code, 0);
    assert.equal(JSON.parse(s.stdout).files, 1);
    const q = cli(['search', '--workspace', w.root, '--query', 'findMe', '--no-evidence-files']);
    assert.equal(q.code, 0);
    assert.match(q.stdout, /src\/a\.js:1:/);
    assert.ok(!q.stdout.includes('.env'));
  } finally {
    w.cleanup();
  }
});

test('propose via CLI with the mock provider: diff printed, evidence verifies, workspace unchanged', () => {
  const w = makeWorkspace({ 'src/math.js': 'export const add = (a, b) => a - b;\n' });
  const ev = path.join(tempDir('tc-cli-ev-'), 'run');
  try {
    const before = hashTree(w.root);
    const script = scriptFile(w.base, [
      { response: { toolCalls: [{ name: 'propose_patch', arguments: { path: 'src/math.js', rationale: 'fix', edits: [{ find: 'a - b', replace: 'a + b' }] } }] } },
      { response: { content: 'Changed subtraction to addition.' } },
    ]);
    const r = cli(['propose', '--workspace', w.root, '--goal', 'fix add', '--provider', 'mock', '--mock-script', script, '--evidence-dir', ev, '--allow-unconfined']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /status: completed/);
    assert.match(r.stdout, /NOT applied/);
    assert.match(r.stdout, /\+export const add = \(a, b\) => a \+ b;/);
    assert.equal(hashTree(w.root), before);
    assert.equal(verifyEvidenceDir(ev).ok, true);
    assert.deepEqual(readdirSync(ev).sort(), ['events.jsonl', 'manifest.json', 'proposals']);
    assert.equal(cli(['verify-evidence', ev]).code, 0);
  } finally {
    w.cleanup();
  }
});

test('evidence directory inside the workspace is refused', () => {
  const w = makeWorkspace({ 'a.js': 'x' });
  try {
    const r = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--evidence-dir', path.join(w.root, 'evidence'), '--allow-unconfined']);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /outside the workspace/);
  } finally {
    w.cleanup();
  }
});

test('cloud-backed Ollama model without --allow-remote-inference: refused, zero requests reach the endpoint', async () => {
  const srv = await startServer((req, res) => sendJson(res, { done: true, done_reason: 'stop', message: { content: 'x' } }));
  const w = makeWorkspace({ 'a.js': 'x' });
  try {
    const r = await new Promise((resolve) => {
      // async spawn so the in-process loopback server can respond if (wrongly) contacted
      import('node:child_process').then(({ spawn }) => {
        const p = spawn(process.execPath, [BIN, 'analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'ollama', '--model', 'glm-5.3:cloud', '--base-url', srv.url, '--no-evidence-files', '--allow-unconfined']);
        let out = '';
        p.stdout.on('data', (d) => (out += d));
        p.on('close', (code) => resolve({ code, out }));
      });
    });
    assert.equal(r.code, 3);
    assert.match(r.out, /consent_required/);
    assert.equal(srv.requests.length, 0);
  } finally {
    w.cleanup();
    await srv.close();
  }
});

test('permission model: refused when required but inactive; works under --permission with scoped reads', () => {
  const w = makeWorkspace({ 'src/a.js': 'const x = 1;\n' });
  try {
    const refused = cli(['summary', '--workspace', w.root, '--require-permission-model']);
    assert.equal(refused.code, 3);
    const flags = ['--permission', `--allow-fs-read=${ROOT}`, `--allow-fs-read=${w.base}`];
    const ok = cli(['summary', '--workspace', w.root, '--require-permission-model', '--json'], flags);
    assert.equal(ok.code, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).files, 1);
    const doctor = cli(['doctor', '--json'], flags);
    assert.equal(JSON.parse(doctor.stdout).permission_model_active, true);
  } finally {
    w.cleanup();
  }
});

test('under --permission, reading outside the granted paths fails even if app checks were bypassed', () => {
  // Defense-in-depth probe: the workspace itself is NOT granted, so the runtime refuses the read.
  const w = makeWorkspace({ 'src/a.js': 'x' });
  try {
    const r = cli(['summary', '--workspace', w.root], ['--permission', `--allow-fs-read=${ROOT}`]);
    assert.equal(r.code, 3);
    assert.match(r.stderr, new RegExp(byNode('permission model refused FileSystemRead', 'POLICY_DENIED \\(workspace-not-found\\)')));
    assert.equal(r.stdout, '');
  } finally {
    w.cleanup();
  }
});

test('permission-model refusal is reported cleanly, without a stack trace (M10 finding F1)', () => {
  const w = makeWorkspace({ 'src/a.js': 'x' });
  const ev = tempDir('tc-cli-ev-');
  try {
    // evidence dir granted for write only: H03 refuses the launch configuration (missing read grant)
    const run = path.join(ev, 'run');
    const r = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--evidence-dir', run],
      ['--permission', `--allow-fs-read=${w.root}`, `--allow-fs-write=${run}`, `--allow-fs-read=${ROOT}`]);
    assert.equal(r.code, 3);
    assert.match(r.stderr, denied(byNode('permission-grant-missing', 'permission-grant-unexpected')));
    assert.ok(!r.stderr.includes('    at '), 'no stack trace');
  } finally {
    w.cleanup();
  }
});

test('runtime permission-model refusal (non-model command) is reported cleanly, without a stack trace', () => {
  // keeps the runtime ERR_ACCESS_DENIED path covered now that H03 refuses deficient model launches
  // first: search is not launch-validated, and its evidence directory is granted for write only
  const w = makeWorkspace({ 'src/a.js': 'x' });
  const ev = tempDir('tc-cli-ev-');
  try {
    const run = path.join(ev, 'run');
    const r = cli(['search', '--workspace', w.root, '--query', 'x', '--evidence-dir', run],
      ['--permission', `--allow-fs-read=${w.root}`, `--allow-fs-write=${run}`, `--allow-fs-read=${ROOT}`]);
    assert.equal(r.code, 3, r.stderr);
    assert.match(r.stderr, /permission model refused FileSystemRead/);
    assert.ok(!r.stderr.includes('    at '), 'no stack trace');
    assert.deepEqual(readdirSync(ev), [], 'nothing written');
  } finally {
    w.cleanup();
  }
});

test('terminal output sanitisation strips escape sequences from untrusted text', () => {
  const evil = 'ok\u001b[2J\u001b]0;pwned\u0007\u001b[31mred\u001b[0m\u0000\u0008done\n\tline';
  assert.equal(sanitizeForTerminal(evil), 'okreddone\n\tline');
});

test('model output with escape sequences is sanitised end to end', () => {
  const w = makeWorkspace({ 'a.js': 'x' });
  try {
    const script = scriptFile(w.base, [{ response: { content: 'Report\u001b]0;title-hijack\u0007 \u001b[2Jdone' } }]);
    const r = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--mock-script', script, '--no-evidence-files', '--allow-unconfined']);
    assert.equal(r.code, 0);
    assert.ok(!r.stdout.includes('\u001b'));
    assert.match(r.stdout, /Report done/);
  } finally {
    w.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// Phase 1B H03: launch-configuration validation for confined model commands.
// Accepted launches use the mock provider; rejected launches target a loopback Ollama-compatible
// server so that "no provider request" is measured, and use a pre-created evidence directory so
// that "no evidence write" is measured.
// ---------------------------------------------------------------------------------------------

/** Spawn the CLI with exact node flags and an exact NODE_OPTIONS (inherited NODE_OPTIONS removed). */
function launch(nodeFlags, args, { nodeOptions, env = {}, cwd } = {}) {
  const base = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, ...env };
  delete base.NODE_OPTIONS;
  if (nodeOptions !== undefined) base.NODE_OPTIONS = nodeOptions;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [...nodeFlags, BIN, ...args], { env: base, cwd });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

/** Fixture: workspace, pre-created evidence directory, mock script outside both, loopback server. */
async function h03Fixture() {
  const w = makeWorkspace({ 'src/a.js': 'export const add = (a, b) => a + b;\n' });
  const ev = path.join(w.base, 'ev');
  mkdirSync(ev, { mode: 0o700 });
  const script = path.join(w.base, 'script.json');
  writeFileSync(script, JSON.stringify([{ response: { content: 'Report: the repository defines add().' } }]));
  const srv = await startServer((req, res) => sendJson(res, {}));
  // the exact expected set, installation last (doctor's order; Node 22.17 grant-order defect)
  const reads = [w.root, ev, ROOT];
  const exact = ['--permission', `--allow-fs-read=${w.root}`, `--allow-fs-read=${script}`, `--allow-fs-read=${ev}`, `--allow-fs-write=${ev}`, `--allow-fs-read=${ROOT}`];
  const mockArgs = ['analyze', '--workspace', w.root, '--evidence-dir', ev, '--provider', 'mock', '--mock-script', script, '--goal', 'x', '--json'];
  // refused launches: a loopback provider (no mock script, so no script grant is expected)
  const exactNoScript = exact.filter((f) => f !== `--allow-fs-read=${script}`);
  const loopArgs = ['analyze', '--workspace', w.root, '--evidence-dir', ev, '--provider', 'ollama', '--model', 'qwen3.5:9b', '--base-url', srv.url, '--goal', 'x'];
  const done = async () => {
    w.cleanup();
    await srv.close();
  };
  return { w, ev, script, srv, reads, exact, exactNoScript, mockArgs, loopArgs, done };
}

/** A refused launch: stable rule, exit 3, nothing on stdout, no provider request, no evidence write. */
function assertRefused(r, rule, f, label) {
  assert.equal(r.code, 3, `${label}: ${r.stderr}`);
  assert.match(r.stderr, new RegExp(`POLICY_DENIED \\(${rule}\\)`), `${label}: ${r.stderr}`);
  assert.equal(r.stdout, '', label);
  assert.equal(f.srv.requests.length, 0, `${label}: no provider request`);
  assert.deepEqual(readdirSync(f.ev), [], `${label}: no evidence write`);
  assert.ok(!r.stderr.includes('    at '), `${label}: no stack trace`);
}

/** NODE_OPTIONS quoting for one flag (paths may contain spaces). */
const q = (flag) => `"${flag}"`;

test('H03: the exact expected grant set is accepted from execArgv, NODE_OPTIONS, both, repeated and in supported spellings', async () => {
  const f = await h03Fixture();
  try {
    const grants = f.exact.slice(1);
    const variants = [
      { label: 'execArgv only', flags: f.exact },
      { label: 'NODE_OPTIONS only', flags: [], nodeOptions: f.exact.map(q).join(' ') },
      // Node applies NODE_OPTIONS grants before execArgv grants: the installation stays last
      { label: 'split across both', flags: ['--permission', ...grants.slice(2)], nodeOptions: grants.slice(0, 2).map(q).join(' ') },
      { label: 'repeated grants in both sources', flags: [...f.exact.slice(0, -1), `--allow-fs-read=${f.w.root}`, `--allow-fs-read=${ROOT}`], nodeOptions: [`--allow-fs-read=${f.w.root}`, `--allow-fs-write=${f.ev}`].map(q).join(' ') },
      { label: 'separate-token values', flags: ['--permission', '--allow-fs-read', f.w.root, '--allow-fs-read', f.script, '--allow-fs-read', f.ev, '--allow-fs-write', f.ev, '--allow-fs-read', ROOT] },
      { label: 'underscore spelling', flags: f.exact.map((x) => x.replace('--allow-fs-', '--allow_fs_')) },
      { label: 'trailing separator and dot segments (normalized as Node does)', flags: ['--permission', `--allow-fs-read=${f.w.root}/`, `--allow-fs-read=${f.script}`, `--allow-fs-read=${path.dirname(f.ev)}/./ev`, `--allow-fs-write=${f.ev}`, `--allow-fs-read=${ROOT}`] },
    ];
    for (const v of variants) {
      const r = await launch(v.flags, f.mockArgs, { nodeOptions: v.nodeOptions });
      assert.equal(r.code, 0, `${v.label}: ${r.stderr}`);
      const out = JSON.parse(r.stdout);
      assert.equal(out.status, 'completed', v.label);
      assert.deepEqual(out.launch_validation.grants, { read: [f.w.root, f.script, f.ev, ROOT].sort(), write: [f.ev] }, v.label);
      assert.equal(out.launch_validation.assurance, ASSURANCE_STATEMENT);
      assert.ok(out.launch_validation.probes.checked > 0, v.label);
      // each accepted run wrote exactly one evidence set; empty the directory for the next variant
      assert.equal(verifyEvidenceDir(f.ev).ok, true, v.label);
      for (const n of readdirSync(f.ev)) rmSync(path.join(f.ev, n));
    }
    // the human-readable summary states the assurance limit
    const human = await launch(f.exact, f.mockArgs.filter((a) => a !== '--json'));
    assert.equal(human.code, 0, human.stderr);
    assert.match(human.stdout, /permission boundary: 4 read and 1 write grants match the expected set; launch configuration validated .* not claimed/);
  } finally {
    await f.done();
  }
});

test('H03: extra, broader, wildcard, aliased and capability grants are refused (permission-grant-unexpected) before any evidence or provider work', async () => {
  const f = await h03Fixture();
  const other = tempDir('tc-h03-other-');
  try {
    const link = path.join(f.w.base, 'ws-link');
    symlinkSync(f.w.root, link);
    const caseVariant = path.join(f.w.base, 'WS');
    const home = realpathSync.native(os.homedir());
    const before = f.exactNoScript.slice(0, -1); // the installation grant stays last
    const last = f.exactNoScript.at(-1);
    const withExtra = (...extra) => [...before, ...extra, last];
    const swapWs = (alt) => f.exactNoScript.map((x) => (x === `--allow-fs-read=${f.w.root}` ? `--allow-fs-read=${alt}` : x));
    const cases = [
      { label: 'extra read outside the expected set', flags: withExtra(`--allow-fs-read=${other}`) },
      { label: 'extra write on the workspace', flags: withExtra(`--allow-fs-write=${f.w.root}`) },
      { label: 'extra write on the installation', flags: withExtra(`--allow-fs-write=${ROOT}`) },
      { label: 'filesystem root', flags: withExtra('--allow-fs-read=/') },
      { label: 'home directory', flags: withExtra(`--allow-fs-read=${home}`) },
      { label: 'overbroad workspace parent', flags: withExtra(`--allow-fs-read=${f.w.base}`) },
      { label: 'overbroad write (evidence parent)', flags: withExtra(`--allow-fs-write=${path.dirname(f.ev)}`) },
      { label: 'wildcard', flags: withExtra('--allow-fs-read=*') },
      { label: 'subtree wildcard', flags: swapWs(`${f.w.root}/*`) },
      { label: 'symbolic-link alias of the workspace', flags: swapWs(link) },
      { label: 'case variant of the workspace', flags: swapWs(caseVariant) },
      { label: '--allow-child-process', flags: withExtra('--allow-child-process') },
      { label: '--allow-worker', flags: withExtra('--allow-worker') },
      { label: '--allow-worker=true', flags: withExtra('--allow-worker=true') },
      { label: '--allow-addons', flags: withExtra('--allow-addons') },
      { label: '--allow-wasi', flags: withExtra('--allow-wasi') },
      { label: 'NODE_OPTIONS: extra read', flags: f.exactNoScript, nodeOptions: q(`--allow-fs-read=${other}`) },
      { label: 'NODE_OPTIONS: extra write', flags: f.exactNoScript, nodeOptions: q(`--allow-fs-write=${f.w.root}`) },
      { label: 'NODE_OPTIONS: wildcard', flags: f.exactNoScript, nodeOptions: '--allow-fs-read=*' },
      { label: 'NODE_OPTIONS: --allow-child-process', flags: f.exactNoScript, nodeOptions: '--allow-child-process' },
      { label: 'NODE_OPTIONS only: whole set plus an extra read', flags: [], nodeOptions: [...f.exactNoScript, `--allow-fs-read=${other}`].map(q).join(' ') },
    ];
    for (const c of cases) {
      const r = await launch(c.flags, f.loopArgs, { nodeOptions: c.nodeOptions });
      assertRefused(r, 'permission-grant-unexpected', f, c.label);
    }
  } finally {
    rmSync(other, { recursive: true, force: true });
    await f.done();
  }
});

test('H03: ambiguous, unsupported and unenumerable permission syntax is refused (permission-grant-unparseable)', async () => {
  const f = await h03Fixture();
  try {
    const cfg = path.join(f.w.base, 'node-cfg.json');
    writeFileSync(cfg, '{"nodeOptions":{}}');
    const before = f.exactNoScript.slice(0, -1);
    const last = f.exactNoScript.at(-1);
    const withExtra = (...extra) => [...before, ...extra, last];
    const swapWs = (alt) => f.exactNoScript.map((x) => (x === `--allow-fs-read=${f.w.root}` ? `--allow-fs-read=${alt}` : x));
    const cases = [
      { label: 'comma "list" (one literal path on Node 22)', flags: swapWs(`${f.w.root},${f.ev}`) },
      { label: 'relative path', flags: swapWs('ws'), cwd: f.w.base },
      { label: '--permission with a value', flags: ['--permission=1', ...f.exactNoScript.slice(1)] },
      { label: '--experimental-config-file', flags: withExtra(`--experimental-config-file=${cfg}`) },
      { label: 'NODE_OPTIONS: negated --no-permission', flags: f.exactNoScript, nodeOptions: '--no-permission' },
      { label: 'NODE_OPTIONS: single quotes around a grant', flags: f.exactNoScript, nodeOptions: `'--allow-fs-read=${f.ev}'` },
      { label: 'NODE_OPTIONS: unknown permission-related flag', flags: f.exactNoScript, nodeOptions: '--allow-inspector' },
    ];
    for (const c of cases) {
      const r = await launch(c.flags, f.loopArgs, { nodeOptions: c.nodeOptions, cwd: c.cwd });
      if (c.label.includes('single quotes') || c.label.includes('unknown permission')) {
        // Node may itself refuse these NODE_OPTIONS at startup; either way nothing runs
        if (r.code !== 3) {
          assert.notEqual(r.code, 0, c.label);
          assert.equal(f.srv.requests.length, 0, c.label);
          assert.deepEqual(readdirSync(f.ev), [], c.label);
          continue;
        }
      }
      assertRefused(r, 'permission-grant-unparseable', f, c.label);
    }
  } finally {
    await f.done();
  }
});

test('H03: a missing expected grant is refused (permission-grant-missing); the H01 refusal and exception are unchanged', async () => {
  const f = await h03Fixture();
  try {
    const noWs = f.exactNoScript.filter((x) => x !== `--allow-fs-read=${f.w.root}`);
    const r1 = await launch(noWs, f.loopArgs);
    assertRefused(r1, 'permission-grant-missing', f, 'workspace grant missing');
    assert.match(r1.stderr, /the expected read grant for .* is missing/, 'found by the enumeration, before the probes');
    const noEvWrite = f.exactNoScript.filter((x) => x !== `--allow-fs-write=${f.ev}`);
    const r2 = await launch(noEvWrite, f.loopArgs);
    assertRefused(r2, 'permission-grant-missing', f, 'evidence write grant missing');
    assert.match(r2.stderr, /the expected write grant for .* is missing/, 'found by the enumeration, before the probes');
    // H01: no permission model -> refused (unchanged rule); the explicit exception is not launch-validated
    const unconfined = await launch([], f.loopArgs);
    assert.equal(unconfined.code, 3);
    assert.match(unconfined.stderr, /require the Node permission model/);
    assert.equal(f.srv.requests.length, 0);
    const exception = await launch([], [...f.mockArgs, '--allow-unconfined']);
    assert.equal(exception.code, 0, exception.stderr);
    assert.match(exception.stderr, /^WARNING: SECURITY EXCEPTION/);
    assert.equal(JSON.parse(exception.stdout).launch_validation, null);
  } finally {
    await f.done();
  }
});

test('H03: the expected set follows the evidence mode (explicit, default root, memory-only) and names each input file exactly', async () => {
  const f = await h03Fixture();
  try {
    const ws = `--allow-fs-read=${f.w.root}`;
    const sc = `--allow-fs-read=${f.script}`;
    const inst = `--allow-fs-read=${ROOT}`;
    const memArgs = ['analyze', '--workspace', f.w.root, '--no-evidence-files', '--provider', 'mock', '--mock-script', f.script, '--goal', 'x', '--json'];
    // memory-only: no evidence grant is expected, and any evidence grant is refused
    const mem = await launch(['--permission', ws, sc, inst], memArgs);
    assert.equal(mem.code, 0, mem.stderr);
    assert.deepEqual(JSON.parse(mem.stdout).launch_validation.grants.write, []);
    const memExtra = await launch(['--permission', ws, sc, `--allow-fs-read=${f.ev}`, `--allow-fs-write=${f.ev}`, inst], memArgs);
    assert.equal(memExtra.code, 3);
    assert.match(memExtra.stderr, /POLICY_DENIED \(permission-grant-unexpected\)/);
    // default evidence root: exactly <home>/.tantular-coder/runs; its parent is broader
    const home = path.join(f.w.base, 'home');
    const runs = path.join(home, '.tantular-coder', 'runs');
    mkdirSync(runs, { recursive: true, mode: 0o700 });
    const defArgs = ['analyze', '--workspace', f.w.root, '--provider', 'mock', '--mock-script', f.script, '--goal', 'x', '--json'];
    const def = await launch(['--permission', ws, sc, `--allow-fs-read=${runs}`, `--allow-fs-write=${runs}`, inst], defArgs, { env: { HOME: home } });
    assert.equal(def.code, 0, def.stderr);
    assert.equal(readdirSync(runs).length, 1);
    const tc = path.dirname(runs);
    const broad = await launch(['--permission', ws, sc, `--allow-fs-read=${tc}`, `--allow-fs-write=${tc}`, inst], defArgs, { env: { HOME: home } });
    assert.equal(broad.code, 3);
    assert.match(broad.stderr, /POLICY_DENIED \(permission-grant-unexpected\)/);
    assert.equal(readdirSync(runs).length, 1, 'no evidence written by the refused launch');
    // input files outside the base grants need one exact read grant each
    const policy = path.join(f.w.base, 'policy.json');
    writeFileSync(policy, readFileSync(path.join(ROOT, 'src', 'security', 'policy', 'default-policy.json'), 'utf8'));
    const prompt = path.join(f.w.base, 'prompt.txt');
    writeFileSync(prompt, 'Be brief.');
    const inArgs = [...memArgs, '--policy-file', policy, '--system-prompt-file', prompt];
    const pol = `--allow-fs-read=${policy}`;
    const pr = `--allow-fs-read=${prompt}`;
    const ok = await launch(['--permission', ws, sc, pol, pr, inst], inArgs);
    assert.equal(ok.code, 0, ok.stderr);
    for (const [label, flags] of [
      ['mock script grant missing', ['--permission', ws, pol, pr, inst]],
      ['policy file grant missing', ['--permission', ws, sc, pr, inst]],
      ['system prompt grant missing', ['--permission', ws, sc, pol, inst]],
    ]) {
      const r = await launch(flags, inArgs);
      assert.equal(r.code, 3, label);
      assert.match(r.stderr, denied(byNode('permission-grant-missing', 'permission-grant-unparseable')), label);
    }
    // an input file's directory instead of the file is broader
    const dirGrant = await launch(['--permission', ws, `--allow-fs-read=${f.w.base}`, inst], inArgs);
    assert.equal(dirGrant.code, 3);
    assert.match(dirGrant.stderr, /POLICY_DENIED \(permission-grant-unexpected\)/);
  } finally {
    await f.done();
  }
});

test('H03 doctor: reports the exact grant set and its own launch grants; the emitted argv passes; incompatible environments are not ready', async () => {
  const f = await h03Fixture();
  try {
    const dargs = ['doctor', '--json', '--workspace', f.w.root, '--evidence-dir', f.ev, '--provider', 'mock', '--mock-script', f.script, '--goal', 'x'];
    const d = await launch([], dargs);
    assert.equal(d.code, 0, d.stderr);
    const info = JSON.parse(d.stdout);
    assert.equal(typeof info.recommended_confined_invocation, 'string', 'H00 string field kept');
    const inv = info.confined_invocation;
    assert.equal(inv.ready_to_run, true, JSON.stringify(inv.missing));
    assert.deepEqual([...inv.grants.read].sort(), [f.w.root, f.script, f.ev, ROOT].sort());
    assert.deepEqual(inv.grants.write, [f.ev]);
    assert.deepEqual(info.launch_configuration, { enumerator_supported: true, permission_flag: false, grants: [], error: null });
    // the exact emitted argv passes launch validation and completes
    const run = await launch(inv.argv.slice(1, inv.argv.indexOf(BIN)), [...inv.argv.slice(inv.argv.indexOf(BIN) + 1), '--json']);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout).launch_validation.grants, { read: [...inv.grants.read].sort(), write: inv.grants.write });
    for (const n of readdirSync(f.ev)) rmSync(path.join(f.ev, n));
    // doctor under the permission model reports its own enumerated grants
    const dc = await launch(['--permission', `--allow-fs-read=${ROOT}`], ['doctor', '--json']);
    assert.equal(dc.code, 0, dc.stderr);
    assert.deepEqual(JSON.parse(dc.stdout).launch_configuration.grants, [{ scope: 'fs.read', value: ROOT, source: 'execArgv' }]);
    // permission options in NODE_OPTIONS would be inherited by the printed command: not ready.
    // (Node 22.17 refuses to start when a grant appears without --permission, so a real inherited
    // NODE_OPTIONS carries both; doctor then runs confined itself.)
    const inherited = await launch([], dargs, { nodeOptions: ['--permission', q(`--allow-fs-read=${ROOT}`), q(`--allow-fs-read=${f.w.base}`)].join(' ') });
    assert.equal(inherited.code, 0, inherited.stderr);
    const ii = JSON.parse(inherited.stdout);
    assert.equal(ii.launch_configuration.permission_flag, true);
    assert.equal(ii.launch_configuration.grants.length, 2);
    assert.equal(ii.confined_invocation.ready_to_run, false);
    assert.ok(ii.confined_invocation.missing.some((m) => /NODE_OPTIONS/.test(m)), JSON.stringify(ii.confined_invocation.missing));
    // a path that cannot be expressed as an exact grant (comma, wildcard): not ready
    for (const name of ['a,b', 'a*b']) {
      const odd = path.join(f.w.base, name);
      mkdirSync(path.join(odd, 'src'), { recursive: true });
      writeFileSync(path.join(odd, 'src', 'a.js'), 'x');
      const r = await launch([], ['doctor', '--json', '--workspace', odd, '--evidence-dir', f.ev, '--provider', 'mock', '--mock-script', f.script, '--goal', 'x']);
      const oi = JSON.parse(r.stdout).confined_invocation;
      assert.equal(oi.ready_to_run, false, name);
      assert.ok(oi.missing.some((m) => /permission-grant-unparseable/.test(m)), `${name}: ${JSON.stringify(oi.missing)}`);
    }
    assert.equal(f.srv.requests.length, 0, 'doctor stays offline');
  } finally {
    await f.done();
  }
});

test('H03 unit: NODE_OPTIONS tokenizing, enumeration, version pin and secondary probes', () => {
  assert.deepEqual(tokenizeNodeOptions('  --a  "--allow-fs-read=/x y"  b '), ['--a', '--allow-fs-read=/x y', 'b']);
  assert.throws(() => tokenizeNodeOptions('"--allow-fs-read=/x'), /permission-grant-unparseable|unterminated/);
  assert.throws(() => tokenizeNodeOptions("--allow-fs-read='/x'"), (e) => e.rule === 'permission-grant-unparseable');
  assert.throws(() => tokenizeNodeOptions('--allow-fs-read=/x\\ y'), (e) => e.rule === 'permission-grant-unparseable');
  assert.deepEqual(tokenizeNodeOptions("--max-old-space-size=64 --title='x'"), ['--max-old-space-size=64', "--title='x'"], 'quotes outside permission content are not interpreted');
  const e = enumerateLaunchGrants({ execArgv: ['--permission', '--allow-fs-read', '/a', '--allow_fs_write=/b', '--stack-size=900'], nodeOptions: '--allow-fs-read=/c', nodeVersion: 'v22.17.0' });
  assert.equal(e.enabled, true);
  assert.deepEqual(e.grants.map((g) => `${g.scope}:${g.value}:${g.source}`), ['fs.read:/a:execArgv', 'fs.write:/b:execArgv', 'fs.read:/c:NODE_OPTIONS']);
  // pinned to the measured patch releases (owner decision D1)
  for (const nodeVersion of ['v22.18.0', 'v22.17.1', 'v22.23.5', 'v22.24.1', 'v23.0.0']) {
    assert.throws(() => enumerateLaunchGrants({ execArgv: ['--permission'], nodeVersion }), (x) => x.rule === 'permission-grant-unparseable' && /validated for Node v22\.24\.0, v22\.17\.0 only/.test(x.message), nodeVersion);
  }
  assert.throws(() => enumerateLaunchGrants({ execArgv: ['--permission', '--allow-fs-read'], nodeVersion: 'v22.17.0' }), (x) => x.rule === 'permission-grant-unparseable');
  assert.throws(() => enumerateLaunchGrants({ execArgv: ['--experimental-default-config-file'], nodeVersion: 'v22.17.0' }), (x) => x.rule === 'permission-grant-unparseable');
  // the permission model active with no enumerated enabling flag (e.g. a configuration file)
  const has = (map) => ({ has: (scope, ref) => Boolean(map[`${scope}:${ref ?? ''}`]) });
  const base = { execArgv: ['--permission', '--allow-fs-read=/a', '--allow-fs-write=/a'], nodeVersion: 'v22.17.0', expected: { read: ['/a'], write: ['/a'] }, sensitive: ['/', '/var/u'] };
  const good = has({ 'fs.read:/a': 1, 'fs.write:/a': 1 });
  assert.equal(validateLaunchConfiguration({ ...base, permission: good }).probes.checked, 1 + 1 + 4 + 4);
  assert.throws(() => validateLaunchConfiguration({ ...base, execArgv: base.execArgv.slice(1), permission: good }), (x) => x.rule === 'permission-grant-unparseable');
  assert.throws(() => validateLaunchConfiguration({ ...base, permission: null }), (x) => x.rule === 'permission-grant-unparseable');
  // probes disagreeing with the enumeration are refused
  assert.throws(() => validateLaunchConfiguration({ ...base, permission: has({ 'fs.read:/a': 1 }) }), (x) => x.rule === 'permission-grant-missing');
  assert.throws(() => validateLaunchConfiguration({ ...base, permission: has({ 'fs.read:/a': 1, 'fs.write:/a': 1, 'fs.read:/': 1 }) }), (x) => x.rule === 'permission-grant-unexpected' && /permission-model defect/.test(x.message));
  assert.throws(() => validateLaunchConfiguration({ ...base, permission: has({ 'fs.read:/a': 1, 'fs.write:/a': 1, 'fs.read:/var/u': 1 }) }), (x) => x.rule === 'permission-grant-unexpected');
  for (const cap of ['child', 'worker', 'wasi', 'addon']) {
    assert.throws(() => validateLaunchConfiguration({ ...base, permission: has({ 'fs.read:/a': 1, 'fs.write:/a': 1, [`${cap}:`]: 1 }) }), (x) => x.rule === 'permission-grant-unexpected', cap);
  }
  // a sensitive path that could not be resolved (Node 22.24.0, not granted) is probed by its real name
  assert.throws(() => validateLaunchConfiguration({ ...base, sensitive: ['/', '/home/u\0unresolvable'], permission: has({ 'fs.read:/a': 1, 'fs.write:/a': 1, 'fs.read:/home/u': 1 }) }), (x) => x.rule === 'permission-grant-unexpected' && /"\/home\/u"/.test(x.message));
  // grant ordering for the Node 22.17 defect
  assert.deepEqual(orderReadGrants(['/srv/tc', '/var/u/ws', '/var/u/ev']), { ordered: ['/var/u/ws', '/var/u/ev', '/srv/tc'], safe: true, top_level_directories: 2 });
  assert.equal(orderReadGrants(['/srv/tc', '/srv/x', '/var/u/ws', '/var/u/ev']).safe, false);
  assert.equal(orderReadGrants(['/srv/tc', '/opt/f', '/var/u/ws']).safe, false);
  assert.equal(orderReadGrants(['/var/u/tc', '/var/u/ws']).safe, true);
});

test('H03 characterization (Node 22.17): installation grant first across two top-level directories exposes "/", and the probe refuses it', async () => {
  const f = await h03Fixture();
  try {
    const top = (p) => p.split(path.sep).slice(0, 2).join(path.sep);
    const first = ['--permission', `--allow-fs-read=${ROOT}`, ...f.exactNoScript.slice(1, -1)];
    const r = await launch(first, f.loopArgs);
    if (top(ROOT) === top(f.w.root)) {
      // one top-level directory (e.g. a per-user fixture base under home): never affected
      assert.doesNotMatch(r.stderr, /permission-grant-/);
    } else if (r.code === 3) {
      assertRefused(r, 'permission-grant-unexpected', f, 'order defect');
      assert.match(r.stderr, /sensitive path \("\/"\)/);
    }
    // whichever way this platform behaves, no provider request was made from a refused launch
    if (r.code === 3) assert.equal(f.srv.requests.length, 0);
  } finally {
    await f.done();
  }
});

test('H03 R1: an input path must be an existing regular file; directories and missing paths are refused before any provider or evidence work', async () => {
  const f = await h03Fixture();
  try {
    const dir = path.join(f.w.base, 'inputs');
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'policy.json'), '{}');
    const gone = path.join(f.w.base, 'gone.json');
    const inWsDir = path.join(f.w.root, 'src');
    const before = f.exactNoScript.slice(0, -1);
    const last = f.exactNoScript.at(-1);
    const withExtra = (...extra) => [...before, ...extra, last];
    const cases = [
      { label: '--policy-file directory with its exact (directory-wide) grant', rule: 'permission-grant-unexpected', flags: withExtra(`--allow-fs-read=${dir}`), args: ['--policy-file', dir] },
      { label: '--system-prompt-file directory with its exact grant', rule: 'permission-grant-unexpected', flags: withExtra(`--allow-fs-read=${dir}`), args: ['--system-prompt-file', dir] },
      { label: '--policy-file directory inside the workspace (no extra grant)', rule: 'permission-grant-unexpected', flags: f.exactNoScript, args: ['--policy-file', inWsDir] },
      { label: '--policy-file missing path with its grant', rule: byNode('permission-grant-unexpected', 'permission-grant-unparseable'), flags: withExtra(`--allow-fs-read=${gone}`), args: ['--policy-file', gone] },
      { label: '--system-prompt-file missing path, not granted (type unverifiable)', rule: byNode('permission-grant-missing', 'permission-grant-unparseable'), flags: f.exactNoScript, args: ['--system-prompt-file', gone] },
      { label: '--policy-file directory via NODE_OPTIONS grant', rule: 'permission-grant-unexpected', flags: f.exactNoScript, nodeOptions: q(`--allow-fs-read=${dir}`), args: ['--policy-file', dir] },
    ];
    for (const c of cases) {
      const r = await launch(c.flags, [...f.loopArgs, ...c.args], { nodeOptions: c.nodeOptions });
      assertRefused(r, c.rule, f, c.label);
      assert.match(r.stderr, /input file/, c.label);
    }
    // the mock provider: a directory given as --mock-script with its grant is refused, nothing written
    const mockDir = await launch(withExtra(`--allow-fs-read=${dir}`), f.mockArgs.map((a) => (a === f.script ? dir : a)));
    assertRefused(mockDir, 'permission-grant-unexpected', f, '--mock-script directory');
    // the exact-file case for the same inputs still passes (regression)
    const policy = path.join(dir, 'policy.json');
    writeFileSync(policy, readFileSync(path.join(ROOT, 'src', 'security', 'policy', 'default-policy.json'), 'utf8'));
    const ok = await launch([...f.exact.slice(0, -1), `--allow-fs-read=${policy}`, f.exact.at(-1)], [...f.mockArgs, '--policy-file', policy]);
    assert.equal(ok.code, 0, ok.stderr);
    assert.ok(JSON.parse(ok.stdout).launch_validation.grants.read.includes(policy));
    // doctor: a directory or missing --mock-script is not ready; a directory or missing --policy-file
    // is still refused while loading the policy (unchanged baseline behaviour, exit 2)
    const dbase = ['doctor', '--json', '--workspace', f.w.root, '--evidence-dir', f.ev, '--provider', 'mock', '--goal', 'x'];
    for (const value of [dir, gone]) {
      const d = await launch([], [...dbase, '--mock-script', value]);
      const inv = JSON.parse(d.stdout).confined_invocation;
      assert.equal(inv.ready_to_run, false, value);
      assert.ok(inv.missing.some((m) => m.startsWith('--mock-script (permission-grant-unexpected)')), JSON.stringify(inv.missing));
      const p = await launch([], [...dbase, '--mock-script', f.script, '--policy-file', value]);
      assert.equal(p.code, 2, p.stderr);
      assert.match(p.stderr, /cannot read JSON file/);
      assert.equal(p.stdout, '');
    }
    assert.equal(f.srv.requests.length, 0);
  } finally {
    await f.done();
  }
});

test('H03 R1 unit: inputFileProblem accepts only an existing regular file and fails closed otherwise', () => {
  const d = tempDir('tc-h03-input-');
  try {
    const file = path.join(d, 'f.json');
    writeFileSync(file, '[]');
    assert.equal(inputFileProblem(file), null);
    const link = path.join(d, 'link.json');
    symlinkSync(file, link);
    assert.equal(inputFileProblem(link), null, 'a link to a regular file resolves to that file (its canonical path is granted)');
    assert.equal(inputFileProblem(d).rule, 'permission-grant-unexpected');
    assert.match(inputFileProblem(d).message, /a directory/);
    assert.equal(inputFileProblem(path.join(d, 'gone')).rule, 'permission-grant-unexpected');
    assert.equal(inputFileProblem(path.join(file, 'below')).rule, 'permission-grant-unexpected', 'a path below a file (ENOTDIR)');
    const dangling = path.join(d, 'dangling');
    symlinkSync(path.join(d, 'nowhere'), dangling);
    assert.equal(inputFileProblem(dangling).rule, 'permission-grant-unparseable', 'a dangling link is unresolvable');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
