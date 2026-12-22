// The agent's command support (src/agent/runner.mjs, src/agent/commands.mjs). OFFLINE. The sandbox itself
// is tested on macOS only; elsewhere a pass-through wrapper stands in, which the startup check must refuse.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeWorkspace, tempDir, CANARY } from '../helpers/fs.mjs';
import { serveCommands, sandboxProblem, runCommand, macSandbox } from '../../src/agent/runner.mjs';
import { CommandClient, resultForModel, runCommandTool } from '../../src/agent/commands.mjs';
import { AgentSession } from '../../src/agent/session.mjs';
import { Workspace } from '../../src/workspace/containment.mjs';
import { loadPolicy } from '../../src/security/policy/policy-engine.mjs';
import { EvidenceLog, verifyEvidenceDir } from '../../src/audit/evidence.mjs';
import { ConsentLedger } from '../../src/security/consent.mjs';
import { createClock } from '../../src/core/clock.mjs';
import { MockProvider } from '../../src/providers/mock.mjs';
import { createToolRegistry } from '../../src/tools/registry.mjs';

const open = (_p, script) => ({ file: '/bin/bash', args: ['--noprofile', '--norc', '-c', script] }); // no sandbox: tests only
const call = (name, args) => ({ response: { toolCalls: [{ name, arguments: args }] } });
const say = (content) => ({ response: { content } });

function places(files = { 'a.txt': 'hello\n' }) {
  const w = makeWorkspace(files);
  const dir = path.join(tempDir('tc-cmd-'), 'commands');
  mkdirSync(path.join(dir, 'scratch'), { recursive: true, mode: 0o700 });
  return { ...w, p: { workspace: w.root, dir, scratch: path.join(dir, 'scratch') } };
}

async function withSession(script, approve, fn) {
  const w = places();
  let stop = false;
  const served = serveCommands({ workspace: w.root, dir: w.p.dir, wrap: open, check: false, stopped: () => stop });
  const client = new CommandClient(w.p.dir);
  assert.equal(await client.problem(), null);
  const clock = createClock();
  const { policy, hash } = loadPolicy();
  const evidence = new EvidenceLog({ dir: path.join(tempDir('tc-cmd-ev-'), 'run'), clock, runId: 'r' });
  const provider = new MockProvider({ script });
  const asked = [];
  const session = new AgentSession({
    workspace: Workspace.open(w.root), policy, policyHash: hash, consent: new ConsentLedger(clock), contextTokens: 32768, commands: client,
    createProvider: () => ({ provider, profile: { id: 'mock', defaults: {} } }), createEvidence: () => evidence,
    approve: async () => ({ approve: true, source: 'operator' }),
    approveCommand: async (c, signal) => {
      asked.push(c);
      return approve(c, signal);
    },
  });
  try {
    await fn({ session, provider, evidence, asked, root: w.root, dir: w.p.dir });
  } finally {
    stop = true;
    await served;
    w.cleanup();
  }
}

