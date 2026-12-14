// Phase 1B H02: evidence-directory lifecycle (T25) and filesystem identity and containment (T26).
// Offline and deterministic: temporary fixtures only, the project's OWN trusted CLI, the mock
// provider or a loopback test server. Filesystem-specific cases are SKIPPED, with the reason, when
// the test filesystem cannot exercise them; a skip is never reported as a pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, symlinkSync, chmodSync, lstatSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorkspace, tempDir, hashTree } from '../helpers/fs.mjs';
import { startServer, sendJson } from '../helpers/server.mjs';
import { checkEvidenceLocation, canonicalPath } from '../../src/audit/evidence-location.mjs';
import { EvidenceLog, verifyEvidenceDir } from '../../src/audit/evidence.mjs';
import { Workspace } from '../../src/workspace/containment.mjs';
import { createClock } from '../../src/core/clock.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(ROOT, 'bin', 'tantular-coder.mjs');
const finalReport = [{ response: { content: 'Report: the repository defines add().' } }];
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

/** Expect a PolicyError with the given rule. */
const refuses = (fn, rule) =>
  assert.throws(fn, (e) => {
    assert.equal(e.rule, rule, `expected rule ${rule}, got ${e.rule}: ${e.message}`);
    return true;
  });

/** Snapshot of a directory tree (names, sizes and contents) to prove it was not modified. */
function snapshot(dir) {
  if (!existsSync(dir)) return null;
  const out = {};
  const walk = (d, rel) => {
    for (const n of readdirSync(d).sort()) {
      const p = path.join(d, n);
      const st = lstatSync(p);
      const k = rel ? `${rel}/${n}` : n;
      if (st.isDirectory()) walk(p, k);
      else out[k] = st.isSymbolicLink() ? `link:${k}` : readFileSync(p, 'utf8');
    }
  };
  walk(dir, '');
  return out;
}

/** Probe: does this directory's filesystem fold case? (Not assumed from the platform.) */
function foldsCase(dir) {
  const p = path.join(dir, 'CaseProbe');
  mkdirSync(p);
  try {
    return lstatSync(path.join(dir, 'caseprobe')).ino === lstatSync(p).ino;
  } catch {
    return false;
  } finally {
    rmSync(p, { recursive: true, force: true });
  }
}

/** Probe: does this directory's filesystem treat NFC and NFD names as the same entry? */
function foldsUnicode(dir) {
  const p = path.join(dir, 'café');
  mkdirSync(p);
  try {
    return lstatSync(path.join(dir, 'café')).ino === lstatSync(p).ino;
  } catch {
    return false;
  } finally {
    rmSync(p, { recursive: true, force: true });
  }
}

const flipCase = (p) => {
  const base = path.basename(p);
  const flipped = [...base].map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join('');
  return path.join(path.dirname(p), flipped);
};

/** A fixture: workspace, a fake home and an evidence parent, all in fresh temporary directories. */
function fixture() {
  const w = makeWorkspace({ 'src/a.js': 'export const add = (a, b) => a + b;\n', '.env': 'API_KEY=canary-h02-0000\n' });
  const home = tempDir('tc-h02-home-');
  const evParent = tempDir('tc-h02-ev-');
  return { w, home, evParent, check: (dir, extra = {}) => checkEvidenceLocation({ dir, workspaceRoot: w.root, home, ...extra }) };
}

// ---------------------------------------------------------------- evidence lifecycle (T25)

test('H02 lifecycle: a fresh (absent) location and an existing empty owned directory are accepted', () => {
  const { w, evParent, check } = fixture();
  try {
    const fresh = check(path.join(evParent, 'new-run'));
    assert.equal(fresh.exists, false);
    assert.equal(fresh.dir, path.join(evParent, 'new-run'));
    assert.equal(existsSync(path.join(evParent, 'new-run')), false, 'checking never creates anything');
    mkdirSync(path.join(evParent, 'empty'), { mode: 0o700 });
    assert.equal(check(path.join(evParent, 'empty')).exists, true);
  } finally {
    w.cleanup();
  }
});

