// @ts-check
/**
 * The agent's side of running commands: the run_command tool, and the exchange with the helper process
 * (runner.mjs) through files in the session's private commands directory. Nothing here starts a program.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PolicyError, TantularError } from '../core/errors.mjs';
import { redactSecrets } from '../security/redaction/redact.mjs';
import { wrapUntrusted } from '../security/untrusted.mjs';

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** @typedef {{ exit_code: number|null, signal: string|null, timed_out: boolean, cancelled: boolean, output: string, ms: number }} CommandResult */

export class CommandClient {
  /** @param {string} dir */
  constructor(dir) {
    this.dir = dir;
    this.count = 0;
  }

  /** Wait for the helper's own check of the sandbox. @param {number} [ms] @returns {Promise<string|null>} why commands are unavailable, or null */
  async problem(ms = 20_000) {
    const file = path.join(this.dir, 'ready.json');
    if (!existsSync(this.dir)) return 'commands need the macOS sandbox';
    for (const end = Date.now() + ms; !existsSync(file); await sleep(50)) if (Date.now() > end) return 'the command helper did not start';
    const r = JSON.parse(readFileSync(file, 'utf8'));
    return r.ok === true ? null : String(r.problem);
  }

  /** @param {string} command @returns {string} the request's number */
  start(command) {
    const id = String((this.count += 1)).padStart(4, '0');
    const file = path.join(this.dir, `${id}.request.json`);
    writeFileSync(`${file}.tmp`, JSON.stringify({ command }), { mode: 0o600, flag: 'wx' });
    renameSync(`${file}.tmp`, file);
    return id;
  }

  /** @param {string} id @param {AbortSignal} signal @param {number} [graceMs] @returns {Promise<CommandResult>} */
  async wait(id, signal, graceMs = 5000) {
    const file = path.join(this.dir, `${id}.result.json`);
    let end = Infinity;
    while (!existsSync(file)) {
      if (signal.aborted && end === Infinity) {
        writeFileSync(path.join(this.dir, `${id}.cancel`), '');
        end = Date.now() + graceMs;
      }
      if (Date.now() > end) return { exit_code: null, signal: null, timed_out: false, cancelled: true, output: '', ms: 0 };
      await sleep(50);
    }
    return JSON.parse(readFileSync(file, 'utf8'));
  }
}

/** @param {CommandResult} r */
export const describeResult = (r) => (r.timed_out ? 'stopped: it ran too long' : r.cancelled ? 'cancelled' : r.exit_code === null ? `ended by ${r.signal ?? 'an error'}` : `exit code ${r.exit_code}`);

/** What the model gets to see: redacted and marked as untrusted, like every other tool result. @param {CommandResult} r */
export function resultForModel(r) {
  const red = redactSecrets(r.output);
  return { text: wrapUntrusted('tool:run_command', `${describeResult(r)}\n${red.text.trim() || '(no output)'}`), redactions: red.count };
}

/** @type {import('../tools/registry.mjs').Tool} */
export const runCommandTool = {
  name: 'run_command',
  capability: 'execute',
  description:
    'Run one shell command in the workspace root, for example the tests. The operator approves each command. It runs in a sandbox: no network, no installing packages, and it cannot change workspace files (use edit_file); temporary files go to $TMPDIR. Returns the exit code and the output.',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['command'],
    properties: { command: { type: 'string', minLength: 1, maxLength: 2000 } },
  },
  authorize: (args, /** @type {any} */ ctx) => {
    if (args.command.includes('\0') || !args.command.trim()) throw new TantularError('COMMAND_INVALID', 'not a command');
    if (!ctx.commandApprovals?.delete(args.command)) throw new PolicyError('approval-required', 'the operator has not approved this exact command');
    return { command: args.command };
  },
  run: (p, /** @type {any} */ ctx) => {
    ctx.startedCommand = ctx.commands.start(p.command);
    return { text: 'started', data: {} };
  },
};