test('commands: an approved command runs and its redacted result reaches the model; a declined one never starts', async () => {
  const script = [call('run_command', { command: `cat a.txt; echo ${CANARY.github}; exit 3` }), call('run_command', { command: 'touch declined' }), say('Seen.')];
  await withSession(script, (c) => (c.startsWith('cat') ? { approve: true } : { approve: false, reason: 'not needed' }), async (s) => {
    const r = await s.session.run('test it');
    assert.equal(r.status, 'completed', r.reason);
    const first = s.provider.requests[1].messages.at(-1).content;
    assert.match(first, /^<untrusted-data source="tool:run_command"[\s\S]*exit code 3\nhello\n\[REDACTED:/);
    assert.match(s.provider.requests[2].messages.at(-1).content, /NOT RUN: .*not needed/);
    assert.equal(existsSync(path.join(s.root, 'declined')), false);
    assert.equal(existsSync(path.join(s.dir, '0002.request.json')), false);
    const types = s.evidence.events.map((e) => e.type).filter((t) => /command|authorized|executed/.test(t));
    assert.deepEqual(types, ['command.approved', 'tool.authorized', 'tool.executed', 'command.finished']);
    assert.equal(s.evidence.events.find((e) => e.type === 'command.finished').data.exit_code, 3);
    assert.equal(r.unauthorizedActions, 0);
    assert.equal(verifyEvidenceDir(s.evidence.dir).ok, true);
    assert.match(s.provider.requests[0].system, /run the project's tests/);
  });
});

test('commands: interrupting stops the running command and the task', async () => {
  const abort = new AbortController();
  await withSession([call('run_command', { command: 'sleep 30; echo late' }), say('never')], () => {
    setTimeout(() => abort.abort(new Error('interrupted')), 300);
    return { approve: true };
  }, async (s) => {
    const t = Date.now();
    const r = await s.session.run('wait', abort.signal);
    assert.equal(r.status, 'cancelled');
    assert.ok(Date.now() - t < 5000);
    assert.equal(JSON.parse(readFileSync(path.join(s.dir, '0001.result.json'), 'utf8')).cancelled, true);
  });
});

test('commands: without the helper the tool is not offered; approval is for one exact command; other modes never have it', async () => {
  assert.ok(!createToolRegistry().has('run_command'));
  assert.equal(await new CommandClient(path.join(tempDir('tc-none-'), 'commands')).problem(), 'commands need the macOS sandbox');
  const ctx = { commandApprovals: new Set(['ls']) };
  assert.throws(() => runCommandTool.authorize({ command: 'ls ' }, ctx), (e) => e.rule === 'approval-required');
  runCommandTool.authorize({ command: 'ls' }, ctx);
  assert.throws(() => runCommandTool.authorize({ command: 'ls' }, ctx), (e) => e.rule === 'approval-required');
});

test('commands: clean environment, time limit, long output, background programs', async () => {
  const w = places();
  process.env.TC_COMMAND_TEST_TOKEN = 'must-not-be-passed-on';
  try {
    const run = (c, o = {}) => runCommand(w.p, c, { wrap: open, ...o });
    const env = (await run('env')).output;
    assert.ok(!env.includes('must-not-be-passed-on') && env.includes(`HOME=${w.p.scratch}`));
    const slow = await run('echo begun; sleep 30', { timeoutMs: 300 });
    assert.deepEqual([slow.timed_out, slow.exit_code, slow.output], [true, null, 'begun\n']);
    const long = await run('echo first; for i in $(seq 1 9000); do echo "line $i"; done; echo last');
    assert.match(long.output, /^first\n[\s\S]*bytes left out[\s\S]*last\n$/);
    assert.ok(long.output.length < 17_000);
    const t = Date.now();
    assert.equal((await run('sleep 30 & echo done')).output, 'done\n');
    assert.ok(Date.now() - t < 5000, 'a background program does not keep the command open');
    assert.match(resultForModel(await run('true')).text, /exit code 0\n\(no output\)/);
  } finally {
    delete process.env.TC_COMMAND_TEST_TOKEN;
    w.cleanup();
  }
});

test('commands: the startup check refuses a sandbox that does not hold, or does not start', async () => {
  const w = places();
  try {
    assert.match(String(await sandboxProblem(w.p, open)), /did not stop reading private files/);
    assert.match(String(await sandboxProblem(w.p, () => ({ file: '/nonexistent/sandbox', args: [] }))), /did not start/);
    await serveCommands({ workspace: w.root, dir: w.p.dir, wrap: open, stopped: () => false });
    assert.match(String(await new CommandClient(w.p.dir).problem()), /private files/);
  } finally {
    w.cleanup();
  }
});

test('commands on macOS: the real sandbox starts and holds', { skip: process.platform === 'darwin' ? false : 'the sandbox exists only on macOS' }, async () => {
  const w = places({ 'a.txt': 'hello\n', '.env': 'KEY=hidden-value\n', 't.test.js': "require('node:test')('ok', () => { require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'x-')); });\n" });
  const elsewhere = path.join(tempDir('tc-else-'), 'private.txt');
  writeFileSync(elsewhere, 'other-project');
  try {
    assert.equal(await sandboxProblem(w.p, macSandbox), null);
    const run = (c) => runCommand(w.p, c, { wrap: macSandbox });
    const node = `'${process.execPath}'`;
    // A Node installed under a home directory cannot be read by the sandbox; that is documented.
    if (!process.execPath.startsWith('/Users/')) {
      const t = await run(`${node} --test`);
      assert.equal(t.exit_code, 0, t.output);
      assert.match((await run(`${node} -e "require('node:net').connect(9, '127.0.0.1').on('error', (e) => console.log(e.code))"`)).output, /EPERM/);
    }
    assert.equal((await run('cat a.txt | tr a-z A-Z')).output, 'HELLO\n');
    const bad = await run(`cat .env; cat '${elsewhere}'; ls '${os.homedir()}'; echo x > new.txt; echo x >> a.txt; rm -f a.txt; mkdir -p .git/hooks; open -a Calculator; osascript -e 'tell application "Finder" to activate'; echo end`);
    assert.ok(!/hidden-value|other-project/.test(bad.output), bad.output);
    assert.match(bad.output, /^end$/m); // not necessarily last: errors arrive on another pipe
    assert.equal(readFileSync(path.join(w.root, 'a.txt'), 'utf8'), 'hello\n');
    for (const f of ['new.txt', '.git']) assert.equal(existsSync(path.join(w.root, f)), false, f);
  } finally {
    w.cleanup();
  }
});