test('H02 lifecycle: any non-empty directory is refused and left unmodified (files, hidden files, prior runs, subdirectories)', () => {
  const { w, evParent, check } = fixture();
  try {
    const cases = {
      unrelated: { 'notes.txt': 'keep me' },
      hidden: { '.keep': '' },
      'incomplete-run': { 'events.jsonl': '{"seq":0}\n' },
      'manifest-only': { 'manifest.json': '{}' },
      'completed-run': { 'events.jsonl': '{"seq":0}\n', 'manifest.json': '{"run_id":"earlier"}' },
      subdir: { 'artifacts/x.diff': 'diff' },
    };
    for (const [name, files] of Object.entries(cases)) {
      const dir = path.join(evParent, name);
      for (const [rel, content] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        writeFileSync(path.join(dir, rel), content);
      }
      const before = snapshot(dir);
      refuses(() => check(dir), 'evidence-not-empty');
      refuses(() => new EvidenceLog({ dir, clock: createClock(), runId: 'h02' }), 'evidence-not-empty');
      assert.deepEqual(snapshot(dir), before, `${name}: evidence of another run is untouched`);
    }
  } finally {
    w.cleanup();
  }
});

test('H02 lifecycle: a real earlier run is never reused, appended to or overwritten', () => {
  const dir = path.join(tempDir('tc-h02-prior-'), 'run');
  const clock = createClock({ fixedIso: '2026-01-01T00:00:00.000Z' });
  const first = new EvidenceLog({ dir, clock, runId: 'first' });
  first.record('run.started', {});
  first.seal({ mode: 'test' });
  const before = snapshot(dir);
  refuses(() => new EvidenceLog({ dir, clock, runId: 'second' }), 'evidence-not-empty');
  assert.deepEqual(snapshot(dir), before);
  assert.equal(verifyEvidenceDir(dir).ok, true);
});

test('H02 lifecycle: competing initialization of the same empty directory: exactly one writer wins; the loser changes nothing', () => {
  const dir = path.join(tempDir('tc-h02-race-'), 'run');
  mkdirSync(dir, { mode: 0o700 });
  const clock = createClock({ fixedIso: '2026-01-01T00:00:00.000Z' });
  // both callers validated the directory while it was empty
  const a = checkEvidenceLocation({ dir, workspaceRoot: tempDir('tc-h02-ws-'), home: tempDir('tc-h02-h-') });
  assert.equal(a.exists, true);
  const winner = new EvidenceLog({ dir, clock, runId: 'winner' });
  winner.record('run.started', { who: 'winner' });
  const before = snapshot(dir);
  refuses(() => new EvidenceLog({ dir, clock, runId: 'loser' }), 'evidence-not-empty');
  assert.deepEqual(snapshot(dir), before, 'the losing initializer did not truncate the winner');
  // the exclusive-create layer also refuses if the log appears after the emptiness check
  const dir2 = path.join(path.dirname(dir), 'run2');
  const log = new EvidenceLog({ dir: dir2, clock, runId: 'x' });
  log.record('run.started', {});
  writeFileSync(path.join(dir2, 'manifest.json'), '{"run_id":"someone-else"}');
  assert.throws(() => log.seal({ mode: 'test' }), /EEXIST|evidence-manifest-exists|manifest/);
  assert.equal(readFileSync(path.join(dir2, 'manifest.json'), 'utf8'), '{"run_id":"someone-else"}', 'an existing manifest is never overwritten');
});

