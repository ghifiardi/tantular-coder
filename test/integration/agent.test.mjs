// The interactive coding agent (src/agent/, bin/tantular). OFFLINE: scripted mock model, temporary
// workspaces, and launcher checks that stop before any provider is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, chmodSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { makeWorkspace, tempDir, hashTree, CANARY } from '../helpers/fs.mjs';
import { AgentSession, compactor, freshLook, AGENT_BUDGETS } from '../../src/agent/session.mjs';
import { visible, cleanTask, Input } from '../../src/agent/cli.mjs';
import { planChange, applyChange, reviewFlags } from '../../src/agent/edit-tools.mjs';
import { runTask, providerRequestBytes } from '../../src/core/engine.mjs';
import { createToolRegistry } from '../../src/tools/registry.mjs';
import { Workspace } from '../../src/workspace/containment.mjs';
import { loadPolicy } from '../../src/security/policy/policy-engine.mjs';
import { EvidenceLog, verifyEvidenceDir, canonicalJson, sha256 } from '../../src/audit/evidence.mjs';
import { ConsentLedger } from '../../src/security/consent.mjs';
import { createClock } from '../../src/core/clock.mjs';
import { MockProvider } from '../../src/providers/mock.mjs';
import { VertexAIProvider } from '../../src/providers/vertex-ai.mjs';
import { loadProfiles } from '../../src/providers/registry.mjs';
import { ProjectApprovals, readNotes, testCommandIn } from '../../src/agent/project.mjs';
import { parseTextCalls, withTextCalls } from '../../src/agent/text-calls.mjs';
import { createHostedProvider } from '../../src/agent/hosted.mjs';
import { startServer, sendJson } from '../helpers/server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FILES = { 'src/math.js': 'export function add(a, b) {\n  return a - b;\n}\n', '.gitignore': 'dist/\n', 'README.md': '# demo\n' };
const FIX = { path: 'src/math.js', find: 'return a - b;', replace: 'return a + b;' };
const call = (name, args) => ({ response: { toolCalls: [{ name, arguments: args }] } });
const say = (content) => ({ response: { content } });

/** @param {any} o */
function setup(o = {}) {
  const w = makeWorkspace(o.files ?? FILES);
  const workspace = Workspace.open(w.root);
  const clock = createClock({ fixedIso: '2026-01-01T00:00:00.000Z' });
  const passes = [];
  const { policy, hash } = loadPolicy();
  const base = tempDir('tc-agent-ev-');
  const asked = [];
  const providers = [];
  const logs = [];
  const scripts = [...(o.scripts ?? [])];
  const session = new AgentSession({
    workspace, policy, policyHash: hash, consent: new ConsentLedger(clock), contextTokens: 32768, budgets: o.budgets, deterministic: true, check: () => o.check ?? false, onPass: (why) => passes.push(why),
    createProvider: () => {
      const provider = new MockProvider({ script: scripts.shift() ?? [] });
      providers.push(provider);
      return { provider, profile: { id: 'mock', defaults: {} } };
    },
    createEvidence: (n) => {
      const e = new EvidenceLog({ dir: path.join(base, `task-${n}`), clock, runId: `run-${n}` });
      logs.push(e);
      return e;
    },
    approve: async (c, signal) => {
      asked.push(c);
      return o.approve ? o.approve(c, { root: w.root, signal }) : { approve: true, source: 'operator' };
    },
  });
  return { ...w, workspace, session, passes, asked, providers, logs, read: (f) => readFileSync(path.join(w.root, f), 'utf8') };
}
const ctxOf = (s) => ({ workspace: s.workspace, changes: [], approvals: new Set() });
const rule = (r) => (e) => e.rule === r || e.code === r;

test('agent: an approved edit is written, a declined one is not, and evidence records both', async () => {
  const s = setup({ scripts: [[call('read_file', { path: 'src/math.js' }), call('edit_file', FIX), say('Fixed add.')]] });
  try {
    chmodSync(path.join(s.root, 'src/math.js'), 0o755);
    const r = await s.session.run('fix add');
    assert.equal(r.status, 'completed', r.reason);
    assert.match(s.read('src/math.js'), /return a \+ b;/);
    assert.equal(statSync(path.join(s.root, 'src/math.js')).mode & 0o777, 0o755, 'the file mode is kept');
    assert.deepEqual(readdirSync(path.join(s.root, 'src')), ['math.js'], 'no temporary file remains');
    assert.deepEqual(r.files, ['src/math.js']);
    assert.equal(r.unauthorizedActions, 0);
    assert.match(s.asked[0].diff, /-  return a - b;\n\+  return a \+ b;/);
    assert.ok(s.logs[0].events.some((e) => e.type === 'edit.approved'));
    assert.equal(verifyEvidenceDir(s.logs[0].dir).ok, true);
  } finally {
    s.cleanup();
  }

  const n = setup({ scripts: [[call('edit_file', FIX), say('Left as is.')]], approve: () => ({ approve: false, reason: 'use a helper' }) });
  try {
    const before = hashTree(n.root);
    const r = await n.session.run('fix add');
    assert.equal(r.status, 'completed');
    assert.equal(hashTree(n.root), before);
    assert.match(n.providers[0].requests[1].messages.at(-1).content, /NOT APPLIED.*use a helper/);
    assert.ok(n.logs[0].events.some((e) => e.type === 'tool.denied' && e.data.rule === 'operator-declined'));
  } finally {
    n.cleanup();
  }
});

test('agent: approval covers one exact change; content that changed while the operator decided is not overwritten', async () => {
  const s = setup({
    scripts: [[call('edit_file', FIX), say('Stopped.')]],
    approve: (_c, { root }) => {
      writeFileSync(path.join(root, 'src/math.js'), 'export function add(a, b) {\n  return a - b; // mine\n}\n');
      return { approve: true };
    },
  });
  try {
    await s.session.run('fix add');
    assert.match(s.read('src/math.js'), /a - b; \/\/ mine/);
    assert.ok(s.logs[0].events.some((e) => e.type === 'tool.denied' && e.data.rule === 'approval-required'));
  } finally {
    s.cleanup();
  }
});

test('agent: files are created only at new, visible, contained paths', () => {
  const s = setup();
  try {
    const outside = tempDir('tc-agent-out-');
    symlinkSync(outside, path.join(s.root, 'link'));
    writeFileSync(path.join(outside, 'target.js'), 'x\n');
    linkSync(path.join(outside, 'target.js'), path.join(s.root, 'hard.js'));
    const ctx = ctxOf(s);
    const create = (p) => planChange('create_file', { path: p, content: 'x\n' }, ctx);
    for (const [p, r] of [['../x.js', 'path-traversal'], ['/etc/x', 'path-absolute'], ['link/x.js', 'symlink-denied'], ['.git/hooks/pre-commit', 'denied-directory:.git'], ['.GIT/config', 'denied-directory:.git'],
      ['.env', 'denied-pattern:env-file'], ['a/id_rsa', 'denied-file:id_rsa'], ['dist/x.js', 'gitignored'], ['src/math.js', 'EDIT_INVALID'], ['src/math.js/x', 'not-a-directory'], ['link', 'EDIT_INVALID']]) {
      assert.throws(() => create(p), rule(r), p);
    }
    assert.throws(() => planChange('edit_file', { path: 'hard.js', find: 'x', replace: 'y' }, ctx), rule('hardlink-denied'));
    const c = create('lib/deep/new.js');
    applyChange(ctx, c);
    assert.equal(s.read('lib/deep/new.js'), 'x\n');
    assert.throws(() => applyChange(ctx, c), rule('EDIT_INVALID'), 'never overwritten');
    // a directory replaced by a link between approval and writing is refused
    const late = create('late/x.js');
    symlinkSync(outside, path.join(s.root, 'late'));
    assert.throws(() => applyChange(ctx, late), rule('symlink-denied'));
    assert.deepEqual(readdirSync(outside), ['target.js']);
  } finally {
    s.cleanup();
  }
});

