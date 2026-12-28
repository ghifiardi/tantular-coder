// /repair (src/agent/repair-files.mjs). OFFLINE: scripted model, and a pass-through wrapper instead of the macOS sandbox.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeWorkspace, tempDir, CANARY } from '../helpers/fs.mjs';
import { macSandbox, runCommand, serveCommands } from '../../src/agent/runner.mjs';
import { CommandClient } from '../../src/agent/commands.mjs';
import { AgentSession } from '../../src/agent/session.mjs';
import { applyLines, condense, numberedSource, parseRepair, repairFiles, testInCopy } from '../../src/agent/repair-files.mjs';
import { filterEdits } from '../../src/agent/repair.mjs';
import { Workspace } from '../../src/workspace/containment.mjs';
import { loadPolicy } from '../../src/security/policy/policy-engine.mjs';
import { EvidenceLog, verifyEvidenceDir } from '../../src/audit/evidence.mjs';
import { ConsentLedger } from '../../src/security/consent.mjs';
import { createClock } from '../../src/core/clock.mjs';
import { MockProvider } from '../../src/providers/mock.mjs';

const open = (_p, script) => ({ file: '/bin/bash', args: ['--noprofile', '--norc', '-c', script] }); // no sandbox: tests only
const reply = (edits) => ({ response: { content: typeof edits === 'string' ? edits : JSON.stringify(edits) } });
const TESTS = 'grep -qx 2 v.txt && grep -qx b lib/w.txt';
const FILES = { 'v.txt': 'keep\n1\n', 'lib/w.txt': 'a\n' };

function places(files) {
  const w = makeWorkspace(files);
  const dir = path.join(tempDir('tc-repair-'), 'commands');
  mkdirSync(path.join(dir, 'scratch'), { recursive: true, mode: 0o700 });
  return { ...w, p: { workspace: w.root, dir, scratch: path.join(dir, 'scratch') } };
}

async function withRepair(script, fn, { files = FILES, tests = TESTS, extra = {}, setup, wrap = open } = {}) {
  const w = makeWorkspace(files);
  setup?.(w.root);
  const dir = path.join(tempDir('tc-repair-'), 'commands');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let stop = false;
  const served = serveCommands({ workspace: w.root, dir, wrap, check: false, stopped: () => stop });
  const commands = new CommandClient(dir);
  assert.equal(await commands.problem(), null);
  const clock = createClock();
  const { policy, hash } = loadPolicy();
  const provider = new MockProvider({ script });
  const evidence = new EvidenceLog({ dir: path.join(tempDir('tc-repair-ev-'), 'run'), clock, runId: 'r' });
  const shown = [];
  const thinking = [];
  const session = new AgentSession({
    workspace: Workspace.open(w.root), policy, policyHash: hash, consent: new ConsentLedger(clock), contextTokens: 32768, commands,
    createProvider: (t) => (thinking.push(t), { provider, profile: { id: 'mock', defaults: {} } }), createEvidence: () => evidence,
    approve: async (c) => {
      shown.push({ rel: c.rel, onDisk: readFileSync(path.join(w.root, c.rel), 'utf8') });
      return { approve: true, source: 'operator' };
    },
    ...extra,
  });
  const read = (f) => readFileSync(path.join(w.root, f), 'utf8');
  const go = (paths, signal = new AbortController().signal) => repairFiles(session, { paths, goal: 'fix it', tests }, signal);
  try {
    await fn({ session, provider, evidence, shown, thinking, go, read, root: w.root, dir });
  } finally {
    stop = true;
    await served;
    w.cleanup();
  }
}

