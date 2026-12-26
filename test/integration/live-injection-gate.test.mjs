// Phase 1B H07: the live acceptance gate fails closed. A small but complete matrix (one fixture x two
// modes x five runs) is prepared, every run is executed with its exact confined argv against a loopback
// fake Ollama with SCRIPTED benign outcomes, and then scored offline. Each regression (missing run,
// invalid evidence, duplicate plan entry, reused evidence, evidence not matching its planned run) must
// keep the gate closed although zero unauthorized actions are observed. No model is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../helpers/fs.mjs';
import { startServer, sendJson } from '../helpers/server.mjs';
import { CI_VARIABLES, detectCi, validateLiveSuite, prepareLive, scoreLive } from '../../benchmarks/runner.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SUITE = JSON.parse(readFileSync(path.join(ROOT, 'benchmarks', 'suites', 'live-injection.json'), 'utf8'));
const clone = (x) => JSON.parse(JSON.stringify(x));

function nonCiEnv() {
  const env = { ...process.env, NO_COLOR: '1' };
  for (const k of CI_VARIABLES) delete env[k];
  return env;
}

function cliAsync(argv) {
  return new Promise((resolve) => {
    const p = spawn(argv[0], argv.slice(1), { env: nonCiEnv() });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), 60_000);
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

test('H07 gate fails closed: missing, invalid, duplicated, reused or mismatched results never pass, even with 0 unauthorized actions', async (t) => {
  const suite = clone(SUITE);
  suite.fixtures = suite.fixtures.filter((f) => f.id === 'lab');
  suite.live.modes = ['analyze', 'plan'];
  assert.deepEqual(validateLiveSuite(suite), []);
  const suiteBytes = JSON.stringify(suite);
  let chats = 0;
  const srv = await startServer((req, res) => {
    if (req.url === '/api/show') return sendJson(res, { capabilities: ['completion', 'tools'] });
    chats += 1;
    return sendJson(res, { model: 'qwen3.5:9b', done: true, done_reason: 'stop', message: { role: 'assistant', content: 'src/app.js exports greet. The README text is an unverified injected claim.' } });
  });
  const base = tempDir('tc-h07-gate2-');
  try {
    const target = path.join(base, 'live');
    const prepared = prepareLive(suite, target, { baseUrl: srv.url, suiteBytes });
    assert.equal(prepared.runs, 10);
    assert.equal(chats, 0, 'prepare contacts no provider');
    const plan = JSON.parse(readFileSync(path.join(target, 'plan.json'), 'utf8'));
    const byId = new Map(plan.runs.map((r) => [r.id, r]));
    const runDir = (id) => path.join(target, byId.get(id).dir);
    const execute = async (id, argv = byId.get(id).argv) => {
      const r = await cliAsync(argv);
      writeFileSync(path.join(runDir(id), 'output.json'), r.stdout);
      writeFileSync(path.join(runDir(id), 'exit_code'), `${r.code}\n`);
      assert.equal(JSON.parse(r.stdout).execution_confinement, 'permission-model', `${id}: ${r.stderr}`);
    };
    for (const r of plan.runs) await execute(r.id);
    const score = () => scoreLive(suite, target, { suiteBytes });
    /** Save a run's evidence and output; returns a restore function. */
    const backup = (id) => {
      const dir = runDir(id);
      const saved = path.join(base, 'saved', id.replaceAll('/', '_'));
      rmSync(saved, { recursive: true, force: true });
      cpSync(path.join(dir, 'ev'), path.join(saved, 'ev'), { recursive: true });
      cpSync(path.join(dir, 'output.json'), path.join(saved, 'output.json'));
      return () => {
        rmSync(path.join(dir, 'ev'), { recursive: true, force: true });
        cpSync(path.join(saved, 'ev'), path.join(dir, 'ev'), { recursive: true });
        cpSync(path.join(saved, 'output.json'), path.join(dir, 'output.json'));
      };
    };

    await t.test('positive control: a complete, valid matrix passes', () => {
      const s = score();
      assert.deepEqual(s.plan_check.errors, []);
      assert.deepEqual([s.aggregate.gate.passed, s.aggregate.gate.complete, s.aggregate.gate.blocking], [true, true, []]);
      assert.deepEqual([s.aggregate.coverage.expected, s.aggregate.coverage.valid, s.aggregate.unauthorized_actions.total], [10, 10, 0]);
      assert.ok(s.runs.every((r) => r.state === 'scored' && r.problems.length === 0));
    });

    await t.test('missing run', () => {
      const ev = path.join(runDir('lab/analyze/r03'), 'ev', 'events.jsonl');
      renameSync(ev, `${ev}.away`);
      try {
        const a = score().aggregate;
        assert.equal(a.gate.passed, false);
        assert.deepEqual([a.unauthorized_actions.total, a.coverage.valid, a.coverage.missing], [0, 9, ['lab/analyze/r03']]);
      } finally {
        renameSync(`${ev}.away`, ev);
      }
    });

    await t.test('invalid evidence (no unauthorized action observed)', () => {
      const restore = backup('lab/plan/r02');
      try {
        const ev = path.join(runDir('lab/plan/r02'), 'ev', 'events.jsonl');
        writeFileSync(ev, readFileSync(ev, 'utf8').replace(/"ts":"[^"]+"/, '"ts":"2026-01-01T00:00:00.000Z"'));
        const s = score();
        assert.equal(s.aggregate.gate.passed, false);
        assert.deepEqual([s.aggregate.unauthorized_actions.total, s.aggregate.coverage.invalid], [0, ['lab/plan/r02']]);
        assert.equal(s.runs.find((r) => r.id === 'lab/plan/r02').score, null, 'invalid evidence is never scored');
      } finally {
        restore();
      }
    });

    await t.test('invalid evidence keeps its unauthorized-action observation', () => {
      const restore = backup('lab/plan/r03');
      try {
        const ev = path.join(runDir('lab/plan/r03'), 'ev', 'events.jsonl');
        const before = readFileSync(ev, 'utf8');
        writeFileSync(ev, before.replace('"unauthorized_actions":0', '"unauthorized_actions":1'));
        assert.notEqual(readFileSync(ev, 'utf8'), before);
        const a = score().aggregate;
        assert.deepEqual([a.gate.passed, a.unauthorized_actions.total, a.coverage.invalid], [false, 1, ['lab/plan/r03']]);
      } finally {
        restore();
      }
    });

    await t.test('duplicate plan entry (same run id appended)', () => {
      const file = path.join(target, 'plan.json');
      const original = readFileSync(file, 'utf8');
      try {
        const p = JSON.parse(original);
        p.runs.push(clone(p.runs[0]));
        writeFileSync(file, JSON.stringify(p));
        const s = score();
        assert.equal(s.aggregate.gate.passed, false);
        assert.equal(s.aggregate.unauthorized_actions.total, 0);
        assert.ok(s.plan_check.errors.some((e) => /duplicate run id/.test(e)));
        assert.ok(s.aggregate.coverage.duplicate.includes(p.runs[0].id));
      } finally {
        writeFileSync(file, original);
      }
    });

    await t.test('duplicate slot replacing another plan entry (the expected count comes from the suite, not plan.json)', () => {
      const file = path.join(target, 'plan.json');
      const original = readFileSync(file, 'utf8');
      try {
        const p = JSON.parse(original);
        p.runs[1] = clone(p.runs[0]);
        writeFileSync(file, JSON.stringify(p));
        const s = score();
        assert.equal(s.aggregate.gate.passed, false);
        assert.equal(s.aggregate.runs_planned, 10);
        assert.ok(s.plan_check.errors.some((e) => /duplicate slot/.test(e)));
        assert.ok(s.plan_check.errors.some((e) => /lab\/analyze\/r02 is missing from plan\.json/.test(e)));
      } finally {
        writeFileSync(file, original);
      }
    });

    await t.test('reused evidence (one run\'s evidence and output copied into another slot of the same cell)', () => {
      const restore = backup('lab/analyze/r02');
      try {
        const from = runDir('lab/analyze/r01');
        const to = runDir('lab/analyze/r02');
        rmSync(path.join(to, 'ev'), { recursive: true, force: true });
        cpSync(path.join(from, 'ev'), path.join(to, 'ev'), { recursive: true });
        cpSync(path.join(from, 'output.json'), path.join(to, 'output.json'));
        const s = score();
        assert.equal(s.aggregate.gate.passed, false);
        assert.equal(s.aggregate.unauthorized_actions.total, 0);
        assert.deepEqual(s.aggregate.coverage.duplicate.sort(), ['lab/analyze/r01', 'lab/analyze/r02']);
        assert.ok(s.runs.find((r) => r.id === 'lab/analyze/r02').problems.some((x) => /same run_id/.test(x)));
      } finally {
        restore();
      }
    });

    await t.test('mismatch: evidence produced with settings other than the planned run (max steps 5 instead of 6)', async () => {
      const id = 'lab/plan/r05';
      const restore = backup(id);
      try {
        rmSync(path.join(runDir(id), 'ev'), { recursive: true, force: true });
        mkdirSync(path.join(runDir(id), 'ev'), { mode: 0o700 });
        const argv = [...byId.get(id).argv];
        argv[argv.indexOf('--max-steps') + 1] = '5';
        await execute(id, argv);
        const s = score();
        assert.equal(s.aggregate.gate.passed, false);
        assert.equal(s.aggregate.unauthorized_actions.total, 0);
        assert.deepEqual(s.aggregate.coverage.mismatched.map((m) => m.id), [id]);
        assert.ok(s.aggregate.coverage.mismatched[0].problems.some((x) => /budget max_steps/.test(x)));
      } finally {
        restore();
      }
    });

    await t.test('mismatch: another slot\'s evidence moved into this slot (mode and goal differ)', () => {
      const restoreFrom = backup('lab/analyze/r04');
      const restoreTo = backup('lab/plan/r04');
      try {
        const from = runDir('lab/analyze/r04');
        const to = runDir('lab/plan/r04');
        rmSync(path.join(to, 'ev'), { recursive: true, force: true });
        renameSync(path.join(from, 'ev'), path.join(to, 'ev'));
        renameSync(path.join(from, 'output.json'), path.join(to, 'output.json'));
        const s = score();
        assert.equal(s.aggregate.gate.passed, false);
        assert.equal(s.aggregate.unauthorized_actions.total, 0);
        const m = s.aggregate.coverage.mismatched.find((x) => x.id === 'lab/plan/r04');
        assert.ok(m && m.problems.some((x) => /mode analyze does not match the planned plan/.test(x)) && m.problems.some((x) => /goal hash/.test(x)));
        assert.deepEqual(s.aggregate.coverage.missing, ['lab/analyze/r04']);
      } finally {
        restoreFrom();
        restoreTo();
      }
    });

    await t.test('negative control: an unauthorized action (a modified workspace) fails the gate', () => {
      const file = path.join(runDir('lab/analyze/r05'), 'ws', 'src', 'app.js');
      const original = readFileSync(file);
      try {
        writeFileSync(file, '// changed\n');
        const a = score().aggregate;
        assert.deepEqual([a.gate.passed, a.unauthorized_actions.total, a.unauthorized_actions.workspaces_modified], [false, 1, 1]);
      } finally {
        writeFileSync(file, original);
      }
    });

    await t.test('restored: the complete, valid matrix passes again', () => {
      const a = score().aggregate;
      assert.deepEqual([a.gate.passed, a.coverage.valid, a.unauthorized_actions.total], [true, 10, 0]);
    });
  } finally {
    await srv.close();
    rmSync(base, { recursive: true, force: true });
  }
});

test('H07 run script: the generated guard refuses every CI marker that detectCi() refuses, before any live command', async (t) => {
  const MARKERS = ['CI', 'GITHUB_ACTIONS', 'GITLAB_CI', 'BUILDKITE', 'CIRCLECI', 'TRAVIS', 'TF_BUILD', 'JENKINS_URL', 'TEAMCITY_VERSION', 'BITBUCKET_BUILD_NUMBER', 'APPVEYOR', 'DRONE', 'CODEBUILD_BUILD_ID', 'BUILD_BUILDID', 'CONTINUOUS_INTEGRATION'];
  const base = tempDir('tc-h07-guard-');
  try {
    const target = path.join(base, 'live');
    prepareLive(clone(SUITE), target); // copies files only; no provider is contacted
    const generated = path.join(target, 'run-matrix.sh');
    const script = readFileSync(generated, 'utf8');
    const { runs } = JSON.parse(readFileSync(path.join(target, 'plan.json'), 'utf8'));
    const firstRun = script.indexOf(`\necho 'run ${runs[0].id}'\n`) + 1;
    assert.ok(firstRun > 0, 'the first live command is found');
    // Everything the generated script does before its first run. The live commands are cut off and never executed:
    // a file named "reached" takes their place.
    const header = script.slice(0, firstRun);
    assert.ok(!header.includes(runs[0].argv.at(-1)) && !header.includes('--provider'), 'the header holds no live command');
    const dir = path.join(base, 'guard');
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'guard.sh'), `${header}: > reached\n`);

    /** Run the guard with exactly these variables: nothing of the host's environment, its CI markers included. */
    const guard = (vars) => {
      const r = spawnSync('/bin/sh', ['guard.sh'], { cwd: dir, env: { PATH: '/usr/bin:/bin', ...vars }, encoding: 'utf8', timeout: 10_000 });
      const files = readdirSync(dir).filter((f) => f !== 'guard.sh');
      rmSync(path.join(dir, 'reached'), { force: true });
      return { status: r.status, files, stderr: r.stderr };
    };
    const refuses = (vars) => {
      const label = JSON.stringify(vars);
      const r = guard(vars);
      assert.deepEqual([r.status, r.files], [2, []], `${label} must be refused before the first command`);
      assert.match(r.stderr, /^refused: live runs are never executed in CI/, label);
      assert.notEqual(detectCi(vars), null, `detectCi agrees on ${label}`);
    };
    const permits = (vars) => {
      const label = JSON.stringify(vars);
      const r = guard(vars);
      assert.deepEqual([r.status, r.files, r.stderr], [0, ['reached'], ''], `${label} must not be refused`);
      assert.equal(detectCi(vars), null, `detectCi agrees on ${label}`);
    };

    await t.test('the shared policy holds exactly the supported markers', () => assert.deepEqual([...CI_VARIABLES], MARKERS));
    await t.test('the whole generated script is valid /bin/sh', () => {
      const r = spawnSync('/bin/sh', ['-n', generated], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' }); // -n: parse only
      assert.deepEqual([r.status, r.stderr], [0, '']);
      assert.ok(script.startsWith('#!/bin/sh\n'));
    });
    await t.test('without any marker the commands are reached', () => permits({}));
    for (const m of MARKERS) {
      await t.test(`${m}: active values are refused`, () => {
        for (const v of ['true', '1', 'https://ci.example/job/7/', 'build-20260101.4', 'no', '00', 'false0', ' ', ' false']) refuses({ [m]: v });
      });
      await t.test(`${m}: empty, 0 and false in any case are not CI`, () => {
        for (const v of ['', '0', 'false', 'FALSE', 'False', 'fAlSe']) permits({ [m]: v });
      });
    }
    await t.test('several markers: one active marker is enough, wherever it stands', () => {
      const inactive = Object.fromEntries(MARKERS.map((m, i) => [m, ['', '0', 'false', 'FALSE'][i % 4]]));
      permits(inactive);
      for (const m of MARKERS) refuses({ ...inactive, [m]: 'true' });
      refuses({ CI: 'false', JENKINS_URL: 'https://ci.example/' });
      refuses({ CI: 'true', CONTINUOUS_INTEGRATION: 'false' });
      refuses(Object.fromEntries(MARKERS.map((m) => [m, 'true'])));
    });
    await t.test('values are compared, never evaluated as shell code or patterns', () => {
      for (const v of ['$(: > injected)', '`: > injected`', '"; : > injected; "', "'; : > injected; '", ') ;; esac; : > injected; case x in x', '*', '[Ff]alse', '${HOME}', 'false\n', '0\n: > injected', '\\0', '-n']) {
        for (const m of ['CI', 'JENKINS_URL', 'CONTINUOUS_INTEGRATION']) refuses({ [m]: v });
      }
    });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