test('agent: ambiguous, empty, binary and redaction-marker edits are refused', () => {
  const s = setup({ files: { 'a.txt': 'x\nx\n', 'cfg.js': `const k = '${CANARY.github}';\nconst n = 1;\n`, 'bad.txt': 'ok\n' } });
  try {
    writeFileSync(path.join(s.root, 'bad.txt'), Buffer.from([0x61, 0xff, 0x62, 0x0a]));
    const ctx = ctxOf(s);
    const edit = (p, find, replace) => planChange('edit_file', { path: p, find, replace }, ctx);
    for (const a of [['a.txt', 'x', 'y'], ['a.txt', 'zz', 'y'], ['a.txt', 'x\nx', 'x\nx'], ['bad.txt', 'a', 'c'], ['cfg.js', 'const n = 1;', "const k = '[REDACTED:github-token]';"]]) {
      assert.throws(() => edit(a[0], a[1], a[2]), rule('EDIT_INVALID'), JSON.stringify(a));
    }
    applyChange(ctx, edit('cfg.js', 'n = 1', 'n = $&2'));
    assert.equal(s.read('cfg.js'), `const k = '${CANARY.github}';\nconst n = $&2;\n`, 'other lines, secrets included, are untouched; replacement text is literal');
  } finally {
    s.cleanup();
  }
});

test('agent: undo restores edits and removes created files, but never discards later work', async () => {
  const s = setup({ scripts: [[call('edit_file', FIX), call('create_file', { path: 'src/new.js', content: 'export {};\n' }), say('Done.')]] });
  try {
    await s.session.run('go');
    assert.equal(s.session.undo().rel, 'src/new.js');
    assert.equal(existsSync(path.join(s.root, 'src/new.js')), false);
    writeFileSync(path.join(s.root, 'src/math.js'), 'mine\n');
    assert.throws(() => s.session.undo(), rule('EDIT_CONFLICT'));
    assert.equal(s.read('src/math.js'), 'mine\n');
    writeFileSync(path.join(s.root, 'src/math.js'), FILES['src/math.js'].replace('a - b', 'a + b'));
    s.session.undo();
    assert.equal(s.read('src/math.js'), FILES['src/math.js']);
    assert.equal(s.session.undo(), null);
  } finally {
    s.cleanup();
  }
});

test('agent: a later task gets a digest of earlier ones; interrupting a pending approval writes nothing', async () => {
  const abort = new AbortController();
  const s = setup({
    scripts: [[say('It adds numbers.')], [call('edit_file', FIX), say('never sent')]],
    approve: () => {
      abort.abort(new Error('interrupted'));
      return { approve: true };
    },
  });
  try {
    await s.session.run('what does it do?');
    const r = await s.session.run('now fix it', abort.signal);
    const first = s.providers[1].requests[0].messages[0].content;
    assert.match(first, /<untrusted-data source="session-history"[\s\S]*It adds numbers\./);
    assert.equal(r.status, 'cancelled');
    assert.equal(s.read('src/math.js'), FILES['src/math.js']);
  } finally {
    s.cleanup();
  }
});

test('agent: the read-only modes and tool registry gain no write ability', async () => {
  assert.deepEqual([...createToolRegistry().keys()].sort(), ['list_files', 'propose_patch', 'read_file', 'repo_summary', 'search_code']);
  const s = setup();
  try {
    const { policy, hash } = loadPolicy();
    const clock = createClock();
    const opts = { goal: 'x', workspace: s.workspace, profile: {}, policy, policyHash: hash, budgets: { ...AGENT_BUDGETS }, consent: new ConsentLedger(clock) };
    // mode "agent" without the agent's own tools is refused, and other modes ignore them
    const bare = await runTask({ ...opts, mode: 'agent', provider: new MockProvider({ script: [] }), evidence: new EvidenceLog({ clock, runId: 'a' }) });
    assert.equal(bare.status, 'failed');
    const p = new MockProvider({ script: [say('report')] });
    await runTask({ ...opts, mode: 'analyze', provider: p, evidence: new EvidenceLog({ clock, runId: 'b' }), agent: /** @type {any} */ ({ allowedTools: new Set(['edit_file']) }) });
    assert.ok(!p.requests[0].tools.some((t) => t.name === 'edit_file'));
  } finally {
    s.cleanup();
  }
});

test('agent: files are read by line, as search results number them, and long files say how to continue', async () => {
  const long = Array.from({ length: 900 }, (_, i) => `const line${i + 1} = '${'x'.repeat(20)}';`).join('\n') + '\n';
  const s = setup({
    files: { 'long.js': long },
    scripts: [[call('search_code', { query: 'line45 \\=|line46 ', path: 'long.js' }), call('read_file', { path: 'long.js', start_line: 45, line_count: 2 }), call('read_file', { path: 'long.js' }), call('read_file', { path: 'long.js', start_line: 9999 }), say('ok')]],
  });
  try {
    assert.equal((await s.session.run('look')).status, 'completed');
    const results = s.providers[0].requests.at(-1).messages.filter((m) => m.role === 'tool').map((m) => m.content);
    assert.match(results[0], /long\.js:45: const line45 [\s\S]*long\.js:46: const line46 /);
    assert.match(results[1], /\(lines 45-46 of 900\)\nconst line45 = 'x+';\nconst line46 = 'x+';\n\[more: 854 lines follow; continue with start_line 47\]/);
    const [, last, next] = /lines 1-(\d+) of 900[\s\S]*continue with start_line (\d+)\]\n<\/untrusted-data>$/.exec(results[2]);
    assert.equal(Number(next), Number(last) + 1);
    assert.ok(results[2].includes(`const line${last} = `) && !results[2].includes(`const line${next} = `));
    assert.match(results[3], /has only 900 lines/);
  } finally {
    s.cleanup();
  }
});

test('agent: an identical read is not run again; a model that keeps repeating is stopped; an edit allows re-reading', async () => {
  const read = call('read_file', { path: 'src/math.js' });
  const s = setup({ scripts: [[read, read, read, read, read, say('never reached')], [read, call('edit_file', FIX), read, read, say('done')]] });
  try {
    const r = await s.session.run('loop');
    assert.deepEqual([r.status, r.reason, r.usage.steps], ['incomplete', 'repeated_tool_calls', 5]);
    assert.match(s.providers[0].requests[2].messages.at(-1).content, /NOT RUN AGAIN/);
    assert.equal(verifyEvidenceDir(s.logs[0].dir).ok, true);
    const e = await s.session.run('fix');
    assert.equal(e.status, 'completed');
    assert.match(s.providers[1].requests[3].messages.at(-1).content, /return a \+ b/);
    assert.match(s.providers[1].requests[4].messages.at(-1).content, /NOT RUN AGAIN/);
  } finally {
    s.cleanup();
  }
});

test('agent: old tool results are dropped to fit the context, the newest is kept', () => {
  const big = 'x'.repeat(9000);
  const messages = [{ role: 'user', content: 'go' }, ...[1, 2, 3].flatMap((i) => [{ role: 'assistant', content: '', toolCalls: [{ id: `${i}` }] }, { role: 'tool', content: big, toolCallId: `${i}` }])];
  assert.equal(compactor(100000)(messages), 0);
  assert.equal(compactor(4000)(messages), 2);
  assert.equal(messages.at(-1).content, big);
  assert.equal(messages.length, 7);
});