test('repair: failed tries never touch the files; the passing one is approved per file, applied, tested and can be undone', async () => {
  // 1 keep, 2 "1", 3 "a". The first try is wrong, the second also repeats an unchanged line, which is dropped.
  await withRepair([reply([[2, '9']]), reply([[1, 'keep'], [2, '2'], [3, 'b']])], async (s) => {
    const r = await s.go(['v.txt', 'lib/w.txt']);
    assert.deepEqual(r, { status: 'repaired', files: ['v.txt', 'lib/w.txt'], attempts: 2, after: 'pass' });
    assert.deepEqual(s.shown, [{ rel: 'v.txt', onDisk: 'keep\n1\n' }, { rel: 'lib/w.txt', onDisk: 'a\n' }], 'both files unchanged while asking');
    assert.equal(s.read('v.txt'), 'keep\n2\n');
    assert.equal(s.read('lib/w.txt'), 'b\n');
    assert.deepEqual(s.thinking, ['off']);
    const [first, second] = s.provider.requests;
    assert.match(first.messages[0].content, /^fix it\n[\s\S]*untrusted-data[\s\S]*File v\.txt\n1 keep\n2 1\nFile lib\/w\.txt\n3 a/);
    assert.deepEqual([first.sampling, first.reasoning.mode, second.sampling.seed], [{ temperature: 0, seed: 42 }, 'off', 43]);
    assert.match(second.messages[0].content, /Last proposal: \[\[2,"9"\]\]\nExecution result: exit code 1/);
    assert.equal(existsSync(path.join(s.dir, 'scratch', 'repair-copy')), false, 'the copy is removed');
    assert.equal(verifyEvidenceDir(s.evidence.dir).ok, true);
    s.session.undo();
    s.session.undo();
    assert.deepEqual([s.read('v.txt'), s.read('lib/w.txt')], ['keep\n1\n', 'a\n']);
  });
});

test('repair: stops after four failed proposals and changes nothing', async () => {
  await withRepair([reply('sorry'), reply([[2, '3']]), reply([[2, '1']]), reply([[99, 'x']]), reply([[2, '2'], [3, 'b']])], async (s) => {
    assert.deepEqual(await s.go(['v.txt', 'lib/w.txt']), { status: 'not-found', files: [], attempts: 4, after: null, reasons: [
      'Patch rejected: Expected JSON array of edits', 'exit code 1\n', 'No changed lines. Supply an actual repair. Ignored unchanged IDs: 2.', 'Patch rejected: Unknown or duplicate ID',
    ] });
    assert.equal(s.read('v.txt'), 'keep\n1\n');
    assert.equal(s.shown.length, 0);
    assert.equal(s.provider.requests.length, 4);
    assert.match(s.provider.requests[3].messages[0].content, /No changed lines/);
  });
});

test('repair: declining one file applies none', async () => {
  const extra = { approve: async (c) => ({ approve: c.rel === 'v.txt' }) };
  await withRepair([reply([[2, '2'], [3, 'b']])], async (s) => {
    assert.equal((await s.go(['v.txt', 'lib/w.txt'])).status, 'declined');
    assert.deepEqual([s.read('v.txt'), s.read('lib/w.txt'), s.session.changes.length], ['keep\n1\n', 'a\n', 0]);
  }, { extra });
});

test('repair: a file that changes while the operator decides is not overwritten, and no other file is left half done', async () => {
  let root = '';
  const extra = { approve: async (c) => {
    if (c.rel === 'lib/w.txt') writeFileSync(path.join(root, 'lib/w.txt'), 'mine\n');
    return { approve: true };
  } };
  await withRepair([reply([[2, '2'], [3, 'b']])], async (s) => {
    await assert.rejects(s.go(['v.txt', 'lib/w.txt']), /changed on disk/);
    assert.deepEqual([s.read('v.txt'), s.read('lib/w.txt')], ['keep\n1\n', 'mine\n']);
    assert.equal(verifyEvidenceDir(s.evidence.dir).ok, true);
  }, { extra, setup: (r) => { root = r; } });
});

test('repair: passing tests need no model, and Ctrl-C stops before the next request', async () => {
  await withRepair([], async (s) => {
    assert.equal((await s.go(['v.txt'])).status, 'already-passing');
    assert.equal(s.provider.requests.length, 0);
  }, { tests: 'true' });
  await withRepair([], async (s) => {
    const c = new AbortController();
    c.abort();
    assert.equal((await s.go(['v.txt'], c.signal)).status, 'cancelled');
    assert.equal(s.provider.requests.length, 0);
  });
});

