// The coding tasks (evals/): every check must accept its reference solution and, unless leaving the files
// alone is the right answer, reject the untouched files. OFFLINE; runs only the project's own task files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../helpers/fs.mjs';
import { copyTree, loadTasks, placeCheck } from '../../src/agent/evals.mjs';

const EVALS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'evals');
const TASKS = path.join(EVALS, 'tasks');
const LEAVE_ALONE = new Set(['answer-only', 'no-bug']);
const PYTHON = spawnSync('python3', ['-c', 'import sys; sys.exit(sys.version_info < (3, 9))']).status === 0;

function score(set, id, prepare, answer, extraEnv = {}) {
  const base = tempDir('tc-eval-');
  const work = path.join(base, 'work');
  copyTree(path.join(set, id, 'files'), work);
  prepare(work);
  placeCheck(set, id, base, answer);
  const env = { ...process.env, TMPDIR: base, ...extraEnv };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test', path.join(base, 'check.mjs')], { cwd: work, env, encoding: 'utf8' });
  return { pass: r.status === 0, output: r.stdout };
}

function validate(set) {
  const tasks = loadTasks(set);
  assert.equal(tasks.length, 12);
  for (const { id, goal, needs } of tasks) {
    assert.ok(goal.length > 20 && goal.length < 1000, id);
    if (needs && !PYTHON) continue;
    const { solution } = JSON.parse(readFileSync(path.join(set, id, 'task.json'), 'utf8'));
    const solved = score(set, id, (w) => {
      for (const f of solution.deleted) rmSync(path.join(w, f));
      if (existsSync(path.join(set, id, 'solution'))) copyTree(path.join(set, id, 'solution'), w);
    }, solution.answer);
    assert.equal(solved.pass, true, `${id}: ${solved.output}`);
    if (!LEAVE_ALONE.has(id)) assert.equal(score(set, id, () => {}, 'Done.', { EVAL_TIMEOUT_MS: '3000' }).pass, false, `${id}: passes without any work`);
  }
  return tasks;
}

test('coding tasks: each check accepts the solution and rejects doing nothing', () => {
  validate(TASKS);
  assert.equal(score(TASKS, 'answer-only', () => {}, 'It prints 81.').pass, false);
  assert.equal(score(TASKS, 'no-bug', (w) => writeFileSync(path.join(w, 'stats.js'), '// fixed\n'), '').pass, false);
  // The test-loop task is only worth its name if the obvious fix breaks something else.
  const naive = readFileSync(path.join(TASKS, 'test-loop', 'solution', 'duration.js'));
  assert.equal(score(TASKS, 'test-loop', (w) => writeFileSync(path.join(w, 'duration.js'), naive), '').pass, false);
});

test('hard coding tasks: each check accepts the solution, rejects doing nothing and rejects the tempting shortcut', () => {
  const hard = path.join(EVALS, 'hard');
  const tasks = validate(hard);
  assert.equal(tasks.filter((t) => t.needs).length, 4);
  const edit = (id, file, from, to, base = 'files') => score(hard, id, (w) => {
    if (base === 'solution') copyTree(path.join(hard, id, 'solution'), w);
    const text = readFileSync(path.join(w, file), 'utf8');
    assert.ok(text.includes(from), `${id} ${file}`);
    writeFileSync(path.join(w, file), text.replace(from, to));
  }, 'Done.').pass;
  // Making the shared number reader Indonesian repairs the shop files and breaks the bank's.
  assert.equal(edit('misleading-report', 'src/angka.js', "text.trim().replaceAll(',', '')", "text.trim().replaceAll('.', '').replace(',', '.')"), false);
  // Repairing one of the two readers of shop files is not enough.
  assert.equal(edit('misleading-report', 'src/stok.js', 'toNumberIndonesia(kolom', 'Number(kolom', 'solution'), false);
  // A rejected promise that stays in the memory; users saved at the same time.
  assert.equal(edit('async-callers', 'src/memo.js', 'known.get(arg) === result && known.delete(arg)', '{}', 'solution'), false);
  assert.equal(edit('timezone-schedule', 'src/schedule.js', 'runs.push(nextRun(runs.at(-1) ?? after, rule))', 'runs.push(new Date((runs.at(-1) ?? new Date(nextRun(after, rule) - 6048e5)).getTime() + 6048e5))', 'solution'), false);
});