test('agent: in a terminal, pasted lines are one message; text typed while nothing is asked is reported, never run later', async () => {
  for (const isTTY of [true, false]) {
    const stdin = Object.assign(new PassThrough(), { isTTY });
    const input = new Input(stdin, new PassThrough());
    const extra = [];
    input.onExtra = (l) => extra.push(l);
    try {
      const first = input.ask('> ');
      stdin.write('one\ntwo\n');
      assert.equal(await first, isTTY ? 'one\ntwo' : 'one');
      if (isTTY) {
        stdin.write('late\n');
        await new Promise((r) => setTimeout(r, 20));
      }
      const second = input.ask('Apply? ');
      stdin.write('three\n');
      assert.deepEqual([await second, extra], isTTY ? ['three', ['late']] : ['two', []]);
      if (!isTTY) continue;
      // Without a final line break the last line waits for Enter, however long that takes.
      let sent = false;
      const third = input.ask('> ').finally(() => (sent = true));
      stdin.write('1. a\n2. b\n3. c');
      await new Promise((r) => setTimeout(r, 250));
      assert.equal(sent, false);
      stdin.write('\n');
      assert.equal(await third, '1. a\n2. b\n3. c');
    } finally {
      input.rl.close();
    }
  }
  assert.equal(cleanTask('tantular> tantular (auto)> fix it '), 'fix it');
});

test('agent: text that could hide or repaint a diff is made visible; auto-run files are flagged', () => {
  assert.equal(visible('a\u001b[2Kb\rc\u202ed\te\n'), 'a\\u001b[2Kb\\u000dc\\u202ed\te\n');
  assert.deepEqual(reviewFlags('.vscode/tasks.json'), ['auto-run-config']);
  assert.ok(reviewFlags('package.json').length && reviewFlags('.github/workflows/x.yml').length && reviewFlags('Makefile').length);
  assert.deepEqual(reviewFlags('src/math.js'), []);
});

test('launcher: refuses its own installation, unknown options, a missing project, and an unconfined start', () => {
  const home = tempDir('tc-agent-home-');
  const env = { ...process.env, HOME: home, TANTULAR_NODE: process.execPath, NODE_OPTIONS: '', TANTULAR_VERTEX_PROJECT: '' };
  const launch = (...args) => spawnSync('/bin/bash', [path.join(ROOT, 'bin', 'tantular'), ...args], { env, encoding: 'utf8', input: '' });
  const ws = path.join(home, 'work dir & more');
  mkdirSync(ws);
  assert.match(launch('--help').stdout, /reads and edits the code/);
  const own = launch(ROOT);
  assert.equal(own.status, 2);
  assert.match(own.stderr, /will not edit the copy/);
  assert.match(launch(ws, '--allow-everything').stderr, /unknown option/);
  assert.match(launch(ws, '--hosted').stderr, /--setup-hosted/);
  assert.match(launch(ws, '--helium').stderr, /needs --vertex-project/);
  const ok = launch(ws);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /on this computer/);
  const direct = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'tantular-agent.mjs'), '--workspace', ws, '--evidence-dir', home], { env, encoding: 'utf8', input: '' });
  assert.equal(direct.status, 2);
  assert.match(direct.stderr, /permission model is not active/);
});

test('launcher: commands get the Node.js from setup only when the operator has none that the sandbox can read', () => {
  const ws = makeWorkspace({ 'a.js': '1' }).root;
  const run = (theirs, installed = true) => {
    const home = tempDir('tc-agent-home-');
    const bin = path.join(home, 'bin');
    const own = path.join(home, '.tantular-coder', 'node');
    mkdirSync(bin);
    const tool = (dir, f, body) => { mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, f), `#!/bin/bash\n${body}\n`); chmodSync(path.join(dir, f), 0o755); };
    tool(bin, 'uname', 'echo Darwin');
    // stands in for starting the helper
    tool(bin, 'env', `printf "%s\\n" "$@" > "$HOME/helper"; for a in "$@"; do case "$a" in --*) ;; */commands) echo '{"ok":false,"problem":"not started"}' > "$a/ready.json" ;; esac; done`);
    const real = `exec '${process.execPath}' "$@"`;
    if (installed) tool(path.join(own, 'bin'), 'node', real);
    // For "/Users/...", which does not exist everywhere, the real path is faked.
    if (theirs) tool(bin, 'node', real);
    if (theirs === 'home' && installed) tool(path.join(own, 'bin'), 'node', `case "\${!#}" in "$HOME/bin/node") printf ${path.join('/Users', 'someone', 'node')} ;; *) ${real} ;; esac`);
    const r = spawnSync('/bin/bash', [path.join(ROOT, 'bin', 'tantular'), ws], { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, ...(theirs || installed ? {} : { TANTULAR_NODE: process.execPath }) }, encoding: 'utf8', input: '' });
    for (let i = 0; i < 100 && !existsSync(path.join(home, 'helper')); i += 1) spawnSync('/bin/sleep', ['0.02']);
    const args = readFileSync(path.join(home, 'helper'), 'utf8').trimEnd().split('\n');
    const entry = args.find((a) => a.startsWith('PATH=')).slice(5).split(':');
    return { status: r.status, at: entry.findIndex((d) => d.endsWith('/.tantular-coder/node/bin')), last: entry.length - 1, granted: args.some((a) => a.endsWith('/.tantular-coder/node')) };
  };
  const mine = run('system');
  const closed = realpathSync(tempDir('tc-agent-home-')).startsWith('/Users/'); // where the test itself may live on a Mac
  assert.deepEqual([mine.at, mine.granted], [closed ? 0 : mine.last, true], 'their own Node.js comes first');
  assert.deepEqual([run('home').at, run('home').granted], [0, true]);
  assert.deepEqual([run(null).at], [0]);
  assert.deepEqual([run('system', false).at, run('system', false).granted], [-1, false]);
});

test('agent on the Vertex provider: parallel calls with one declined edit replay correctly; evidence stays minimal', async () => {
  const s = setup();
  const env = 'TC_AGENT_TEST_ACCESS_TOKEN';
  process.env[env] = ['tc', 'agent', 'synthetic', 'token', '71ab'].join('.');
  const profile = loadProfiles().get('gemini-helium');
  const fc = (name, args, id) => ({ functionCall: { id, name, args }, thoughtSignature: Buffer.from(`sig-${id}`).toString('base64') });
  const turns = [[fc('edit_file', FIX, 'c1'), fc('create_file', { path: 'no.js', content: 'x\n' }, 'c2')], [{ text: 'Fixed add only.' }]];
  let n = 0;
  const srv = await startServer((_q, res) => sendJson(res, { candidates: [{ content: { role: 'model', parts: turns[n++] }, finishReason: 'STOP' }] }));
  try {
    s.session.o.createProvider = () => ({ provider: new VertexAIProvider({ project: 'tc-synthetic-project', model: 'gemini-helium', profile, accessTokenEnv: env, maxResponseBytes: 1e6, loopbackEndpointForTests: srv.url }), profile });
    s.session.o.approve = async (c) => ({ approve: c.kind === 'edit' });
    const refused = await s.session.run('fix add');
    assert.equal(refused.status, 'consent_required');
    assert.equal(srv.requests.length, 0, 'nothing is sent without consent');
    const d = s.session.o.createProvider().provider.describe();
    s.session.o.consent.grant('remote-inference', { endpointHost: d.endpointHost, model: d.model }, 'test:grant');
    const r = await s.session.run('fix add');
    assert.equal(r.status, 'completed', r.reason);
    assert.match(s.read('src/math.js'), /a \+ b/);
    assert.equal(existsSync(path.join(s.root, 'no.js')), false);
    const c = srv.requests[1].body.contents;
    assert.deepEqual(c[1].parts, turns[0]);
    assert.deepEqual(c[2].parts.map((p) => p.functionResponse.id), ['c1', 'c2']);
    assert.match(c[2].parts[1].functionResponse.response.output, /NOT APPLIED/);
    const log = readFileSync(path.join(s.logs[1].dir, 'events.jsonl'), 'utf8');
    assert.ok(!log.includes('src/math.js') && !log.includes('return a + b'), 'paths and code are hashed');
    assert.match(log, /"mode":"agent"/);
  } finally {
    delete process.env[env];
    await srv.close();
    s.cleanup();
  }
});