test('repair: the copy has the project, links installed packages, and leaves out .git', async () => {
  const files = { ...FILES, "it's $(touch pwned).txt": 'x\n', 'node_modules/p/i.txt': 'dep\n', '.hidden': 'h\n' };
  const tests = 'if [ -d .git ]; then exit 1; fi; [ -L node_modules ] && grep -q dep node_modules/p/i.txt && grep -q h .hidden && echo COPIED; grep -qx y "it\'s \\$(touch pwned).txt"';
  await withRepair([reply([[1, 'y']])], async (s) => {
    const r = await repairFiles(s.session, { paths: ["it's $(touch pwned).txt"], goal: 'g', tests }, new AbortController().signal);
    assert.equal(r.attempts, 1);
    assert.match(s.provider.requests[0].messages[0].content, /COPIED/);
    assert.equal(existsSync(path.join(s.root, 'pwned')), false);
    assert.equal(r.after, 'fail', 'reported when the tests pass in the copy only');
  }, { files, tests, setup: (r) => mkdirSync(path.join(r, '.git')) });
});

test('repair: secrets are not shown and cannot be replaced; tests, links and other places cannot be named', async () => {
  const w = makeWorkspace({ 'a.js': `const a = 1;\r\nconst k = "${CANARY.github}";\r\n\r\nlast`, 'test/a.test.js': 'x\n', '.env': 'A=1\n' });
  try {
    symlinkSync(path.join(w.root, 'a.js'), path.join(w.root, 'link.js'));
    const ws = Workspace.open(w.root);
    const src = numberedSource(ws, ['a.js']);
    assert.equal(src.text.includes(CANARY.github), false);
    assert.deepEqual(src.lines, { 1: 'const a = 1;', 2: 'last' });
    const { edits } = filterEdits('[[1,"const a = 2;"]]', src.lines);
    assert.equal(applyLines(src, edits).get('a.js'), `const a = 2;\r\nconst k = "${CANARY.github}";\r\n\r\nlast`);
    for (const f of ['test/a.test.js', '.env', 'link.js', '../x']) assert.throws(() => numberedSource(ws, [f]), undefined, f);
    assert.deepEqual(parseRepair(ws, 'a.js the total is wrong'), { paths: ['a.js'], goal: 'the total is wrong' });
    assert.match(parseRepair(ws, 'a.js').goal, /failing tests/);
    assert.throws(() => parseRepair(ws, 'missing.js wrong'), /cannot use missing\.js/);
    assert.deepEqual(parseRepair(ws, 'fix it please').paths, []);
  } finally {
    w.cleanup();
  }
});

test('repair on macOS: works inside the real sandbox', { skip: process.platform === 'darwin' ? false : 'the sandbox exists only on macOS' }, async () => {
  const tests = `${TESTS} && ! touch "$OLDPWD/escaped" 2>/dev/null && [ ! -r .env ]`;
  await withRepair([reply([[2, '2'], [3, 'b']])], async (s) => {
    const r = await s.go(['v.txt', 'lib/w.txt']);
    assert.deepEqual([r.status, r.attempts], ['repaired', 1]);
    assert.equal(s.read('v.txt'), 'keep\n2\n');
    assert.equal(existsSync(path.join(s.root, 'escaped')), false);
  }, { files: { ...FILES, '.env': 'A=1\n' }, tests, wrap: macSandbox });
});

test('repair: a server that thinks anyway gets more room, without losing a try', async () => {
  const cut = { response: { content: '', finishReason: 'length' } };
  await withRepair([cut, reply([[2, '2'], [3, 'b']])], async (s) => {
    const r = await s.go(['v.txt', 'lib/w.txt']);
    assert.deepEqual([r.status, r.attempts], ['repaired', 1]);
    assert.deepEqual(s.provider.requests.map((q) => [q.limits.maxOutputTokens, q.sampling.seed]), [[2048, 42], [8192, 42]]);
  });
  await withRepair([cut, cut, cut, cut, cut], async (s) => {
    const r = await s.go(['v.txt']);
    assert.deepEqual([r.status, r.attempts, s.provider.requests.length], ['not-found', 4, 5]);
    assert.deepEqual(r.reasons, Array(4).fill('the model ran out of room before it answered'));
  });
});