test('H02 lifecycle: synchronized independent writers: exactly one wins, its log is intact, every loser writes nothing', async () => {
  const base = tempDir('tc-h02-race-proc-');
  const moduleUrl = new URL('../../src/audit/evidence.mjs', import.meta.url).href;
  const clockUrl = new URL('../../src/core/clock.mjs', import.meta.url).href;
  // each writer: signal ready, spin until the start file appears, then initialize and record
  const child = `
    import { EvidenceLog } from ${JSON.stringify(moduleUrl)};
    import { createClock } from ${JSON.stringify(clockUrl)};
    import { existsSync, writeFileSync } from 'node:fs';
    const [dir, sync, id] = process.argv.slice(1);
    writeFileSync(sync + '/ready-' + id, '');
    const pause = new Int32Array(new SharedArrayBuffer(4));
    while (!existsSync(sync + '/go')) Atomics.wait(pause, 0, 0, 1);
    try {
      const log = new EvidenceLog({ dir, clock: createClock({ fixedIso: '2026-01-01T00:00:00.000Z' }), runId: 'writer-' + id });
      log.record('race.claim', { writer: id });
      process.stdout.write('WIN');
    } catch (e) {
      process.stdout.write('LOSE:' + (e.rule ?? e.code ?? e.message));
    }`;
  const N = 6;
  try {
    for (let round = 0; round < 4; round++) {
      const dir = path.join(base, `run-${round}`);
      const sync = path.join(base, `sync-${round}`);
      mkdirSync(dir, { mode: 0o700 });
      mkdirSync(sync, { mode: 0o700 });
      const procs = Array.from({ length: N }, (_, i) => {
        const p = spawn(process.execPath, ['--input-type=module', '-e', child, dir, sync, String(i)], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        p.stdout.on('data', (d) => (out += d));
        return new Promise((resolve) => p.on('close', () => resolve(out)));
      });
      while (readdirSync(sync).length < N) await new Promise((r) => setTimeout(r, 5));
      writeFileSync(path.join(sync, 'go'), '');
      const results = await Promise.all(procs);
      const winners = results.filter((r) => r === 'WIN');
      assert.equal(winners.length, 1, `round ${round}: ${JSON.stringify(results)}`);
      for (const r of results.filter((x) => x !== 'WIN')) assert.equal(r, 'LOSE:evidence-not-empty', `round ${round}: a loser fails with the freshness rule`);
      assert.deepEqual(readdirSync(dir), ['events.jsonl'], 'losers created nothing');
      const events = readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(events.length, 1, 'exactly the winner\'s event: no loser truncated or appended');
      assert.equal(events[0].type, 'race.claim');
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('H02 lifecycle: invalid destinations are refused: a file, a path below a file, an inaccessible parent', (t) => {
  const { w, evParent, check } = fixture();
  try {
    const file = path.join(evParent, 'a-file');
    writeFileSync(file, 'x');
    refuses(() => check(file), 'evidence-not-directory');
    refuses(() => check(path.join(file, 'below')), 'evidence-not-directory');
    if (isRoot) {
      t.diagnostic('inaccessible-parent case not executed: running as root bypasses directory permissions');
      return;
    }
    const locked = path.join(evParent, 'locked');
    mkdirSync(locked, { mode: 0o700 });
    mkdirSync(path.join(locked, 'inner'), { mode: 0o700 });
    chmodSync(locked, 0o000);
    try {
      refuses(() => check(path.join(locked, 'inner', 'run')), 'evidence-unverifiable');
    } finally {
      chmodSync(locked, 0o700);
    }
  } finally {
    w.cleanup();
  }
});

test('H02 lifecycle: symbolic links are refused anywhere in the path: the location, a parent, a dangling link, system links', () => {
  const { w, evParent, check } = fixture();
  try {
    const real = path.join(evParent, 'real');
    mkdirSync(real, { mode: 0o700 });
    const link = path.join(evParent, 'link');
    symlinkSync(real, link);
    refuses(() => check(link), 'evidence-symlink');
    refuses(() => new EvidenceLog({ dir: link, clock: createClock(), runId: 'h02' }), 'evidence-symlink');
    const linkedParent = path.join(evParent, 'parent-link');
    symlinkSync(real, linkedParent);
    refuses(() => check(path.join(linkedParent, 'run')), 'evidence-symlink');
    // a dangling link, which a later mkdir would follow
    const dangling = path.join(evParent, 'dangling');
    symlinkSync(path.join(evParent, 'missing-target'), dangling);
    refuses(() => check(dangling), 'evidence-symlink');
    refuses(() => check(path.join(dangling, 'run')), 'evidence-symlink');
    assert.equal(existsSync(path.join(evParent, 'missing-target')), false, 'the link target was not created');
    assert.deepEqual(readdirSync(real), [], 'nothing was written through the links');
    // no exception for system links: macOS /tmp is a root-owned symbolic link; elsewhere /tmp is a
    // world-writable sticky directory, which the strict rule also refuses. Read-only checks.
    const sys = lstatSync('/tmp');
    if (sys.isSymbolicLink()) refuses(() => check(path.join('/tmp', 'tc-h02-never-created')), 'evidence-symlink');
    else if ((sys.mode & 0o022) !== 0) refuses(() => check(path.join('/tmp', 'tc-h02-never-created')), 'evidence-insecure-parent');
  } finally {
    w.cleanup();
  }
});

test('H02 lifecycle: group- or world-writable parents are refused, with or without the sticky bit', () => {
  const { w, evParent, check } = fixture();
  try {
    for (const [mode, ok] of [[0o777, false], [0o775, false], [0o757, false], [0o1777, false], [0o1775, false], [0o1755, true], [0o755, true], [0o700, true]]) {
      const parent = path.join(evParent, `p${mode.toString(8)}`);
      mkdirSync(parent);
      chmodSync(parent, mode);
      if (ok) assert.equal(check(path.join(parent, 'run')).exists, false, mode.toString(8));
      else refuses(() => check(path.join(parent, 'run')), 'evidence-insecure-parent');
    }
  } finally {
    w.cleanup();
  }
});

// ---------------------------------------------------------------- containment and identity (T26)

test('H02 containment: too-broad and overlapping locations are refused; similar prefixes are not confused', () => {
  const { w, home, evParent, check } = fixture();
  try {
    refuses(() => check(path.parse(w.root).root), 'evidence-too-broad');
    refuses(() => check(home), 'evidence-too-broad');
    refuses(() => check(path.dirname(home)), 'evidence-too-broad');
    refuses(() => check(w.root), 'evidence-inside-workspace');
    refuses(() => check(path.join(w.root, 'evidence')), 'evidence-inside-workspace');
    refuses(() => check(path.join(w.root, 'src', 'deep', 'ev')), 'evidence-inside-workspace');
    refuses(() => check(path.dirname(w.root)), 'evidence-too-broad'); // an ancestor of the workspace
    refuses(() => check(path.join(w.root, '..', path.basename(w.root), 'x')), 'evidence-inside-workspace'); // traversal
    // similar prefixes: "<ws>2" and "<home>-runs" are distinct siblings
    assert.equal(check(`${w.root}2-evidence`).exists, false);
    assert.equal(check(`${home}-runs`).exists, false);
    // inside home (the default root lives there) is fine
    assert.equal(check(path.join(home, '.tantular-coder', 'runs', 'r1')).exists, false);
    assert.equal(check(path.join(evParent, 'ok')).exists, false);
  } finally {
    w.cleanup();
  }
});

test('H02 identity: relative paths and normalisation resolve to the same decision', () => {
  const { w, check } = fixture();
  try {
    const rel = path.relative(process.cwd(), path.join(w.root, 'ev'));
    refuses(() => check(rel), 'evidence-inside-workspace');
    refuses(() => check(`${w.root}/./src/../ev`), 'evidence-inside-workspace');
    refuses(() => check(`${w.root}//ev/`), 'evidence-inside-workspace');
  } finally {
    w.cleanup();
  }
});

test('H02 identity (case-insensitive filesystem): case variants of the workspace and home are recognised', (t) => {
  const { w, home, check } = fixture();
  try {
    if (!foldsCase(path.dirname(w.root))) {
      t.skip('test filesystem is case-sensitive: case-variant identity cannot be exercised here');
      return;
    }
    const wsVariant = flipCase(w.root);
    refuses(() => check(path.join(wsVariant, 'ev')), 'evidence-inside-workspace');
    refuses(() => check(flipCase(home)), 'evidence-too-broad');
    assert.equal(canonicalPath(wsVariant), w.root, 'the on-disk name is used');
    // a case variant of an unrelated, safe location is not its canonical form: refused, not guessed
    const evVariant = flipCase(path.join(path.dirname(w.root), 'ev-parent'));
    mkdirSync(path.join(path.dirname(w.root), 'ev-parent'), { mode: 0o700 });
    refuses(() => check(path.join(evVariant, 'run')), 'evidence-not-canonical');
    assert.equal(check(path.join(path.dirname(w.root), 'ev-parent', 'run')).exists, false, 'the canonical spelling is accepted');
    const prev = process.env.HOME;
    process.env.HOME = home;
    try {
      refuses(() => Workspace.open(flipCase(home)), 'workspace-too-broad');
      assert.equal(Workspace.open(wsVariant).root, w.root, 'workspace root is the on-disk identity');
    } finally {
      process.env.HOME = prev;
    }
  } finally {
    w.cleanup();
  }
});

test('H02 identity (case-sensitive filesystem): legitimately distinct case-differing paths stay distinct', (t) => {
  const { w, check } = fixture();
  try {
    if (foldsCase(path.dirname(w.root))) {
      t.skip('test filesystem folds case: distinct case-differing directories cannot exist here');
      return;
    }
    const upper = flipCase(w.root);
    mkdirSync(upper);
    assert.equal(check(path.join(upper, 'ev')).exists, false, 'a different directory that differs only in case is not the workspace');
    rmSync(upper, { recursive: true });
  } finally {
    w.cleanup();
  }
});

test('H02 identity (Unicode): NFC/NFD variants follow the filesystem', (t) => {
  const base = tempDir('tc-h02-uni-');
  const wsNfc = path.join(base, 'café-ws');
  mkdirSync(path.join(wsNfc, 'src'), { recursive: true });
  writeFileSync(path.join(wsNfc, 'src', 'a.js'), 'x');
  const nfd = path.join(base, 'café-ws');
  const check = (dir) => checkEvidenceLocation({ dir, workspaceRoot: wsNfc, home: tempDir('tc-h02-h-') });
  if (foldsUnicode(base)) {
    refuses(() => check(path.join(nfd, 'ev')), 'evidence-inside-workspace');
    // the NFD spelling of an unrelated existing directory is not its on-disk (NFC) form
    const evNfc = path.join(base, 'café-ev'.normalize('NFC'));
    mkdirSync(evNfc, { mode: 0o700 });
    refuses(() => check(path.join(base, 'café-ev'.normalize('NFD'), 'run')), 'evidence-not-canonical');
    assert.equal(check(path.join(evNfc, 'run')).exists, false, 'the on-disk spelling is accepted');
  } else {
    t.diagnostic('filesystem is normalization-sensitive: the NFD name is a distinct directory');
    mkdirSync(nfd);
    assert.equal(check(path.join(nfd, 'ev')).exists, false);
  }
});

test('H02 containment: workspace root, home and ancestors; the workspace root is a filesystem identity', () => {
  const home = tempDir('tc-h02-home-');
  mkdirSync(path.join(home, 'proj'));
  const prev = process.env.HOME;
  process.env.HOME = home;
  try {
    refuses(() => Workspace.open('/'), 'workspace-too-broad');
    refuses(() => Workspace.open(home), 'workspace-too-broad');
    refuses(() => Workspace.open(path.dirname(home)), 'workspace-too-broad');
    refuses(() => Workspace.open(path.join(home, 'proj', '..')), 'workspace-too-broad');
    assert.equal(Workspace.open(path.join(home, 'proj')).root, path.join(home, 'proj'));
    assert.equal(Workspace.open(`${home}/./proj/`).root, path.join(home, 'proj'));
  } finally {
    process.env.HOME = prev;
  }
});

// ---------------------------------------------------------------- CLI: fail closed before any provider work

function cli(args, nodeFlags = [], env = {}) {
  const r = spawnSync(process.execPath, [...nodeFlags, BIN, ...args], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, NO_COLOR: '1', ...env } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}
function cliAsync(args, env = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, NO_COLOR: '1', ...env } });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('H02 CLI: unsafe evidence locations are refused before any provider request; nothing is modified', async () => {
  const { w, home, evParent } = fixture();
  const srv = await startServer((req, res) => sendJson(res, {}));
  try {
    const populated = path.join(evParent, 'populated');
    mkdirSync(populated);
    writeFileSync(path.join(populated, '.hidden'), 'keep');
    const real = path.join(evParent, 'real');
    mkdirSync(real);
    const link = path.join(evParent, 'link');
    symlinkSync(real, link);
    const open = path.join(evParent, 'open');
    mkdirSync(open);
    chmodSync(open, 0o777);
    const script = path.join(w.base, 'script.json');
    writeFileSync(script, JSON.stringify(finalReport));
    const cases = [
      { ev: populated, code: 3, rule: 'evidence-not-empty' },
      { ev: link, code: 3, rule: 'evidence-symlink' },
      { ev: path.join(open, 'run'), code: 3, rule: 'evidence-insecure-parent' },
      { ev: home, code: 3, rule: 'evidence-too-broad' },
      { ev: path.dirname(w.root), code: 3, rule: 'evidence-too-broad' },
      { ev: path.join(w.root, 'ev'), code: 2, rule: 'outside the workspace' },
    ];
    const before = { ws: hashTree(w.root), ev: snapshot(evParent) };
    for (const c of cases) {
      for (const provider of [['--provider', 'mock', '--mock-script', script], ['--provider', 'ollama', '--model', 'qwen3.5:9b', '--base-url', srv.url]]) {
        const r = await cliAsync(['analyze', '--workspace', w.root, '--goal', 'x', '--evidence-dir', c.ev, '--allow-unconfined', ...provider], { HOME: home });
        assert.equal(r.code, c.code, `${c.rule}: ${r.stderr}`);
        assert.ok(r.stderr.includes(c.rule), `${c.rule}: ${r.stderr}`);
      }
      const s = cli(['search', '--workspace', w.root, '--query', 'add', '--evidence-dir', c.ev], [], { HOME: home });
      assert.equal(s.code, c.code, `search ${c.rule}: ${s.stderr}`);
    }
    assert.equal(srv.requests.length, 0, 'no provider request on any rejection');
    assert.equal(hashTree(w.root), before.ws, 'workspace unchanged');
    assert.deepEqual(snapshot(evParent), before.ev, 'no evidence written or modified anywhere');
    assert.ok(!JSON.stringify(snapshot(evParent)).includes('canary-h02'), 'no planted secret in any evidence location');
  } finally {
    chmodSync(path.join(evParent, 'open'), 0o755);
    w.cleanup();
    await srv.close();
  }
});

test('H02 CLI (case-insensitive filesystem): a case variant of the workspace is refused as an evidence location', (t) => {
  const { w, home } = fixture();
  try {
    if (!foldsCase(path.dirname(w.root))) {
      t.skip('test filesystem is case-sensitive: case-variant identity cannot be exercised here');
      return;
    }
    const variant = path.join(flipCase(w.root), 'ev1');
    const r = cli(['search', '--workspace', w.root, '--query', 'add', '--evidence-dir', variant], [], { HOME: home });
    assert.equal(r.code, 2, r.stderr);
    assert.match(r.stderr, /outside the workspace/);
    assert.equal(existsSync(path.join(w.root, 'ev1')), false, 'nothing written inside the workspace');
    const r2 = cli(['analyze', '--workspace', flipCase(home), '--goal', 'x', '--provider', 'mock', '--no-evidence-files', '--allow-unconfined'], [], { HOME: home });
    assert.equal(r2.code, 3, r2.stderr);
    assert.match(r2.stderr, /workspace-too-broad/);
  } finally {
    w.cleanup();
  }
});

test('H02 CLI: confined runs work with scoped verification, disclosed before provider work and recorded in evidence and manifest', () => {
  const { w, home, evParent } = fixture();
  try {
    const script = path.join(w.base, 'script.json');
    writeFileSync(script, JSON.stringify(finalReport));
    const ev = path.join(evParent, 'run');
    mkdirSync(ev, { mode: 0o700 });
    const grants = ['--permission', `--allow-fs-read=${ROOT}`, `--allow-fs-read=${w.base}`, `--allow-fs-read=${ev}`, `--allow-fs-write=${ev}`];
    const r = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--mock-script', script, '--evidence-dir', ev, '--json'], grants, { HOME: home });
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.execution_confinement, 'permission-model');
    assert.equal(out.evidence_location.verification, 'scoped');
    assert.ok(out.evidence_location.out_of_scope.length > 0 && out.evidence_location.unverified_ancestors > 0, 'out-of-scope checks are listed');
    assert.match(r.stderr, /notice: evidence location verified within the permission-model grants only \(scoped verification\)/);
    assert.equal(verifyEvidenceDir(ev).ok, true);
    const events = readFileSync(path.join(ev, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const types = events.map((e) => e.type);
    const loc = events.find((e) => e.type === 'evidence.location');
    assert.ok(loc, 'evidence.location recorded');
    assert.equal(loc.data.verification, 'scoped');
    assert.deepEqual(loc.data.out_of_scope, out.evidence_location.out_of_scope);
    assert.ok(types.indexOf('evidence.location') < types.indexOf('consent.checked'), 'recorded before consent and any provider request');
    assert.ok(types.indexOf('evidence.location') < types.indexOf('provider.capabilities'));
    const m = JSON.parse(readFileSync(path.join(ev, 'manifest.json'), 'utf8'));
    assert.deepEqual(m.evidence_location, { verification: 'scoped', out_of_scope: out.evidence_location.out_of_scope, unverified_ancestors: out.evidence_location.unverified_ancestors, declared_by: 'caller' });
    assert.equal(JSON.stringify(m).includes(evParent), false, 'no paths in the manifest');
    // mandatory checks still fail closed under the permission model: the directory a new evidence
    // directory would be created in is outside the grants -> refused, nothing written, no provider work
    const ungrantedParent = path.join(evParent, 'not-granted');
    mkdirSync(ungrantedParent, { mode: 0o700 });
    const fresh = path.join(ungrantedParent, 'run');
    const gm = ['--permission', `--allow-fs-read=${ROOT}`, `--allow-fs-read=${w.base}/ws`, `--allow-fs-read=${script}`, `--allow-fs-read=${fresh}`, `--allow-fs-write=${fresh}`];
    const rm = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--mock-script', script, '--evidence-dir', fresh], gm, { HOME: home });
    assert.equal(rm.code, 3, rm.stderr);
    assert.doesNotMatch(rm.stderr, /scoped verification/);
    assert.deepEqual(readdirSync(ungrantedParent), [], 'nothing created');
    // confined rejection: a granted but populated directory is refused before any provider work
    const populated = path.join(evParent, 'populated');
    mkdirSync(populated, { mode: 0o700 });
    writeFileSync(path.join(populated, 'events.jsonl'), '{"seq":0}\n');
    const gp = ['--permission', `--allow-fs-read=${ROOT}`, `--allow-fs-read=${w.base}`, `--allow-fs-read=${populated}`, `--allow-fs-write=${populated}`];
    const rp = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--mock-script', script, '--evidence-dir', populated], gp, { HOME: home });
    assert.equal(rp.code, 3, rp.stderr);
    assert.match(rp.stderr, /evidence-not-empty/);
    assert.equal(readFileSync(path.join(populated, 'events.jsonl'), 'utf8'), '{"seq":0}\n');
    assert.deepEqual(readdirSync(populated), ['events.jsonl']);
    // default destination under a granted evidence root
    const runs = path.join(home, '.tantular-coder', 'runs');
    mkdirSync(runs, { recursive: true, mode: 0o700 });
    const g2 = ['--permission', `--allow-fs-read=${ROOT}`, `--allow-fs-read=${w.base}`, `--allow-fs-read=${runs}`, `--allow-fs-write=${runs}`];
    const r2 = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--mock-script', script], g2, { HOME: home });
    assert.equal(r2.code, 0, r2.stderr);
    assert.equal(readdirSync(runs).length, 1);
    // unconfined: every check is verifiable
    const ev3 = path.join(evParent, 'run3');
    const r3 = cli(['analyze', '--workspace', w.root, '--goal', 'x', '--provider', 'mock', '--mock-script', script, '--evidence-dir', ev3, '--allow-unconfined', '--json'], [], { HOME: home });
    assert.equal(r3.code, 0, r3.stderr);
    assert.deepEqual(JSON.parse(r3.stdout).evidence_location, { verification: 'full', out_of_scope: [], unverified_ancestors: 0 });
    assert.doesNotMatch(r3.stderr, /scoped verification/);
    assert.equal(JSON.parse(readFileSync(path.join(ev3, 'manifest.json'), 'utf8')).evidence_location.verification, 'full');
    assert.equal((lstatSync(ev3).mode & 0o777).toString(8), '700');
  } finally {
    w.cleanup();
  }
});

test('H02 CLI: confined search records the same evidence-location scope in its event and manifest; the chain verifies', () => {
  const { w, home, evParent } = fixture();
  try {
    const ev = path.join(evParent, 'search-run');
    mkdirSync(ev, { mode: 0o700 });
    const grants = ['--permission', `--allow-fs-read=${ROOT}`, `--allow-fs-read=${w.base}`, `--allow-fs-read=${ev}`, `--allow-fs-write=${ev}`];
    const r = cli(['search', '--workspace', w.root, '--query', 'add', '--evidence-dir', ev, '--json'], grants, { HOME: home });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /notice: evidence location verified within the permission-model grants only \(scoped verification\)/);
    assert.equal(verifyEvidenceDir(ev).ok, true, 'the evidence chain verifies');
    const events = readFileSync(path.join(ev, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const loc = events.find((e) => e.type === 'evidence.location');
    assert.ok(loc, 'evidence.location recorded');
    assert.equal(loc.data.verification, 'scoped');
    assert.ok(loc.data.out_of_scope.length > 0 && loc.data.unverified_ancestors > 0);
    assert.equal(loc.data.checked_by, 'caller');
    const m = JSON.parse(readFileSync(path.join(ev, 'manifest.json'), 'utf8'));
    // the same scope, count and caller attribution as the model-command manifest
    assert.deepEqual(m.evidence_location, { verification: loc.data.verification, out_of_scope: loc.data.out_of_scope, unverified_ancestors: loc.data.unverified_ancestors, declared_by: 'caller' });
    assert.equal(m.chain_head, events.at(-1).hash);
    assert.equal(m.event_count, events.length);
    assert.equal(JSON.stringify(m).includes(evParent), false, 'no paths in the manifest');
    // unconfined search: full verification, same shape
    const ev2 = path.join(evParent, 'search-run-2');
    const r2 = cli(['search', '--workspace', w.root, '--query', 'add', '--evidence-dir', ev2], [], { HOME: home });
    assert.equal(r2.code, 0, r2.stderr);
    assert.equal(verifyEvidenceDir(ev2).ok, true);
    assert.deepEqual(JSON.parse(readFileSync(path.join(ev2, 'manifest.json'), 'utf8')).evidence_location, { verification: 'full', out_of_scope: [], unverified_ancestors: 0, declared_by: 'caller' });
  } finally {
    w.cleanup();
  }
});

test('H02 scope: blocked ancestor checks are out of scope ONLY when the caller declares the permission model', () => {
  const { w, home, evParent } = fixture();
  try {
    const ev = path.join(evParent, 'run');
    mkdirSync(ev, { mode: 0o700 });
    const moduleUrl = new URL('../../src/audit/evidence-location.mjs', import.meta.url).href;
    const probe = `
      import { checkEvidenceLocation } from ${JSON.stringify(moduleUrl)};
      const [dir, ws, home, pm] = process.argv.slice(1);
      try {
        const r = checkEvidenceLocation({ dir, workspaceRoot: ws, home, permissionModel: pm === 'true' });
        process.stdout.write(JSON.stringify({ verification: r.verification, n: r.unverified_ancestors }));
      } catch (e) {
        process.stdout.write(JSON.stringify({ rule: e.rule ?? e.code }));
      }`;
    const run = (pm) => {
      const r = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${ROOT}`, `--allow-fs-read=${w.root}`, `--allow-fs-read=${ev}`, '--input-type=module', '-e', probe, ev, w.root, home, pm], { encoding: 'utf8' });
      return JSON.parse(r.stdout || JSON.stringify({ crash: r.stderr }));
    };
    const declared = run('true');
    assert.equal(declared.verification, 'scoped', JSON.stringify(declared));
    assert.ok(declared.n > 0);
    assert.deepEqual(run('false'), { rule: 'evidence-unverifiable' }, 'without the declaration a blocked check fails closed');
  } finally {
    w.cleanup();
  }
});

test('H02 CLI: doctor reports unsafe evidence locations as missing prerequisites (never ready)', () => {
  const { w, home, evParent } = fixture();
  try {
    const script = path.join(w.base, 'script.json');
    writeFileSync(script, JSON.stringify(finalReport));
    const real = path.join(evParent, 'real');
    mkdirSync(real);
    const link = path.join(evParent, 'link');
    symlinkSync(real, link);
    const open = path.join(evParent, 'open');
    mkdirSync(open);
    mkdirSync(path.join(open, 'run'));
    chmodSync(open, 0o777);
    try {
      for (const [ev, rule] of [[link, 'evidence-symlink'], [path.join(open, 'run'), 'evidence-insecure-parent'], [home, 'evidence-too-broad']]) {
        const inv = JSON.parse(cli(['doctor', '--json', '--workspace', w.root, '--evidence-dir', ev, '--provider', 'mock', '--mock-script', script], [], { HOME: home }).stdout).confined_invocation;
        assert.equal(inv.ready_to_run, false, rule);
        assert.ok(inv.missing.some((m) => m.includes(rule)), `${rule}: ${JSON.stringify(inv.missing)}`);
      }
    } finally {
      chmodSync(open, 0o755);
    }
  } finally {
    w.cleanup();
  }
});