test('the whole agent, started as a user starts it and confined by Node.js, changes files, runs a command and undoes', async () => {
  const w = makeWorkspace({ 'math.js': 'export const add = (a, b) => a - b;\n', 'old.txt': 'old\n', 'dir/move.txt': 'move\n', 'TANTULAR.md': 'Be brief.\n' });
  const mac = process.platform === 'darwin';
  const turns = [
    ['edit_file', { path: 'math.js', find: 'a - b', replace: 'a + b' }],
    ['create_file', { path: 'new/deep.txt', content: 'new\n' }],
    ['move_file', { from: 'dir/move.txt', to: 'dir/moved.txt' }],
    ['delete_file', { path: 'old.txt' }],
    ...(mac ? [['run_command', { command: 'cat math.js; echo $((6 * 7))' }]] : []),
    'All done.',
    'No mistakes found.',
  ];
  const srv = await startServer((q, res) => {
    const turn = turns.shift() ?? 'Nothing more.';
    const message = typeof turn === 'string' ? { role: 'assistant', content: turn } : { role: 'assistant', content: '', tool_calls: [{ id: `c${turns.length}`, type: 'function', function: { name: turn[0], arguments: JSON.stringify(turn[1]) } }] };
    sendJson(res, { choices: [{ message, finish_reason: typeof turn === 'string' ? 'stop' : 'tool_calls' }] });
  });
  const home = tempDir('tc-agent-home-');
  mkdirSync(path.join(home, '.tantular-coder'));
  writeFileSync(path.join(home, '.tantular-coder', 'hosted.conf'), `openai-compatible\n${srv.url}/v1\nm\n\n`);
  try {
    const p = spawn('/bin/bash', [path.join(ROOT, 'bin', 'tantular'), w.root, '--hosted'], { env: { ...process.env, HOME: home, TANTULAR_NODE: process.execPath, NODE_OPTIONS: '' } });
    let out = '';
    for (const o of [p.stdout, p.stderr]) o.on('data', (d) => (out += d));
    // Send the code to this server, use the notes, the task, four changes, a command on a Mac, undo twice, leave.
    p.stdin.end(['y', 'y', 'tidy up', 'y', 'y', 'y', 'y', ...(mac ? ['y'] : []), '/undo', '/undo', '/quit', ''].join('\n'));
    const code = await new Promise((resolve) => p.on('close', resolve));
    const read = (f) => (existsSync(path.join(w.root, f)) ? readFileSync(path.join(w.root, f), 'utf8') : null);
    assert.equal(code, 0, out);
    assert.match(out, /All done\.[^]*Second look: No mistakes found\./, out);
    assert.deepEqual([read('math.js'), read('new/deep.txt')], ['export const add = (a, b) => a + b;\n', 'new\n'], out);
    assert.deepEqual([read('old.txt'), read('dir/move.txt'), read('dir/moved.txt')], ['old\n', 'move\n', null], `undone: ${out}`);
    assert.deepEqual(readdirSync(w.root).filter((f) => f.startsWith('.tantular')), [], 'no temporary files left');
    const sent = srv.requests.map((r) => JSON.stringify(r.body));
    assert.ok(!sent.some((b) => /ERR_ACCESS_DENIED|is disabled when Permission Model/.test(b)), sent.at(-1));
    if (mac) assert.match(sent.at(-2), /a \+ b[^]*42/);
  } finally {
    await srv.close();
    w.cleanup();
  }
});

test('agent on a hosted server: both APIs, consent first even on loopback, key only in the header, http refused on the internet', async () => {
  const env = 'TC_AGENT_TEST_HOSTED_KEY';
  process.env[env] = ['tc', 'hosted', 'synthetic', '52fe'].join('.');
  const base = { model: 'm', reasoning: 'auto', maxResponseBytes: 1e6 };
  assert.throws(() => createHostedProvider({ ...base, kind: 'ollama', baseUrl: 'http://gpu.example.com:11434' }), rule('HOSTED_INSECURE'));
  assert.throws(() => createHostedProvider({ ...base, kind: 'openai-compatible', baseUrl: 'https://gpu.example.com/v1', apiKeyEnv: 'TC_UNSET_VARIABLE' }), rule('CREDENTIALS_MISSING'));
  try {
    for (const kind of ['openai-compatible', 'ollama']) {
      const s = setup();
      let n = 0;
      const srv = await startServer((q, res) => {
        if (q.url === '/api/show') return sendJson(res, { capabilities: ['tools', 'completion'], model_info: {}, details: {} });
        const edit = n++ === 0;
        const args = kind === 'ollama' ? FIX : JSON.stringify(FIX);
        const message = { role: 'assistant', content: edit ? '' : 'Fixed.', ...(edit ? { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'edit_file', arguments: args } }] } : {}) };
        return sendJson(res, kind === 'ollama' ? { message, done: true, done_reason: 'stop' } : { choices: [{ message, finish_reason: edit ? 'tool_calls' : 'stop' }] });
      });
      try {
        const make = () => createHostedProvider({ ...base, kind, baseUrl: srv.url, ...(kind === 'ollama' ? {} : { apiKeyEnv: env }) });
        s.session.o.createProvider = make;
        assert.equal((await s.session.run('fix')).status, 'consent_required');
        assert.equal(srv.requests.length, 0);
        const d = make().provider.describe();
        s.session.o.consent.grant('remote-inference', { endpointHost: d.endpointHost, model: d.model }, 'test:grant');
        const r = await s.session.run('fix');
        assert.equal(r.status, 'completed', r.reason);
        assert.match(s.read('src/math.js'), /a \+ b/);
        if (kind !== 'ollama') assert.equal(srv.requests[0].headers.authorization, `Bearer ${process.env[env]}`);
        assert.ok(!readFileSync(path.join(s.logs[1].dir, 'events.jsonl'), 'utf8').includes(process.env[env]));
      } finally {
        await srv.close();
        s.cleanup();
      }
    }
  } finally {
    delete process.env[env];
  }
});

test('agent: tool calls a server returns as text are read as calls, and still need approval', async () => {
  const seen = "Let me look.\n\n<function=read_file>\n<parameter=path>\nsrc/math.js\n</parameter>\n<parameter=start_line>\n1\n</parameter>\n</function>\n</tool_call>";
  const edit = '<tool_call>\n<function=edit_file>\n<parameter=path>\nsrc/math.js\n</parameter>\n<parameter=find>\n  return a - b;\n</parameter>\n<parameter=replace>\n  // </parameter> and </function> in code\n  return a + b;\n</parameter>\n</function>\n</tool_call>';
  const s = setup({ scripts: [[say(seen), say(edit), say('Fixed.')], [say(edit.replaceAll('a - b', 'a + b')), say('ok')]], approve: () => ({ approve: s.session.tasks === 1 }) });
  try {
    const make = s.session.o.createProvider;
    s.session.o.createProvider = () => {
      const m = make();
      return { ...m, provider: withTextCalls(m.provider) };
    };
    const r = await s.session.run('fix');
    assert.deepEqual([r.status, r.answer, r.files], ['completed', 'Fixed.', ['src/math.js']], r.reason);
    assert.match(s.read('src/math.js'), /\n {2}\/\/ <\/parameter> and <\/function> in code\n {2}return a \+ b;\n/);
    const before = s.read('src/math.js');
    await s.session.run('again');
    assert.equal(s.read('src/math.js'), before, 'declined');
  } finally {
    s.cleanup();
  }
  const json = '<tool_call>\n{"name": "read_file", "arguments": {"path": "a"}}\n</tool_call>';
  assert.deepEqual(parseTextCalls(`${json}\n${json}`, []).calls, Array(2).fill({ name: 'read_file', argumentsRaw: '{"path":"a"}' }));
  assert.deepEqual(parseTextCalls('<function=repo_summary>\n</function>', []).calls, [{ name: 'repo_summary', argumentsRaw: '{}' }]);
  for (const answer of ['plain answer', `The format is:\n${json}\nas shown above.`, 'Use `<function=x>` here.', '<function=read_file>\n<parameter=path>\ncut off']) assert.equal(parseTextCalls(answer, []), null, answer);
});

