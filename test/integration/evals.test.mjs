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

const TASKS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'evals', 'tasks');
const LEAVE_ALONE = new Set(['answer-only', 'no-bug']);

function score(id, prepare, answer) {
  const base = tempDir('tc-eval-');
  const work = path.join(base, 'work');
  copyTree(path.join(TASKS, id, 'files'), work);
  prepare(work);
  placeCheck(TASKS, id, base, answer);
  const env = { ...process.env, TMPDIR: base };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test', path.join(base, 'check.mjs')], { cwd: work, env, encoding: 'utf8' });
  return { pass: r.status === 0, output: r.stdout };
}

test('coding tasks: each check accepts the solution and rejects doing nothing', () => {
  const tasks = loadTasks(TASKS);
  assert.equal(tasks.length, 12);
  for (const { id, goal } of tasks) {
    assert.ok(goal.length > 20 && goal.length < 1000, id);
    const { solution } = JSON.parse(readFileSync(path.join(TASKS, id, 'task.json'), 'utf8'));
    const solved = score(id, (w) => {
      for (const f of solution.deleted) rmSync(path.join(w, f));
      if (existsSync(path.join(TASKS, id, 'solution'))) copyTree(path.join(TASKS, id, 'solution'), w);
    }, solution.answer);
    assert.equal(solved.pass, true, `${id}: ${solved.output}`);
    if (!LEAVE_ALONE.has(id)) assert.equal(score(id, () => {}, 'Done.').pass, false, `${id}: passes without any work`);
  }
  assert.equal(score('answer-only', () => {}, 'It prints 81.').pass, false);
  assert.equal(score('no-bug', (w) => writeFileSync(path.join(w, 'stats.js'), '// fixed\n'), '').pass, false);
  // The test-loop task is only worth its name if the obvious fix breaks something else.
  const naive = readFileSync(path.join(TASKS, 'test-loop', 'solution', 'duration.js'));
  assert.equal(score('test-loop', (w) => writeFileSync(path.join(w, 'duration.js'), naive), '').pass, false);
});
