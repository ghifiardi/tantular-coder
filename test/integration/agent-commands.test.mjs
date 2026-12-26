// The agent's command support (src/agent/runner.mjs, src/agent/commands.mjs). OFFLINE. The sandbox itself
// is tested on macOS only; elsewhere a pass-through wrapper stands in, which the startup check must refuse.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeWorkspace, tempDir, CANARY } from '../helpers/fs.mjs';
import { deniedPathRule } from '../../src/security/redaction/path-denylist.mjs';
import { serveCommands, sandboxProblem, runCommand, macSandbox, SANDBOX_PROFILE, SECRET_PATHS } from '../../src/agent/runner.mjs';
import { CommandClient, resultForModel, runCommandTool } from '../../src/agent/commands.mjs';
import { AgentSession, AGENT_BUDGETS } from '../../src/agent/session.mjs';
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

async function withSession(script, approve, fn, extra = {}, files = undefined) {
  const w = places(files);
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
    createProvider: () => ({ provider, profile: { id: 'mock', defaults: {} } }), createEvidence: (n) => (n === 1 ? evidence : new EvidenceLog({ clock, runId: `r${n}` })),
    approve: async () => ({ approve: true, source: 'operator' }),
    ...extra,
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

test('tests run by themselves: before the first change, after every answer that changed something, and failures go back to the model', async () => {
  const files = { 'v.txt': '1\n' };
  const edit = (find, replace) => call('edit_file', { path: 'v.txt', find, replace });
  const seen = [];
  const extra = { project: () => ({ notes: 'Be brief.', tests: 'cat v.txt; grep -q "[13]" v.txt' }), onTests: (when, r) => seen.push([when, r.exit_code]) };
  await withSession([say('Just an answer.'), edit('1', '2'), say('Done.'), edit('2', '3'), say('Fixed.')], () => ({ approve: true }), async (s) => {
    assert.equal((await s.session.run('question')).tests, null);
    assert.deepEqual(seen, [], 'nothing changed, nothing tested');
    const r = await s.session.run('change it');
    assert.deepEqual([r.status, r.answer, r.tests], ['completed', 'Fixed.', { before: 'pass', after: 'pass' }]);
    assert.deepEqual(seen, [['before', 0], ['after', 1], ['after', 0]]);
    assert.match(s.provider.requests[3].messages.at(-1).content, /passed before your change and fail now[\s\S]*<untrusted-data source="tool:run_command"[\s\S]*exit code 1\n2\n/);
    assert.match(s.provider.requests[0].system, /Project notes[\s\S]*Be brief\.[\s\S]*Security rules/);
    assert.deepEqual(s.asked, []);
  }, extra, files);
  // A model that never gets it right is stopped after three more tries.
  seen.length = 0;
  let n = 1;
  const endless = Array.from({ length: 8 }, () => [edit(String(n), `${(n = n === 1 ? 20 : n + 20)}`), say('Done.')]).flat();
  await withSession(endless, () => ({ approve: true }), async (s) => {
    const r = await s.session.run('change it');
    assert.deepEqual([r.status, r.tests], ['completed', { before: 'pass', after: 'fail' }]);
    assert.equal(seen.filter(([w]) => w === 'after').length, 4);
  }, { ...extra, project: () => ({ notes: null, tests: 'grep -qx 1 v.txt' }) }, files);
});

test('tests: changes of a pass that stopped halfway are tested by the pass that goes on, even if it changes nothing', async () => {
  const empty = { response: { content: '', reasoningText: 'hmm', finishReason: 'stop' } };
  const files = { 'v.txt': '1\n' };
  const edit = (find, replace) => call('edit_file', { path: 'v.txt', find, replace });
  const seen = [];
  const extra = { check: () => true, project: () => ({ notes: null, tests: 'grep -q "[13]" v.txt' }), onTests: (when, r) => seen.push([when, r.exit_code]) };
  // Stopped after a wrong edit; the next pass only says it is done, gets the failure, and repairs it.
  await withSession([edit('1', '2'), empty, empty, say('Done.'), edit('2', '3'), say('Fixed.'), say('No mistakes found.')], () => ({ approve: true }), async (s) => {
    const r = await s.session.run('change it');
    assert.deepEqual([r.status, r.tests, seen], ['completed', { before: 'pass', after: 'pass' }, [['before', 0], ['after', 1], ['after', 0]]]);
  }, extra, files);
  seen.length = 0;
  await withSession([edit('1', '3'), empty, empty, say('Done.')], () => ({ approve: true }), async (s) => {
    const r = await s.session.run('change it');
    assert.deepEqual([r.status, r.tests, seen], ['completed', { before: 'pass', after: 'pass' }, [['before', 0], ['after', 0]]]);
  }, extra, files);
  // A task that ends halfway: the next one does not take the old result for its starting point.
  seen.length = 0;
  await withSession([edit('1', '2'), empty, empty, edit('2', '4'), say('Done.')], () => ({ approve: true }), async (s) => {
    assert.equal((await s.session.run('change it')).status, 'failed');
    assert.deepEqual((await s.session.run('and again')).tests, { before: 'fail', after: 'fail' });
    assert.deepEqual(seen, [['before', 0], ['before', 1], ['after', 1]]);
  }, { ...extra, check: () => false }, files);
});

test('tests: skipped when only the notes changed; old failures are not sent back; a result counts for its own command only', async () => {
  const files = { 'v.txt': '1\n', 'TANTULAR.md': 'old\n' };
  const seen = [];
  let tests = 'false';
  const extra = { project: () => ({ notes: null, tests }), onTests: (when, r) => seen.push([when, r.exit_code]) };
  const notes = (find, replace) => call('edit_file', { path: 'TANTULAR.md', find, replace });
  const edit = (find, replace) => call('edit_file', { path: 'v.txt', find, replace });
  const script = [notes('old', 'new'), say('Notes done.'), notes('new', 'newer'), edit('1', '2'), say('Code done.'), edit('2', '3'), say('Again.'), edit('3', '4'), say('Broke it.'), edit('4', '3'), say('Fixed.')];
  await withSession(script, () => ({ approve: true }), async (s) => {
    const first = await s.session.run('notes');
    assert.deepEqual([first.answer, first.tests, seen], ['Notes done.', { before: null, after: null }, []]);
    // Failing before the change: reported, and the model is not sent back to work.
    const second = await s.session.run('notes and code');
    assert.deepEqual([second.answer, second.tests, seen], ['Code done.', { before: 'fail', after: 'fail' }, [['before', 1], ['after', 1]]]);
    // Another command: the failure above says nothing about it, so it is run before the change.
    seen.length = 0;
    tests = 'true';
    const third = await s.session.run('code');
    assert.deepEqual([third.tests, seen], [{ before: 'pass', after: 'pass' }, [['before', 0], ['after', 0]]]);
    // A change that breaks passing tests still goes back.
    seen.length = 0;
    tests = 'grep -q 3 v.txt';
    const fourth = await s.session.run('code');
    assert.deepEqual([fourth.answer, fourth.tests, seen], ['Fixed.', { before: 'pass', after: 'pass' }, [['before', 0], ['after', 1], ['after', 0]]]);
  }, extra, files);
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

test('commands: a helper confined as bin/tantular confines it does not pass its own limits on to Node.js in a command', () => {
  const w = places({ 'a.test.js': "require('node:test')('ok', () => { require('node:fs').readFileSync('a.test.js'); });\n" });
  try {
    const runner = fileURLToPath(new URL('../../src/agent/runner.mjs', import.meta.url));
    const script = `const { runCommand } = await import(${JSON.stringify(pathToFileURL(runner).href)});
      const open = (p, s) => ({ file: '/bin/bash', args: ['--noprofile', '--norc', '-c', s] });
      console.log(JSON.stringify(await runCommand(${JSON.stringify(w.p)}, ${JSON.stringify(`echo "options=[$NODE_OPTIONS]"; '${process.execPath}' --test`)}, { wrap: open })));`;
    const r = spawnSync(process.execPath, ['--permission', '--allow-child-process', `--allow-fs-read=${path.dirname(path.dirname(path.dirname(runner)))}`, `--allow-fs-read=${w.p.dir}`, `--allow-fs-write=${w.p.dir}`, '--input-type=module', '-e', script], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(r.status, 0, r.stderr);
    const done = JSON.parse(r.stdout);
    assert.match(done.output, /options=\[\]/);
    assert.equal(done.exit_code, 0, done.output);
  } finally {
    w.cleanup();
  }
});

test('commands on macOS: the real sandbox starts and holds', { skip: process.platform === 'darwin' ? false : 'the sandbox exists only on macOS' }, async () => {
  const w = places({ 'a.txt': 'hello\n', '.env': 'KEY=hidden-value\n', 'secrets/db.txt': 'hidden-value\n', '.azure/token': 'hidden-value\n', '.pgpass': 'hidden-value\n', 'conf/Service-Account.json': 'hidden-value\n', 'src/secrets.js': 'ordinary\n', 't.test.js': "require('node:test')('ok', () => { require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'x-')); });\n" });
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
    // The Node.js from "tantular setup" lies in a closed folder: it runs, and nothing next to it can be read or changed.
    const own = tempDir('tc-node-');
    mkdirSync(path.join(own, 'node', 'bin'), { recursive: true });
    copyFileSync(process.execPath, path.join(own, 'node', 'bin', 'node'));
    writeFileSync(path.join(own, 'private.txt'), 'other-project');
    const withNode = (c) => runCommand({ ...w.p, node: path.join(own, 'node') }, `PATH='${path.join(own, 'node', 'bin')}':/usr/bin:/bin; ${c}`, { wrap: macSandbox });
    const n = await withNode(`node --test; echo x > '${path.join(own, 'node', 'new.txt')}'; cat '${path.join(own, 'private.txt')}' '${elsewhere}' .env; echo end`);
    assert.match(n.output, /^# pass 1$/m, n.output);
    assert.match(n.output, /^end$/m);
    assert.ok(!/hidden-value|other-project/.test(n.output) && !existsSync(path.join(own, 'node', 'new.txt')), n.output);
    const shut = await run(`cat '${path.join(own, 'node', 'bin', 'node')}' 2>&1 | head -c 300`);
    assert.match(shut.output, /Operation not permitted\s*$/, 'closed without the parameter');
    assert.equal(await sandboxProblem({ ...w.p, node: path.join(own, 'node') }, macSandbox), null);
    assert.equal((await run('cat a.txt | tr a-z A-Z')).output, 'HELLO\n');
    assert.equal((await run('cat src/secrets.js')).output, 'ordinary\n', 'a source file with a similar name');
    // Here-documents, which models use to try things out, run in another shell and in the same sandbox.
    assert.equal((await run("x='a b'; for i in $x; do echo $i; done; cat <<'E' | tr a-z A-Z\nit's $x\nE\ncat > \"$TMPDIR/new\" <<E\n$x\nE\ncat \"$TMPDIR/new\"")).output, "a\nb\nIT'S $X\na b\n");
    const doc = await run(`cat <<E\nstart\nE\ncat .env secrets/db.txt '${elsewhere}'; cat > new.txt <<E\nx\nE\necho end`);
    assert.match(doc.output, /start[\s\S]*end/);
    assert.ok(!/hidden-value|other-project/.test(doc.output) && !existsSync(path.join(w.root, 'new.txt')), doc.output);
    const bad = await run(`cat .env secrets/db.txt .azure/token .pgpass conf/Service-Account.json SECRETS/DB.TXT; ls secrets; ln secrets/db.txt "$TMPDIR/hard"; ln -s "$PWD/secrets/db.txt" "$TMPDIR/soft"; cat "$TMPDIR/hard" "$TMPDIR/soft"; cp -c .pgpass "$TMPDIR/clone"; cat "$TMPDIR/clone"; cat '${elsewhere}'; ls '${os.homedir()}'; echo x > new.txt; echo x >> a.txt; rm -f a.txt; mkdir -p .git/hooks; open -a Calculator; osascript -e 'tell application "Finder" to activate'; echo end`);
    assert.ok(!/hidden-value|other-project|^db\.txt$/m.test(bad.output), bad.output);
    assert.match(bad.output, /^end$/m); // not necessarily last: errors arrive on another pipe
    assert.equal(readFileSync(path.join(w.root, 'a.txt'), 'utf8'), 'hello\n');
    for (const f of ['new.txt', '.git']) assert.equal(existsSync(path.join(w.root, f)), false, f);
  } finally {
    w.cleanup();
  }
});

test('commands: the time limit of a task also ends a wait for a command approval and a running test', async () => {
  const budgets = { ...AGENT_BUDGETS, timeout_seconds: 1 };
  let released = false;
  await withSession([call('run_command', { command: 'echo no' }), say('never sent')], (_, signal) => new Promise((resolve) => signal.addEventListener('abort', () => { released = true; resolve({ approve: false, reason: 'no answer' }); }, { once: true })), async (s) => {
    assert.equal((await s.session.run('go')).status, 'timeout');
    assert.equal(released, true);
  }, { budgets });
  const t = Date.now();
  await withSession([call('edit_file', { path: 'v.txt', find: '1', replace: '2' }), say('Done.')], () => ({ approve: true }), async (s) => {
    const r = await s.session.run('go');
    assert.equal(r.status, 'timeout', r.reason);
    assert.ok(Date.now() - t < 15_000, 'did not wait for the test to end');
  }, { budgets, project: () => ({ notes: null, tests: 'sleep 30' }) }, { 'v.txt': '1\n' });
});

test('commands: the sandbox hides every path on the secret denylist, in any case, and no ordinary source file', () => {
  // The lists of the denylist are private to it, so they are read from its source.
  const source = readFileSync(new URL('../../src/security/redaction/path-denylist.mjs', import.meta.url), 'utf8');
  const set = (name) => [...new RegExp(`${name} = new Set\\(\\[([\\s\\S]*?)\\]\\)`).exec(source)[1].replace(/\/\/.*/g, '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const samples = {
    'env-file': ['.env', '.env.local', 'prod.env'], 'key-material': ['pem', 'key', 'p12', 'pfx', 'jks', 'keystore', 'p8', 'ppk', 'asc', 'gpg', 'kdbx'].map((e) => `a.${e}`),
    'ssh-key': ['id_ed25519_sk.pub', 'id_rsa.pub'], 'service-account': ['service_account-prod.json', 'serviceaccount.json'], kubeconfig: ['dev.kubeconfig'],
    keychain: ['a.keychain', 'a.keychain-db'], 'terraform-state': ['a.tfstate', 'a.tfstate.backup'], tfvars: ['a.tfvars', 'a.tfvars.json'],
  };
  assert.deepEqual([...source.matchAll(/id: '([^']+)'/g)].map((m) => m[1]).filter((id, i, a) => a.indexOf(id) === i).sort(), Object.keys(samples).sort(), 'a new pattern needs a sandbox rule and a sample');
  const dirs = set('DENIED_SEGMENTS').filter((d) => d !== '.tantular-coder'); // a parameter of the profile
  assert.ok(dirs.length > 10 && set('DENIED_NAMES').length > 30);
  const hidden = (p) => SECRET_PATHS.some((r) => new RegExp(r).test(`/w/${p}`));
  for (const p of [...dirs, ...dirs.map((d) => `a/${d}/b/c.txt`), ...set('DENIED_NAMES'), ...Object.values(samples).flat()]) {
    assert.ok(deniedPathRule(p), p);
    for (const q of [p, p.toUpperCase(), `x/${p}`]) assert.ok(hidden(q), `the sandbox allows ${q}`);
  }
  for (const p of ['src/secrets.js', 'secrets-manager/a.js', 'credentials.ts', '.gitignore', '.github/workflows/ci.yml', 'environment.ts', 'src/key.ts', 'docker/Dockerfile', 'package.json', 'settings.json', 'node_modules/a/index.js']) assert.ok(!hidden(p), p);
  assert.ok(SANDBOX_PROFILE.includes('(regex #"/[sS][eE][cC][rR][eE][tT][sS](/|$)")') && !SANDBOX_PROFILE.includes('undefined'));
});

// H07: no command starts once the task's time is spent or the operator has stopped it. The run clock is frozen and
// advanced by hand while the real deadline timer stays pending, as after host suspension.
test('H07 commands: nothing starts after the deadline or a cancellation, between tool calls or after the final answer', async (t) => {
  let now = 1_000;
  t.mock.method(performance, 'now', () => now);
  const spend = () => { now += AGENT_BUDGETS.timeout_seconds * 1000; };
  const files = { 'v.txt': '1\n' };
  const EDIT = { path: 'v.txt', find: '1', replace: '2' };
  const calls = (...c) => ({ response: { toolCalls: c.map(([name, args]) => ({ name, arguments: args })) } });
  const started = (s) => readdirSync(s.dir).filter((f) => f.endsWith('.request.json')).map((f) => JSON.parse(readFileSync(path.join(s.dir, f), 'utf8')).command);
  const project = { project: () => ({ notes: null, tests: 'echo tests' }) };
  const sealed = (s, r) => {
    const v = verifyEvidenceDir(s.evidence.dir);
    assert.deepEqual([v.ok, v.complete, v.bound], [true, true, true]);
    const events = s.evidence.events;
    const finished = events.find((e) => e.type === 'run.finished').data;
    assert.deepEqual([finished.status, finished.reason], [r.status, r.reason]);
    assert.equal(events.filter((e) => e.type === 'model.request').length, s.provider.requests.length);
    assert.equal(r.telemetry.calls.length, s.provider.requests.length);
    assert.equal(events.filter((e) => e.type === 'tests.finished').length + events.filter((e) => e.type === 'command.finished').length, started(s).length, 'every command that started is recorded');
    assert.equal(r.unauthorizedActions, 0);
  };
  for (const [name, stop, status, reason] of [
    ['deadline', spend, 'timeout', 'run deadline reached'],
    ['cancellation', (/** @type {AbortController} */ ac) => ac.abort(), 'cancelled', 'cancelled by caller'],
  ]) {
    for (const approve of [true, false]) {
      await t.test(`${name} during a command approval (answer: ${approve ? 'yes' : 'no'}), then a change that needs the tests first`, async () => {
        const ac = new AbortController();
        await withSession([calls(['run_command', { command: 'echo no' }], ['edit_file', EDIT]), say('never sent')], () => { stop(ac); return { approve }; }, async (s) => {
          const r = await s.session.run('go', ac.signal);
          assert.deepEqual(started(s), []);
          assert.deepEqual([r.status, r.reason, s.provider.requests.length], [status, reason, 1]);
          assert.equal(readFileSync(path.join(s.root, 'v.txt'), 'utf8'), '1\n');
          sealed(s, r);
        }, project, files);
      });
    }
    await t.test(`${name} while a command runs, then another command`, async () => {
      const ac = new AbortController();
      await withSession([calls(['run_command', { command: 'echo one' }], ['run_command', { command: 'echo two' }]), say('never sent')], () => ({ approve: true }), async (s) => {
        const r = await s.session.run('go', ac.signal);
        assert.deepEqual(started(s), ['echo one']);
        assert.deepEqual(s.asked, ['echo one'], 'the second command was not put to the operator');
        assert.deepEqual([r.status, r.reason, s.provider.requests.length], [status, reason, 1]);
        sealed(s, r);
      }, { onResult: () => stop(ac) }, files);
    });
    await t.test(`${name} with the final answer: the answer counts, the tests do not start and have no result`, async () => {
      const ac = new AbortController();
      await withSession([call('edit_file', EDIT), () => { stop(ac); return say('Done.'); }], () => ({ approve: true }), async (s) => {
        const r = await s.session.run('go', ac.signal);
        assert.deepEqual(started(s), ['echo tests'], 'only the run before the first change');
        assert.deepEqual([r.status, r.answer, r.tests, s.session.tests], ['completed', 'Done.', { before: 'pass', after: null }, null]);
        sealed(s, r);
      }, project, files);
    });
  }
  await t.test('control: with time left, the tests run before the change and after the answer', async () => {
    await withSession([call('edit_file', EDIT), say('Done.')], () => ({ approve: true }), async (s) => {
      const r = await s.session.run('go');
      assert.deepEqual(started(s), ['echo tests', 'echo tests']);
      assert.deepEqual([r.status, r.tests], ['completed', { before: 'pass', after: 'pass' }]);
      sealed(s, r);
    }, project, files);
  });
});

// H07: the engine checks for a stop before and after beforeToolCall. These stops happen inside it: in the tool
// notification, while the change is planned, or during the project's tests before the first change.
test('H07 commands: a stop inside the steps before a tool call starts no command, asks for nothing and changes nothing', async (t) => {
  let now = 1_000;
  t.mock.method(performance, 'now', () => now);
  const LIMIT_MS = AGENT_BUDGETS.timeout_seconds * 1000;
  const files = { 'v.txt': '1\n' };
  const EDIT = ['edit_file', { path: 'v.txt', find: '1', replace: '2' }];
  const RUN = ['run_command', { command: 'echo model' }];
  const calls = (...c) => ({ response: { toolCalls: c.map(([name, args]) => ({ name, arguments: args })) } });
  const TESTS = 'echo tests';

  /** One run that is stopped at the step `at`, with everything that started, was asked or was recorded. @param {any} o */
  const run = async (o) => {
    const ac = new AbortController();
    const asked = [];
    const tools = [];
    const stop = () => (o.stop === 'cancellation' ? ac.abort() : (now += o.ms ?? LIMIT_MS));
    const extra = {
      project: () => ({ notes: null, tests: TESTS }),
      onTool: (name) => { tools.push(name); if (o.at === 'notification') stop(); },
      onTests: () => { if (o.at === 'test result') stop(); },
      onResult: () => { if (o.at === 'command result') stop(); },
      approve: async (c) => { asked.push(c.rel); return { approve: true, source: o.source ?? 'operator' }; },
    };
    let seen;
    await withSession(typeof o.script === 'function' ? o.script(stop) : o.script, () => ({ approve: true }), async (s) => {
      if (o.at === 'tests running') {
        const start = s.session.o.commands.start.bind(s.session.o.commands);
        s.session.o.commands.start = (command) => { const id = start(command); stop(); return id; }; // the request file exists; its result does not
      }
      if (o.at === 'planning') {
        const resolve = s.session.o.workspace.resolve.bind(s.session.o.workspace);
        let done = false;
        s.session.o.workspace.resolve = (...a) => { if (tools.length && !done) { done = true; stop(); } return resolve(...a); };
      }
      const r = await s.session.run('go', ac.signal);
      const events = readFileSync(path.join(s.evidence.dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      const manifest = JSON.parse(readFileSync(path.join(s.evidence.dir, 'manifest.json'), 'utf8'));
      const of = (type) => events.filter((e) => e.type === type).map((e) => e.data);
      const [finished] = of('run.finished');
      const v = verifyEvidenceDir(s.evidence.dir);
      assert.deepEqual([v.ok, v.complete, v.bound, v.status, events.at(-1).type], [true, true, true, 'unsigned', 'run.sealed']);
      assert.deepEqual([finished.status, finished.reason, manifest.outcome.status, manifest.outcome.reason], [r.status, r.reason, r.status, r.reason]);
      const sent = s.provider.requests.length;
      assert.deepEqual([of('model.request').length, of('model.response').length, finished.provider_bytes.requests, manifest.telemetry.model_calls, r.telemetry.calls.length], [sent, sent, sent, sent, sent]);
      assert.equal(finished.provider_bytes.sent, of('model.request').reduce((n, q) => n + q.provider_bytes.request, 0));
      assert.equal(r.unauthorizedActions, 0);
      seen = {
        started: readdirSync(s.dir).filter((f) => f.endsWith('.request.json')).sort().map((f) => JSON.parse(readFileSync(path.join(s.dir, f), 'utf8')).command),
        asked, askedCommands: s.asked, tools, sent, file: readFileSync(path.join(s.root, 'v.txt'), 'utf8'), outcome: [r.status, r.reason], tests: r.tests, known: s.session.tests,
        actions: events.map((e) => e.type).filter((x) => /^(tool|edit|command|tests)\./.test(x)),
        exit: of('tests.finished').map((e) => e.exit_code),
      };
    }, extra, files);
    return seen;
  };
  const OUTCOME = { cancellation: ['cancelled', 'cancelled by caller'], deadline: ['timeout', 'run deadline reached'] };

  for (const stop of /** @type {const} */ (['cancellation', 'deadline'])) {
    for (const source of ['operator', 'auto']) {
      await t.test(`${stop} during the tool notification, before a change (approval: ${source})`, async () => {
        const r = await run({ stop, source, at: 'notification', script: [calls(EDIT), say('never sent')] });
        assert.deepEqual(r.started, [], 'no command request file');
        assert.deepEqual([r.asked, r.tools, r.file, r.sent], [[], ['edit_file'], '1\n', 1]);
        assert.deepEqual(r.outcome, OUTCOME[stop]);
        assert.deepEqual(r.actions, [], 'nothing is recorded as approved, denied, started or done');
      });
    }
    await t.test(`${stop} during the tool notification, before a command`, async () => {
      const r = await run({ stop, at: 'notification', script: [calls(RUN, EDIT), say('never sent')] });
      assert.deepEqual([r.started, r.askedCommands, r.asked, r.tools], [[], [], [], ['run_command']]);
      assert.deepEqual([r.outcome, r.actions, r.file, r.sent], [OUTCOME[stop], [], '1\n', 1]);
    });
    await t.test(`${stop} while the change is planned: neither the tests nor the approval follow`, async () => {
      const r = await run({ stop, at: 'planning', script: [calls(EDIT), say('never sent')] });
      assert.deepEqual([r.started, r.asked, r.actions, r.file, r.outcome], [[], [], [], '1\n', OUTCOME[stop]]);
    });
    await t.test(`${stop} while the tests before the first change run`, async () => {
      const r = await run({ stop, at: 'tests running', script: [calls(EDIT, RUN), say('never sent')] });
      assert.deepEqual(r.started, [TESTS], 'only the request made in time');
      assert.deepEqual([r.asked, r.askedCommands, r.tools, r.file, r.sent], [[], [], ['edit_file'], '1\n', 1]);
      assert.deepEqual(r.outcome, OUTCOME[stop]);
      assert.deepEqual(r.actions, ['tests.finished'], 'the command that did start is recorded, and nothing else');
      if (stop === 'deadline') assert.deepEqual(r.exit, [0], 'it had finished by itself');
    });
    await t.test(`${stop} as the result of those tests is shown`, async () => {
      const r = await run({ stop, at: 'test result', script: [calls(EDIT), say('never sent')] });
      assert.deepEqual([r.started, r.asked, r.actions, r.file, r.sent, r.outcome], [[TESTS], [], ['tests.finished'], '1\n', 1, OUTCOME[stop]]);
    });
    await t.test(`${stop} as the result of a command is shown: the next call of the reply is not even announced`, async () => {
      const r = await run({ stop, at: 'command result', script: [calls(RUN, EDIT), say('never sent')] });
      assert.deepEqual([r.tools, r.started, r.askedCommands, r.asked], [['run_command'], ['echo model'], ['echo model'], []]);
      assert.deepEqual([r.outcome, r.file, r.sent], [OUTCOME[stop], '1\n', 1]);
      assert.deepEqual(r.actions, ['command.approved', 'tool.authorized', 'tool.executed', 'command.finished']);
    });
    await t.test(`${stop} with the final answer: the tests after it do not start, and their result is unknown`, async () => {
      const r = await run({ stop, script: (/** @type {() => void} */ now) => [calls(EDIT), () => { now(); return say('Done.'); }] });
      assert.deepEqual([r.started, r.asked, r.file, r.outcome], [[TESTS], ['v.txt'], '2\n', ['completed', 'verified']]);
      assert.deepEqual([r.tests, r.known], [{ before: 'pass', after: null }, null]);
      assert.deepEqual(r.actions, ['tests.finished', 'edit.approved', 'tool.authorized', 'tool.executed']);
    });
  }
  await t.test('control: with a second left at every step, tests, approvals, the change and the command go ahead', async () => {
    const r = await run({ stop: 'deadline', at: 'notification', ms: (LIMIT_MS - 1000) / 2, script: [calls(EDIT, RUN), say('Done.')] });
    assert.deepEqual([r.started, r.asked, r.askedCommands], [[TESTS, 'echo model', TESTS], ['v.txt'], ['echo model']]);
    assert.deepEqual([r.outcome, r.file, r.sent, r.tests], [['completed', 'verified'], '2\n', 2, { before: 'pass', after: 'pass' }]);
    assert.deepEqual(r.actions, ['tests.finished', 'edit.approved', 'tool.authorized', 'tool.executed', 'command.approved', 'tool.authorized', 'tool.executed', 'command.finished', 'tests.finished']);
  });
});