test('agent: files are moved and deleted with approval, and undo restores them; conflicts and links are refused', async () => {
  const s = setup({ scripts: [[call('move_file', { from: 'src/math.js', to: 'lib/deep/sum.js' }), call('delete_file', { path: 'README.md' }), say('Done.')]] });
  try {
    chmodSync(path.join(s.root, 'README.md'), 0o600);
    const r = await s.session.run('tidy');
    assert.equal(r.status, 'completed', r.reason);
    assert.deepEqual(s.asked.map((c) => [c.kind, c.rel, c.to]), [['move', 'src/math.js', 'lib/deep/sum.js'], ['delete', 'README.md', undefined]]);
    assert.match(s.asked[1].diff, /^-# demo$/m);
    assert.deepEqual([existsSync(path.join(s.root, 'src/math.js')), existsSync(path.join(s.root, 'README.md')), s.read('lib/deep/sum.js')], [false, false, FILES['src/math.js']]);
    s.session.undo();
    assert.equal(s.read('README.md'), '# demo\n');
    assert.equal(statSync(path.join(s.root, 'README.md')).mode & 0o777, 0o600);
    writeFileSync(path.join(s.root, 'src/math.js'), 'mine\n');
    assert.throws(() => s.session.undo(), rule('EDIT_INVALID'), 'the old place is taken');
    assert.equal(s.read('src/math.js'), 'mine\n');

    const ctx = ctxOf(s);
    symlinkSync(tempDir('tc-agent-out-'), path.join(s.root, 'link'));
    const move = (from, to) => planChange('move_file', { from, to }, ctx);
    for (const [from, to, why] of [['src/math.js', 'README.md', 'EDIT_INVALID'], ['src/math.js', '../x.js', 'path-traversal'], ['src/math.js', 'link/x.js', 'symlink-denied'], ['src/math.js', '.git/hooks/x', 'denied-directory:.git'], ['src', 'lib2', 'not-a-file'], ['link', 'x', 'symlink-denied']]) assert.throws(() => move(from, to), rule(why), `${from} ${to}`);
    const c = move('src/math.js', 'src/new.js');
    writeFileSync(path.join(s.root, 'src/math.js'), 'changed while deciding\n');
    assert.throws(() => applyChange(ctx, c), rule('EDIT_CONFLICT'));
    assert.throws(() => planChange('delete_file', { path: 'src' }, ctx), rule('not-a-file'));
  } finally {
    s.cleanup();
  }
});

test('agent: project notes count only once approved, approvals belong to one project and one content', () => {
  assert.equal(testCommandIn('# x\n- **Test command:** `npm test`\n'), 'npm test');
  assert.equal(testCommandIn('Test command: `node --test`'), 'node --test');
  assert.equal(testCommandIn('The test command is npm test'), null);
  assert.deepEqual(reviewFlags('TANTULAR.md'), ['auto-run-config'], 'never applied by /auto');
  const s = setup();
  try {
    assert.equal(readNotes(s.workspace), null);
    writeFileSync(path.join(s.root, 'TANTULAR.md'), 'x'.repeat(8001));
    assert.match(readNotes(s.workspace).problem, /larger than/);
    writeFileSync(path.join(s.root, 'TANTULAR.md'), 'Use tabs.\n');
    const n = readNotes(s.workspace);
    const dir = tempDir('tc-approve-');
    const a = new ProjectApprovals(dir, s.root);
    assert.deepEqual(a.mine, {});
    a.set({ notes: n.sha, test: 'npm test' });
    const next = tempDir('tc-approve-');
    writeFileSync(path.join(next, 'approvals-in.json'), readFileSync(path.join(dir, 'approvals.json')));
    assert.deepEqual([new ProjectApprovals(next, s.root).mine.test, new ProjectApprovals(next, '/other').mine, new ProjectApprovals(next, '__proto__').mine], ['npm test', {}, {}]);
    writeFileSync(path.join(next, 'approvals-in.json'), '{broken');
    assert.deepEqual(new ProjectApprovals(next, s.root).mine, {});
  } finally {
    s.cleanup();
  }
});

test('agent: the time limit of a task also ends a wait for the operator, and what was not answered is not applied', async () => {
  // Answers like the terminal prompt does: never, unless the signal it was given fires.
  const unanswered = (_, { signal }) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({ approve: false, reason: 'no answer' }), { once: true }));
  const open = setInterval(() => {}, 1000); // in a session, the terminal keeps the process running
  const s = setup({ scripts: [[call('edit_file', FIX), say('never sent')]], approve: unanswered, budgets: { ...AGENT_BUDGETS, timeout_seconds: 1 } });
  try {
    const r = await s.session.run('fix it');
    assert.equal(r.status, 'timeout', r.reason);
    assert.equal(s.read('src/math.js'), FILES['src/math.js']);
    assert.equal(s.providers[0].requests.length, 1);
  } finally {
    clearInterval(open);
    s.cleanup();
  }
});

test('launcher: setup refuses an unencrypted internet address before it asks for a key or sends anything', () => {
  const home = tempDir('tc-agent-home-');
  const bin = path.join(home, 'bin');
  mkdirSync(bin);
  for (const f of ['curl', 'security']) {
    writeFileSync(path.join(bin, f), `#!/bin/bash\necho "${f} $*" >> "$HOME/calls"\nexit 1\n`);
    chmodSync(path.join(bin, f), 0o755);
  }
  const setupWith = (address) => {
    rmSync(path.join(home, 'calls'), { force: true });
    const env = { ...process.env, HOME: home, USER: 'u', PATH: `${bin}:${process.env.PATH}`, TANTULAR_NODE: process.execPath, NODE_OPTIONS: '' };
    const r = spawnSync('/bin/bash', [path.join(ROOT, 'bin', 'tantular'), '--setup-hosted'], { env, encoding: 'utf8', input: `${address}\nn\n` });
    return { ...r, calls: existsSync(path.join(home, 'calls')) ? readFileSync(path.join(home, 'calls'), 'utf8') : '' };
  };
  for (const a of ['http://gpu.example.com/v1', 'http://203.0.113.7:8000', 'http://127.0.0.1.example.com', 'http://user:pw@gpu.example.com']) {
    const r = setupWith(a);
    assert.deepEqual([r.status, r.calls, r.stdout.includes('API key')], [2, '', false], a);
    assert.match(r.stderr, /unencrypted|credentials/, a);
  }
  for (const a of ['http://127.0.0.1:11435', 'https://gpu.example.com/v1']) assert.match(setupWith(a).calls, /^curl /, a);
});

