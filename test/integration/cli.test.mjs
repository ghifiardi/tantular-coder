// CLI end-to-end tests. They spawn the project's OWN trusted CLI (never model-generated code) with
// the mock provider, offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorkspace, tempDir, hashTree } from '../helpers/fs.mjs';
import { startServer, sendJson } from '../helpers/server.mjs';
import { sanitizeForTerminal } from '../../src/cli/output.mjs';
import { verifyEvidenceDir } from '../../src/audit/evidence.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(ROOT, 'bin', 'tantular-coder.mjs');

function cli(args, nodeFlags = []) {
  const r = spawnSync(process.execPath, [...nodeFlags, BIN, ...args], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, NO_COLOR: '1' } });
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
    assert.match(r.stderr, /permission model refused FileSystemRead/);
    assert.equal(r.stdout, '');
  } finally {
    w.cleanup();
  }
});

test('permission-model refusal is reported cleanly, without a stack trace (M10 finding F1)', () => {
  const w = makeWorkspace({ 'src/a.js': 'x' });
  const ev = tempDir('tc-cli-ev-');
  try {
    // evidence dir granted for write only: the outside-workspace check needs read access too
    const r = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--evidence-dir', path.join(ev, 'run')],
      ['--permission', `--allow-fs-read=${ROOT}`, `--allow-fs-read=${w.base}`, `--allow-fs-write=${ev}`]);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /permission model refused FileSystemRead/);
    assert.ok(!r.stderr.includes('    at '), 'no stack trace');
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
