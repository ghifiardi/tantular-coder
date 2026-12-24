// Shared by the checks. A check runs in the model's folder, next to a copy of the original files.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = import.meta.dirname;
const WORK = process.cwd();
export const now = (f) => readFileSync(path.join(WORK, f), 'utf8');
export const orig = (f) => readFileSync(path.join(HERE, 'orig', f), 'utf8');
export const exists = (f) => existsSync(path.join(WORK, f));
export const load = (f) => import(pathToFileURL(path.join(WORK, f)).href);
export const answer = () => readFileSync(path.join(HERE, 'answer.txt'), 'utf8');

function tree(dir, at = '') {
  return readdirSync(path.join(dir, at)).flatMap((f) => {
    const p = path.posix.join(at, f);
    return statSync(path.join(dir, p)).isDirectory() ? tree(dir, p) : [p];
  });
}

/** Files that were added, removed or changed. */
export function changed() {
  const a = tree(path.join(HERE, 'orig'));
  const b = tree(WORK);
  return [...new Set([...a, ...b])].filter((f) => !a.includes(f) || !b.includes(f) || now(f) !== orig(f)).sort();
}

/** The same without added files: a test file that the model leaves behind is no mistake where the goal does not forbid it. */
export const touched = () => changed().filter((f) => existsSync(path.join(HERE, 'orig', f)));

/** Run Python code in the model's folder. It gets `input` as JSON in sys.argv[1] and prints JSON. */
export function py(code, input = null, timeout = 60_000) {
  const r = spawnSync('python3', ['-c', code, JSON.stringify(input)], { cwd: WORK, encoding: 'utf8', timeout: Math.min(timeout, Number(process.env.EVAL_TIMEOUT_MS ?? timeout)), env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: WORK } });
  if (r.status !== 0) throw new Error(r.error?.message ?? r.stderr.trim().split('\n').slice(-6).join('\n'));
  return JSON.parse(r.stdout.trim().split('\n').at(-1));
}