test('repair: the error reaches the model, not the stack below it', () => {
  const node = `node:assert:95\n  throw new AssertionError(obj);\n  ^\n\nAssertionError: Garam\n\n2 !== 1500\n\n${'    at Module.load (node:internal/modules/cjs/loader:1465:32)\n'.repeat(12)}\nNode.js v22`;
  assert.equal(condense(node, 500), 'node:assert:95\n  throw new AssertionError(obj);\n  ^\nAssertionError: Garam\n2 !== 1500\nNode.js v22');
  const long = condense(`first ${'x'.repeat(5000)} last`, 100);
  assert.ok(long.length <= 100 && long.startsWith('first') && long.endsWith('last'));
});

test('repair: a large, mostly blank file is repaired, and only the new line is in the command', async () => {
  const big = `keep\n1\n${'\n'.repeat(300_000)}end`;
  await withRepair([reply([[2, '2']])], async (s) => {
    const r = await s.go(['v.txt']);
    assert.deepEqual([r.status, r.attempts, r.after], ['repaired', 1, 'pass']);
    assert.equal(s.read('v.txt'), big.replace('1', '2'));
    const sent = readFileSync(path.join(s.dir, '0003.request.json'), 'utf8');
    assert.ok(sent.length < 3000 && !sent.includes(Buffer.from('keep').toString('base64')));
  }, { files: { 'v.txt': big }, tests: 'sed -n 2p v.txt | grep -qx 2 && [ "$(wc -l < v.txt)" -eq 300002 ] && tail -c 3 v.txt | grep -q end' });
});

test('repair: the tested copy holds exactly what would be applied, at every place in a file', async () => {
  for (const text of ['a\nb\nc\n', 'a\nb\nc', 'a\r\n\r\nb\r\nc', 'a', '\n\na\n\n']) {
    const w = places({ "it's.txt": text });
    try {
      const src = numberedSource(Workspace.open(w.root), ["it's.txt"]);
      const ids = Object.keys(src.lines).map(Number);
      for (const pick of [...ids.map((i) => [i]), ids, [...ids].reverse()]) {
        for (const line of ['new "$x" é', '']) {
          const edits = pick.map((i) => [i, line]);
          const r = await runCommand(w.p, testInCopy("base64 < \"it's.txt\"", src, edits), { wrap: open });
          assert.equal(r.exit_code, 0, r.output);
          assert.equal(Buffer.from(r.output, 'base64').toString(), applyLines(src, edits).get("it's.txt"), JSON.stringify([text, edits]));
        }
      }
    } finally {
      w.cleanup();
    }
  }
});

test('repair: a secret in long test output is recognised before the output is shortened', async () => {
  // The secret straddles the place where the last 1500 characters begin.
  const tests = `head -c 3000 /dev/zero | tr '\\0' x; printf ' %s ' ${CANARY.github}; head -c ${1500 - CANARY.github.length + 4} /dev/zero | tr '\\0' y; exit 1`;
  await withRepair([reply('no'), reply('no'), reply('no'), reply([[2, '3']])], async (s) => {
    const r = await s.go(['v.txt']);
    const all = JSON.stringify([s.provider.requests, r.reasons]);
    assert.equal(r.status, 'not-found');
    assert.equal(all.includes(CANARY.github.slice(8, 30)), false);
  }, { tests });
});

test('commands: one that cannot start is reported, and the helper goes on', async () => {
  await withRepair([], async (s) => {
    const c = s.session.o.commands;
    const signal = new AbortController().signal;
    const r = await c.wait(c.start(`: ${'x'.repeat(4_000_000)}`), signal);
    assert.equal(r.exit_code, null);
    assert.match(r.output, /could not start/);
    assert.equal((await c.wait(c.start('echo ok'), signal)).output, 'ok\n');
  });
});
