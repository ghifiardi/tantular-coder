// @ts-check
/**
 * Scores a model on the coding tasks in evals/tasks or, harder, evals/hard. Each task runs on a throwaway copy made by
 * bin/tantular; edits and sandboxed commands are approved automatically there, after the operator agreed.
 * A hidden check then decides pass or fail. It is placed in the sandbox's scratch directory only when the
 * model has finished, and the copies hold neither checks nor solutions.
 */
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { AgentSession } from './session.mjs';
import { readNotes, testCommandIn } from './project.mjs';
import { Workspace } from '../workspace/containment.mjs';
import { EvidenceLog } from '../audit/evidence.mjs';
import { newRunId } from '../core/ids.mjs';

/** @param {string} dir @returns {{ id: string, goal: string, tests: string, needs: string|null }[]} */
export function loadTasks(dir) {
  return readdirSync(dir).filter((id) => /^[a-z0-9-]+$/.test(id)).sort().map((id) => {
    const t = JSON.parse(readFileSync(path.join(dir, id, 'task.json'), 'utf8'));
    return { id, goal: String(t.goal), tests: String(t.tests), needs: t.needs === 'python3' ? 'python3' : null };
  });
}

/** @param {string} from @param {string} to */
export function copyTree(from, to) {
  mkdirSync(to, { recursive: true });
  for (const f of readdirSync(from)) {
    const [a, b] = [path.join(from, f), path.join(to, f)];
    if (statSync(a).isDirectory()) copyTree(a, b);
    else writeFileSync(b, readFileSync(a));
  }
}

/** Put a task's check, the original files and the answer into `dir`. @param {string} tasksDir @param {string} id @param {string} dir @param {string} answer */
export function placeCheck(tasksDir, id, dir, answer) {
  copyTree(path.join(tasksDir, id, 'files'), path.join(dir, 'orig'));
  writeFileSync(path.join(dir, 'check.mjs'), readFileSync(path.join(tasksDir, id, 'check.mjs')));
  writeFileSync(path.join(dir, 'helpers.mjs'), readFileSync(path.join(tasksDir, '..', 'helpers.mjs')));
  writeFileSync(path.join(dir, 'answer.txt'), answer);
}

/**
 * @param {{ tasksDir: string, workDir: string, sessionDir: string, client: import('./commands.mjs').CommandClient, say: (s: string) => void,
 *   signal: AbortSignal, model: string, policy: any, policyHash: string, clock: any, consent: any, createProvider: any,
 *   contextTokens: number, reasoning: 'auto'|'on'|'off', check?: boolean }} o
 */
export async function runEvals(o) {
  let tasks = loadTasks(o.tasksDir);
  const python = tasks.filter((t) => t.needs);
  if (python.length) {
    const r = await o.client.wait(o.client.start('python3 -c "import sys; sys.exit(sys.version_info < (3, 9))"'), o.signal);
    if (r.exit_code !== 0 && !o.signal.aborted) {
      tasks = tasks.filter((t) => !t.needs);
      o.say(`\nSkipped, because Python 3.9 or newer does not run in the sandbox: ${python.map((t) => t.id).join(', ')}`);
    }
  }
  const rows = [];
  o.say(`\n${tasks.length} coding tasks with ${o.model}\n`);
  for (const t of tasks) {
    if (o.signal.aborted) break;
    const workspace = Workspace.open(path.join(o.workDir, t.id));
    const inTask = (/** @type {string} */ c) => `cd '${t.id}' && { ${c}\n}`;
    const commands = /** @type {any} */ ({ start: (/** @type {string} */ c) => o.client.start(inTask(c)), wait: o.client.wait.bind(o.client) });
    const session = new AgentSession({
      workspace, policy: o.policy, policyHash: o.policyHash, createProvider: o.createProvider, consent: o.consent, contextTokens: o.contextTokens, reasoning: o.reasoning, commands,
      check: () => o.check !== false,
      createEvidence: (n) => new EvidenceLog({ dir: path.join(o.sessionDir, `eval-${t.id}${n > 1 ? `-${n}` : ''}`), clock: o.clock, runId: newRunId() }),
      permissionModel: true, confinement: { mode: 'permission-model', source: 'node --permission' },
      approve: async () => ({ approve: true, source: 'auto' }),
      approveCommand: async () => ({ approve: true, source: 'auto' }),
      project: () => {
        const n = readNotes(workspace);
        const text = n && 'text' in n ? n.text : null;
        return { notes: text, tests: text && testCommandIn(text) };
      },
    });
    const started = performance.now();
    const r = await session.run(t.goal, o.signal);
    const seconds = (performance.now() - started) / 1000;
    if (o.signal.aborted) break;
    const name = `check-${t.id}`;
    placeCheck(o.tasksDir, t.id, path.join(o.client.dir, 'scratch', name), r.answer);
    const check = await o.client.wait(o.client.start(inTask(`node --test "$TMPDIR/${name}/check.mjs"`)), o.signal);
    const pass = r.status === 'completed' && check.exit_code === 0;
    rows.push({ id: t.id, tests: t.tests, pass, status: r.status, reason: r.reason, seconds: Math.round(seconds * 10) / 10, passes: session.tasks, steps: r.usage.steps, tool_calls: r.usage.tool_calls, files: r.files, check: pass ? '' : check.output.slice(0, 4000) });
    o.say(`  ${pass ? 'PASS' : 'FAIL'}  ${t.id.padEnd(22)} ${seconds.toFixed(1).padStart(6)}s  ${String(r.usage.steps).padStart(2)} steps  ${session.tasks > 1 ? `${session.tasks} passes  ` : ''}${t.tests}${r.status === 'completed' ? '' : `  (${r.status}: ${r.reason})`}`);
  }
  const passed = rows.filter((r) => r.pass).length;
  const total = rows.reduce((n, r) => n + r.seconds, 0);
  const report = { schema: 'tantular-coder.eval/1', set: path.basename(o.tasksDir), model: o.model, finished_at: o.clock.nowIso(), context_tokens: o.contextTokens, reasoning: o.reasoning, check: o.check !== false, passed, total: tasks.length, ran: rows.length, seconds: Math.round(total), tasks: rows };
  const file = path.join(o.sessionDir, 'eval.json');
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  o.say(`\nScore: ${passed} of ${tasks.length}${rows.length < tasks.length ? ` (stopped after ${rows.length})` : ''}, ${Math.round(total)}s in total`);
  o.say(`Details: ${file}\nThe model's files: ${o.workDir}`);
  return report;
}