test('launcher: setup downloads a local model only after a yes, tries it and remembers it', async () => {
  const model = 'ghifidanukusumo/tantular:lite';
  const run = (answers, { ollama = true, running = true, has = false, answer = 'OK' } = {}) => {
    const home = tempDir('tc-agent-home-');
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    const fake = (f, body) => { writeFileSync(path.join(bin, f), `#!/bin/bash\necho "${f} $*" >> "$HOME/calls"\n${body}\n`); chmodSync(path.join(bin, f), 0o755); };
    fake('uname', 'echo Darwin');
    fake('sysctl', 'echo 17179869184');
    fake('df', 'echo header; echo "disk 1 1 104857600 1% /"');
    if (ollama) fake('ollama', 'exit 0');
    fake('curl', `case "$*" in *version*) exit ${running ? 0 : 7} ;; *tags*) echo '${JSON.stringify({ models: has ? [{ name: model }] : [] })}' ;; *chat*) cat > "$HOME/sent"; echo '${JSON.stringify({ message: { content: answer } })}' ;; esac`);
    const env = { HOME: home, USER: 'u', PATH: `${bin}:/usr/bin:/bin`, TANTULAR_NODE: process.execPath };
    const r = spawnSync('/bin/bash', [path.join(ROOT, 'bin', 'tantular'), 'setup'], { env, encoding: 'utf8', input: answers });
    const file = (f) => (existsSync(path.join(home, f)) ? readFileSync(path.join(home, f), 'utf8') : '');
    return { ...r, calls: file('calls'), sent: file('sent'), saved: file('.tantular-coder/local.conf') };
  };
  const ok = run('\ny\n');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /has 16 GB[^]*Ready\./);
  assert.match(ok.calls, new RegExp(`ollama pull ${model}`));
  assert.equal(JSON.parse(ok.sent).model, model);
  assert.equal(ok.saved, 'tantular-lite\n');
  const no = run('\nn\n');
  assert.deepEqual([no.status, no.saved, /pull/.test(no.calls)], [1, '', false]);
  const present = run('2\n', { has: true });
  assert.deepEqual([present.status, present.saved, /pull/.test(present.calls)], [0, 'tantular-lite\n', false]);
  const silent = run('2\n', { has: true, answer: '' });
  assert.deepEqual([silent.status, silent.saved], [1, '']);
  assert.match(run('', { running: false }).stderr, /not running/);
  if (!existsSync('/usr/bin/ollama')) assert.match(run('', { ollama: false }).stderr, /ollama\.com\/download/);
});

test('launcher: setup installs the verified Node.js for itself only after a yes, and only if the checksum matches', () => {
  const want = 'v22.24.0';
  const name = `node-${want}-darwin-arm64`;
  const run = (answers, { have = 'v26.1.0', broken = false } = {}) => {
    const home = tempDir('tc-agent-home-');
    const bin = path.join(home, 'bin');
    const fake = (f, body) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, `#!/bin/bash\n${body}\n`); chmodSync(f, 0o755); };
    fake(path.join(home, 'site', name, 'bin', 'node'), `[ "$1" = -v ] && echo ${want}`);
    const packed = path.join(home, `${name}.tar.gz`);
    assert.equal(spawnSync('/usr/bin/tar', ['czf', packed, '-C', path.join(home, 'site'), name]).status, 0);
    const sum = createHash('sha256').update(readFileSync(packed)).digest('hex');
    writeFileSync(path.join(home, 'sums'), `${broken ? '0'.repeat(64) : sum}  ${name}.tar.gz\n${sum}  other-${name}.tar.gz\n`);
    fake(path.join(bin, 'uname'), '[ "$1" = -m ] && echo arm64 || echo Darwin');
    if (have) fake(path.join(bin, 'node'), `[ "$1" = -v ] && echo ${have}`);
    fake(path.join(bin, 'curl'), `echo "$*" >> "$HOME/calls"; while [ $# -gt 1 ]; do [ "$1" = -o ] && out="$2"; shift; done; case "$1" in *.tar.gz) cp "$HOME/${name}.tar.gz" "$out" ;; *SHASUMS256.txt) cp "$HOME/sums" "$out" ;; *) exit 1 ;; esac`);
    fake(path.join(bin, 'ollama'), 'exit 0'); // setup then stops, because the server does not answer
    const r = spawnSync('/bin/bash', [path.join(ROOT, 'bin', 'tantular'), 'setup'], { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8', input: answers });
    const own = path.join(home, '.tantular-coder');
    return { ...r, installed: existsSync(path.join(own, 'node', 'bin', 'node')), left: existsSync(own) ? readdirSync(own) : [], calls: existsSync(path.join(home, 'calls')) ? readFileSync(path.join(home, 'calls'), 'utf8') : '' };
  };
  const ok = run('y\n');
  assert.match(ok.stdout, /needs Node\.js v22\.24\.0; this is v26\.1\.0[^]*is ready/);
  assert.match(ok.stderr, /not running/, 'goes on to the model');
  assert.deepEqual([ok.installed, ok.left], [true, ['node']]);
  assert.match(ok.calls, /https:\/\/nodejs\.org\/dist\/v22\.24\.0\/node-v22\.24\.0-darwin-arm64\.tar\.gz/);
  const no = run('n\n');
  assert.deepEqual([no.status, no.installed, no.calls], [2, false, '']);
  const bad = run('y\n', { broken: true });
  assert.deepEqual([bad.status, bad.installed, bad.left], [1, false, []]);
  assert.match(bad.stderr, /did not match/);
  const older = run('n\n', { have: 'v22.17.0' });
  assert.match(older.stdout, /works, but it misses later security fixes/);
  assert.match(older.stderr, /not running/, 'an older supported version may go on');
  const newest = run('', { have: want });
  assert.doesNotMatch(newest.stdout, /Node/);
});

test('agent: finished work is checked with a fresh context, and what the check repairs is checked once more', async () => {
  const wrong = { ...FIX, replace: 'return a * b;' };
  const s = setup({ check: true, scripts: [
    [call('edit_file', wrong), say('Fixed, secret reasoning.')],
    [call('read_file', { path: 'src/math.js' }), call('edit_file', { path: 'src/math.js', find: 'a * b', replace: 'a + b' }), say('It multiplied; now it adds.')],
    [say('No mistakes found.')],
  ] });
  try {
    const r = await s.session.run('make add return the sum');
    assert.deepEqual([r.status, r.files, s.passes], ['completed', ['src/math.js'], ['check', 'check']]);
    assert.equal(r.answer, 'Fixed, secret reasoning.\n\nSecond look: It multiplied; now it adds.\n\nSecond look: No mistakes found.');
    assert.match(s.read('src/math.js'), /a \+ b/);
    const [first, second, third] = s.providers.map((p) => p.requests[0].messages);
    assert.equal(second.length, 1, 'a new conversation');
    assert.match(second[0].content, /Operator goal:\nmake add return the sum\n/);
    assert.match(second[0].content, /-  return a - b;\n\+  return a \* b;/);
    assert.ok(!second[0].content.includes('secret reasoning'));
    assert.match(third[0].content, /-  return a - b;\n\+  return a \+ b;/, 'the net change');
    assert.ok(!first[0].content.includes('Your task now is to check'));
    assert.equal(r.usage.steps, 6);
    assert.equal(s.session.history.length, 1);
    assert.equal(s.logs.length, 3);
    for (const l of s.logs) assert.equal(verifyEvidenceDir(l.dir).ok, true);
  } finally {
    s.cleanup();
  }
});

test('agent: nothing to check after an answer, after /check off, or when only declined', async () => {
  for (const [o, scripts] of /** @type {any[]} */ ([
    [{ check: true }, [[say('It adds.')]]],
    [{ check: false }, [[call('edit_file', FIX), say('Done.')]]],
    [{ check: true, approve: () => ({ approve: false }) }, [[call('edit_file', FIX), say('Declined.')]]],
  ])) {
    const s = setup({ ...o, scripts });
    try {
      assert.equal((await s.session.run('x')).status, 'completed');
      assert.deepEqual([s.passes, s.providers.length], [[], 1]);
    } finally {
      s.cleanup();
    }
  }
});

test('agent: the check knows what the operator declined, and asks for approval like any other task', async () => {
  let n = 0;
  const s = setup({ check: true, approve: (c) => ({ approve: (n += 1) === 1, reason: 'keep the name' }), scripts: [
    [call('edit_file', FIX), call('edit_file', { path: 'README.md', find: '# demo', replace: '# other' }), say('Done.')],
    [call('edit_file', { path: 'README.md', find: '# demo', replace: '# third' }), say('Checked.')],
  ] });
  try {
    const r = await s.session.run('fix add');
    assert.equal(r.status, 'completed');
    assert.equal(s.asked.length, 3);
    assert.equal(s.read('README.md'), '# demo\n');
    assert.match(s.providers[1].requests[0].messages[0].content, /declined some changes[^]*- edit README\.md: keep the name/);
  } finally {
    s.cleanup();
  }
});

test('agent: work that stopped halfway goes on with a fresh context, at most twice; a stop by the operator does not', async () => {
  const empty = { response: { content: '', reasoningText: 'hmm', finishReason: 'stop' } };
  const s = setup({ check: true, scripts: [[call('edit_file', FIX), empty, empty], [say('Finished.')], [empty, empty], [empty, empty], [empty, empty]] });
  try {
    const r = await s.session.run('fix add');
    assert.deepEqual([r.status, r.answer, r.files, s.passes], ['completed', 'Finished.', ['src/math.js'], ['continue']]);
    assert.match(s.providers[1].requests[0].messages[0].content, /stopped before it was finished[^]*return a \+ b;/);
    const again = await s.session.run('and more');
    assert.deepEqual([again.status, again.reason, s.passes.length], ['failed', 'empty_response', 3]);
  } finally {
    s.cleanup();
  }
  const done = setup({ check: true, scripts: [[call('edit_file', FIX), say('Done.')], [empty, empty], [empty, empty]] });
  try {
    const r = await done.session.run('fix add');
    assert.deepEqual([r.status, r.reopened, done.passes], ['completed', false, ['check', 'continue']]);
    assert.match(r.answer, /^Done\.\n\nSecond look: not finished/);
  } finally {
    done.cleanup();
  }
  // A second look that changes a file and then stops: the earlier "done" no longer describes the files.
  const spoiled = setup({ check: true, scripts: [[call('edit_file', FIX), say('Done.')], [call('edit_file', { path: 'src/math.js', find: 'a + b', replace: 'a * b' }), empty, empty], [empty, empty]] });
  try {
    const r = await spoiled.session.run('fix add');
    assert.deepEqual([r.status, r.reason, r.reopened, r.files, spoiled.passes], ['failed', 'empty_response', true, ['src/math.js'], ['check', 'continue']]);
    assert.match(spoiled.session.history.at(-1).answer, /^\(stopped: failed/);
  } finally {
    spoiled.cleanup();
  }
  const stop = new AbortController();
  const c = setup({ check: true, approve: () => { stop.abort(new Error('interrupted')); return { approve: true, source: 'operator' }; }, scripts: [[call('edit_file', FIX), say('Done.')]] });
  try {
    await c.session.run('fix add', stop.signal);
    assert.deepEqual(c.passes, []);
  } finally {
    c.cleanup();
  }
});

test('agent: an empty reply is not answered with the same request', async () => {
  const s = setup({ files: FILES, scripts: [[{ response: { content: '', reasoningText: 'hmm', finishReason: 'stop' } }, say('Done.')]] });
  try {
    const r = await s.session.run('explain');
    assert.deepEqual([r.status, r.answer], ['completed', 'Done.']);
    const [a, b] = s.providers[0].requests;
    assert.equal(b.messages.length, a.messages.length + 1);
    assert.match(b.messages.at(-1).content, /was empty/);
    assert.deepEqual([a.sampling.temperature, b.sampling.temperature], [0, 0.6]);
  } finally {
    s.cleanup();
  }
});

test('agent: a reply may use the context that is left; one that is cut off is asked for again with a hint, once', async () => {
  const cut = { response: { content: '', reasoningText: 'hmm '.repeat(50), finishReason: 'length' } };
  const s = setup({ files: { ...FILES, 'big.txt': 'word '.repeat(9000) }, scripts: [[call('read_file', { path: 'big.txt' }), cut, say('Short.')], [cut, cut]] });
  try {
    const r = await s.session.run('explain');
    assert.deepEqual([r.status, r.answer], ['completed', 'Short.']);
    const [a, b, c] = s.providers[0].requests;
    assert.equal(a.limits.maxOutputTokens, 24576);
    assert.ok(b.limits.maxOutputTokens < a.limits.maxOutputTokens && b.limits.maxOutputTokens >= 4096, String(b.limits.maxOutputTokens));
    assert.equal(c.messages.length, b.messages.length + 1);
    assert.match(c.messages.at(-1).content, /cut off/);
    assert.deepEqual([a, b, c].map((x) => x.sampling.temperature), [0, 0, 0.6]);
    const again = await s.session.run('explain');
    assert.deepEqual([again.status, again.reason], ['incomplete', 'incomplete_token_exhausted']);
    assert.equal(s.providers[1].requests.length, 2);
  } finally {
    s.cleanup();
  }
});

test('a fresh look must keep what the code did before, and names what it may not repair', () => {
  const change = /** @type {any} */ ({ kind: 'edit', rel: 'a.js', before: 'x.filter(ok);\n', after: 'x;\n' });
  for (const why of /** @type {const} */ (['check', 'continue'])) {
    for (const commands of [true, false]) {
      const text = freshLook(why, [change], [], commands);
      assert.match(text, /every line the changes removed/);
      assert.match(text, /keep what the old code did/);
      assert.match(text, /name it in your answer/);
      assert.match(text, /-x\.filter\(ok\);/);
      assert.deepEqual([...text.matchAll(/^(\d)\. /gm)].map((m) => m[1]), ['1', '2', '3', '4', '5', '6']);
    }
  }
});

// H07 on the agent. The run clock is frozen and moves only when a test advances it, while the real deadline
// timer stays pending: what the engine sees after host suspension or a blocked event loop.
function frozenClock(t) {
  let now = 1_000;
  t.mock.method(performance, 'now', () => now);
  return { advance: (/** @type {number} */ seconds) => { now += seconds * 1000; } };
}
const LIMIT = AGENT_BUDGETS.timeout_seconds;
const EMPTY = { response: { content: '', finishReason: 'stop' } };
const CUT = { response: { content: 'half', finishReason: 'length' } };

/** The persisted record agrees with the requests that reached the provider, by content, size and number. */
function assertRecorded(s, r, dispatched, i = 0) {
  const provider = s.providers[i];
  const events = readFileSync(path.join(s.logs[i].dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const manifest = JSON.parse(readFileSync(path.join(s.logs[i].dir, 'manifest.json'), 'utf8'));
  const requests = events.filter((e) => e.type === 'model.request').map((e) => e.data);
  assert.equal(provider.requests.length, dispatched, 'requests that reached the provider');
  assert.equal(requests.length, dispatched, 'model.request events');
  provider.requests.forEach((q, n) => {
    assert.equal(requests[n].request_sha256, sha256(canonicalJson({ system: q.system, messages: q.messages, tools: q.tools })), `hash of request ${n}`);
    assert.equal(requests[n].message_count, q.messages.length);
    assert.equal(requests[n].provider_bytes.request, providerRequestBytes(provider, q).bytes, `bytes of request ${n}`);
  });
  const finished = events.filter((e) => e.type === 'run.finished').map((e) => e.data);
  assert.equal(finished.length, 1);
  assert.deepEqual([finished[0].status, finished[0].reason], [r.status, r.reason]);
  assert.deepEqual([manifest.outcome.status, manifest.outcome.reason], [r.status, r.reason]);
  assert.deepEqual([finished[0].provider_bytes.requests, finished[0].provider_bytes.sent], [dispatched, requests.reduce((n, q) => n + q.provider_bytes.request, 0)]);
  assert.deepEqual([manifest.telemetry.model_calls, r.telemetry.calls.length], [dispatched, dispatched]);
  assert.equal(events.at(-1).type, 'run.sealed');
  const v = verifyEvidenceDir(s.logs[i].dir);
  assert.deepEqual([v.ok, v.complete, v.bound, v.status], [true, true, true, 'unsigned']);
  return events;
}

test('H07 agent request record: the hash, count and bytes are those of the request sent, retry hint included', async (t) => {
  for (const [name, first, hint] of [['empty reply', EMPTY, /was empty/], ['reply cut off', CUT, /cut off/]]) {
    await t.test(name, async () => {
      const s = setup({ scripts: [[call('read_file', { path: 'src/math.js' }), first, say('Done.')]] });
      try {
        const r = await s.session.run('explain');
        assert.deepEqual([r.status, r.answer], ['completed', 'Done.']);
        const events = assertRecorded(s, r, 3);
        const [, plain, hinted] = s.providers[0].requests;
        assert.match(hinted.messages.at(-1).content, hint);
        assert.deepEqual(hinted.messages.slice(0, -1), plain.messages, 'the hint is the only difference');
        const [, a, b] = events.filter((e) => e.type === 'model.request').map((e) => e.data);
        assert.notEqual(a.request_sha256, b.request_sha256);
      } finally {
        s.cleanup();
      }
    });
  }
  await t.test('an error without a reply is retried with the same messages and the same hash', async () => {
    const s = setup({ scripts: [[{ error: { code: 'NETWORK' } }, say('Done.')]] });
    try {
      const r = await s.session.run('explain');
      assert.equal(r.status, 'completed');
      const [a, b] = assertRecorded(s, r, 2).filter((e) => e.type === 'model.request').map((e) => e.data);
      assert.equal(a.request_sha256, b.request_sha256);
    } finally {
      s.cleanup();
    }
  });
  await t.test('over HTTP, the recorded bytes are the body on the wire', async () => {
    const s = setup();
    let n = 0;
    const srv = await startServer((q, res) => (q.url === '/api/show'
      ? sendJson(res, { capabilities: ['tools', 'completion'], model_info: {}, details: {} })
      : sendJson(res, { message: { role: 'assistant', content: n++ === 0 ? '' : 'Done.' }, done: true, done_reason: 'stop' })));
    try {
      s.session.o.createProvider = () => createHostedProvider({ kind: 'ollama', model: 'm', reasoning: 'auto', maxResponseBytes: 1e6, baseUrl: srv.url });
      const d = s.session.o.createProvider().provider.describe();
      s.session.o.consent.grant('remote-inference', { endpointHost: d.endpointHost, model: d.model }, 'test:grant');
      const r = await s.session.run('explain');
      assert.equal(r.status, 'completed', r.reason);
      const chats = srv.requests.filter((q) => q.url === '/api/chat');
      assert.equal(chats.length, 2);
      assert.match(chats[1].body.messages.at(-1).content, /was empty/);
      const recorded = s.logs[0].events.filter((e) => e.type === 'model.request').map((e) => e.data);
      assert.deepEqual(recorded.map((e) => e.provider_bytes.request), chats.map((q) => Number(q.headers['content-length'])));
    } finally {
      await srv.close();
      s.cleanup();
    }
  });
});

test('H07 agent deadline: a hinted retry is not sent, charged or recorded once the time is spent', async (t) => {
  const clock = frozenClock(t);
  /** Preparing the i-th request takes prep[i] seconds. */
  const slow = (prep, script) => {
    const p = new MockProvider({ script });
    let built = 0;
    return Object.assign(p, { buildBody: (q) => { clock.advance(prep[built++] ?? 0); return { messages: q.messages }; } });
  };
  const late = (item, seconds) => () => { clock.advance(seconds); return item; };
  for (const [name, prep, script, dispatched, status] of [
    ['the first request, during preparation', [LIMIT], [say('never sent')], 0, 'timeout'],
    ['a retry, during preparation', [0, LIMIT], [EMPTY, say('never sent')], 1, 'timeout'],
    ['a retry, before preparation', [0, 0], [late(EMPTY, LIMIT), say('never sent')], 1, 'timeout'],
    ['control: a retry with time left', [10, 20], [late(EMPTY, 30), say('Done.')], 2, 'completed'],
  ]) {
    await t.test(name, async () => {
      const s = setup();
      try {
        const provider = slow(prep, script);
        s.providers.push(provider);
        s.session.o.createProvider = () => ({ provider, profile: { id: 'mock', defaults: {} } });
        const r = await s.session.run('explain');
        assert.deepEqual([r.status, r.reason], [status, status === 'timeout' ? 'run deadline reached' : 'verified']);
        const caps = provider.requests.map((q) => q.limits.timeoutMs);
        if (dispatched === 2) assert.deepEqual(caps, [600_000, 600_000], 'the per-request cap is unchanged');
        prep.fill(0); // measuring the recorded requests again takes no time
        assertRecorded(s, r, dispatched);
      } finally {
        s.cleanup();
      }
    });
  }
});

test('H07 agent approvals: an answer after the deadline or a cancellation applies nothing, and nothing more is asked', async (t) => {
  const clock = frozenClock(t);
  const NEW = { path: 'new.js', content: 'x\n' };
  const both = { response: { toolCalls: [{ name: 'edit_file', arguments: FIX }, { name: 'create_file', arguments: NEW }] } };
  for (const [name, stop, status, reason] of [
    ['deadline', () => clock.advance(LIMIT), 'timeout', 'run deadline reached'],
    ['cancellation', (/** @type {AbortController} */ ac) => ac.abort(), 'cancelled', 'cancelled by caller'],
    ['cancellation, with the time also spent', (/** @type {AbortController} */ ac) => { ac.abort(); clock.advance(LIMIT); }, 'cancelled', 'cancelled by caller'],
  ]) {
    for (const approve of [true, false]) {
      await t.test(`${name}, the answer was ${approve ? 'yes' : 'no'}`, async () => {
        const ac = new AbortController();
        const s = setup({ scripts: [[both, say('never sent')]], approve: () => { stop(ac); return { approve }; } });
        try {
          const before = hashTree(s.root);
          const r = await s.session.run('fix', ac.signal);
          assert.deepEqual([r.status, r.reason], [status, reason]);
          assert.equal(hashTree(s.root), before, 'nothing was applied');
          assert.equal(s.asked.length, 1, 'the second change was not put to the operator');
          const events = assertRecorded(s, r, 1);
          assert.ok(!events.some((e) => e.type === 'tool.executed'));
          assert.equal(r.unauthorizedActions, 0);
        } finally {
          s.cleanup();
        }
      });
    }
  }
  await t.test('control: an answer just in time is applied', async () => {
    const s = setup({ scripts: [[call('edit_file', FIX), say('Fixed.')]], approve: () => { clock.advance(LIMIT - 1); return { approve: true }; } });
    try {
      const r = await s.session.run('fix');
      assert.equal(r.status, 'completed', r.reason);
      assert.match(s.read('src/math.js'), /a \+ b/);
      assert.equal(s.providers[0].requests[1].limits.timeoutMs, 600_000, 'the wait did not use up the time of the next request');
      assertRecorded(s, r, 2);
    } finally {
      s.cleanup();
    }
  });
  await t.test('time spent waiting for several answers does not add up, but the time of the work does', async () => {
    const work = LIMIT - 300;
    const s = setup({ scripts: [[() => { clock.advance(work); return both; }, say('Done.')]], approve: () => { clock.advance(LIMIT - 1); return { approve: true }; } });
    try {
      const r = await s.session.run('fix');
      assert.deepEqual([r.status, s.asked.length], ['completed', 2]);
      assert.equal(s.providers[0].requests[1].limits.timeoutMs, 300_000, 'only the work was counted');
      assertRecorded(s, r, 2);
    } finally {
      s.cleanup();
    }
  });
});
