// @ts-check
/**
 * Terminal front end of the coding agent. Started by bin/tantular, which passes the permission grants:
 * read the installation, read and write the workspace and this session's evidence directory.
 */
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentSession } from './session.mjs';
import { loadPolicy } from '../security/policy/policy-engine.mjs';
import { validateLaunchConfiguration, canonicalGrantPath } from '../security/permission-boundary.mjs';
import { ConsentLedger } from '../security/consent.mjs';
import { Workspace } from '../workspace/containment.mjs';
import { checkEvidenceLocation } from '../audit/evidence-location.mjs';
import { EvidenceLog, sha256 } from '../audit/evidence.mjs';
import { createClock } from '../core/clock.mjs';
import { newRunId } from '../core/ids.mjs';
import { ProjectApprovals, readNotes, testCommandIn, isNotes, NOTES_FILE } from './project.mjs';
import { runEvals } from './evals.mjs';
import { numberedSource, parseRepair, repairFiles } from './repair-files.mjs';
import { CommandClient, describeResult } from './commands.mjs';
import { createHostedProvider } from './hosted.mjs';
import { createProvider } from '../providers/registry.mjs';
import { validateGoal } from '../core/engine.mjs';
import { TantularError } from '../core/errors.mjs';

const INSTALL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const AGENT_HELP = `Tantular Coder agent: reads and edits the code in one folder, with your approval.

Usage: tantular setup                       (first time: get a model that runs on this computer)
       tantular [folder] [options]          (folder defaults to the current directory)

  --profile <id>           Local model profile (default: the one from setup, else tantular-latest)
  --hosted                 Use the model on your own server; asks before sending code
  --setup-hosted           Save or change that server's address, model and key
  --helium                 Use Gemini Helium on Vertex AI (remote, billed); asks before sending code
  --carbon                 Use Gemini 4 Carbon on Vertex AI (remote, billed); asks before sending code
  --vertex-project <id>    Google Cloud project for --helium or --carbon (or set TANTULAR_VERTEX_PROJECT)
  --goal, -g <text>        Do one task, then exit
  --eval                   Score the chosen model on 12 small coding tasks (macOS)
  --eval-hard              The same with 12 hard tasks, in JavaScript and Python
  --no-check               Do not look at finished work a second time (see /check)
  --context-tokens <n>     Context window to use (default 32768, Helium 131072)
  --reasoning auto|on|off

In the session: type a task, or
  /undo      undo the last applied change        /changes   list applied changes
  /auto      stop asking for ordinary edits (sensitive files are always asked)
  /ask       ask for every edit again            /quit      leave (also Ctrl-D)
  /init      write TANTULAR.md, notes about this project that are used in every session
  /check     look at finished work a second time, with a fresh context: "/check off", "/check on" (default)
  /repair    fix failing tests: "/repair file.py what is wrong". Tries up to 4 repairs in a copy, then asks you
  /test      run the tests; "/test <command>" sets the command that runs after every change; "/test off"
Ctrl-C stops the current task. /quit works at any time; other text typed while it works is ignored.
On macOS the agent can run commands such as your tests. You approve each one, and it runs in a sandbox:
no network, and it cannot change your files.`;

const INIT_GOAL = `Look at how this project is organised, run and tested. Then write ${NOTES_FILE} in the project root: notes for a coding agent, at most 25 lines, in plain Markdown. Say what the project is, where the important files are, and which conventions the code follows. If you find how the tests are run, add a line of exactly this form: Test command: \`the command\`. Write only what you found in the files. If ${NOTES_FILE} exists, improve it instead of replacing it.`;

const ESC = '\u001b[';
const paint = (/** @type {boolean} */ on, /** @type {string} */ code, /** @type {string} */ s) => (on ? `${ESC}${code}m${s}${ESC}0m` : s);

/**
 * Model and file text shown in the terminal: control and bidirectional characters are made visible, so
 * they cannot hide or repaint part of a diff the operator is asked to approve.
 * @param {string} s
 */
export const visible = (s) =>
  s.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** A task as typed, without a prompt copied along with it. @param {string} line */
export const cleanTask = (line) => line.replace(/^(\s*tantular( \(auto\))?>)+/, '').trim();
const isQuit = (/** @type {string} */ line) => /^\/(quit|exit)$/.test(cleanTask(line));

/**
 * Lines from the terminal, or null at end of input. In a terminal, lines pasted together are one message,
 * because typed lines never follow each other within PASTE_MS. A line that arrives while nothing is
 * being asked goes to onExtra and is never kept: run later, it would be a task, or an answer to a
 * question, that the operator did not mean. Piped input is kept in order.
 */
const PASTE_MS = 80;
export class Input {
  /** @param {NodeJS.ReadableStream & { isTTY?: boolean }} stdin @param {NodeJS.WritableStream} stdout */
  constructor(stdin, stdout) {
    this.tty = Boolean(stdin.isTTY);
    this.rl = createInterface({ input: stdin, output: stdout, terminal: this.tty });
    /** @type {string[]} */
    this.lines = [];
    /** @type {((line: string|null) => void)|null} */
    this.waiting = null;
    this.closed = false;
    /** @type {(line: string) => void} */
    this.onExtra = () => {};
    this.rl.on('line', (l) => {
      if (this.waiting) this.waiting(l);
      else if (this.tty) this.onExtra(l);
      else this.lines.push(l);
    });
    this.rl.on('close', () => {
      this.closed = true;
      this.waiting?.(null);
    });
  }

  /** @param {string} prompt @param {{ signal?: AbortSignal }} [o] @returns {Promise<string|null>} */
  ask(prompt, o = {}) {
    this.rl.setPrompt(prompt);
    this.rl.prompt();
    if (o.signal?.aborted) return Promise.resolve(null);
    if (this.lines.length) return Promise.resolve(/** @type {string} */ (this.lines.shift()));
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve) => {
      /** @type {string[]} */
      const got = [];
      /** @type {NodeJS.Timeout|undefined} */
      let timer;
      const done = (/** @type {string|null} */ l) => {
        clearTimeout(timer);
        this.waiting = null;
        o.signal?.removeEventListener('abort', onAbort);
        resolve(l);
      };
      const onAbort = () => done(null);
      o.signal?.addEventListener('abort', onAbort, { once: true });
      const settle = () => {
        // A paste that does not end with a line break leaves its last line in the editor: Enter sends it all.
        if (!this.rl.line) done(got.join('\n'));
      };
      this.waiting = (l) => {
        if (l === null) return done(got.length ? got.join('\n') : null);
        if (!this.tty) return done(l);
        got.push(l);
        clearTimeout(timer);
        timer = setTimeout(settle, PASTE_MS);
      };
    });
  }
}

/**
 * @param {string[]} argv
 * @param {{ stdin: any, stdout: any, stderr: any }} io
 * @returns {Promise<number>}
 */
export async function agentMain(argv, io) {
  const say = (/** @type {string} */ s = '') => void io.stdout.write(`${s}\n`);
  const color = Boolean(io.stdout.isTTY) && !process.env.NO_COLOR;
  /** @type {Input|null} */
  let input = null;
  try {
    const { values: v } = parseArgs({
      args: argv,
      strict: true,
      options: {
        workspace: { type: 'string' }, 'evidence-dir': { type: 'string' }, provider: { type: 'string' }, profile: { type: 'string' },
        'vertex-project': { type: 'string' }, 'vertex-location': { type: 'string' }, 'access-token-env': { type: 'string' },
        'base-url': { type: 'string' }, model: { type: 'string' }, 'api-key-env': { type: 'string' },
        'context-tokens': { type: 'string' }, reasoning: { type: 'string' }, goal: { type: 'string', short: 'g' }, eval: { type: 'boolean' }, 'eval-hard': { type: 'boolean' }, 'no-check': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      },
    });
    if (v.help) {
      say(AGENT_HELP);
      return 0;
    }
    if (!v.workspace || !v['evidence-dir']) throw new TantularError('USAGE', 'start the agent with bin/tantular');
    const reasoning = v.reasoning ?? 'auto';
    if (!['auto', 'on', 'off'].includes(reasoning)) throw new TantularError('USAGE', '--reasoning must be auto, on or off');
    const kind = v.provider ?? 'ollama';
    if (kind !== 'ollama' && kind !== 'vertex-ai' && kind !== 'openai-compatible') throw new TantularError('USAGE', '--provider must be ollama, openai-compatible or vertex-ai');
    const hosted = v['base-url'];
    if ((hosted === undefined) !== (v.model === undefined) || (kind === 'openai-compatible' && !hosted) || (kind === 'vertex-ai' && hosted) || (hosted && v.profile)) throw new TantularError('USAGE', 'a hosted model needs an address and a model, and no --profile');
    const contextTokens = Number(v['context-tokens'] ?? (kind === 'vertex-ai' ? 131072 : 32768));
    if (!Number.isInteger(contextTokens) || contextTokens < 12288 || contextTokens > 1048576) throw new TantularError('USAGE', '--context-tokens must be between 12288 and 1048576');
    if (v.goal !== undefined) validateGoal(v.goal);

    const wsPath = canonicalGrantPath(v.workspace);
    const evidenceDir = canonicalGrantPath(v['evidence-dir']);
    const install = canonicalGrantPath(INSTALL_DIR);
    const inside = (/** @type {string} */ a, /** @type {string} */ b) => a === b || a.startsWith(b + path.sep);
    if (inside(wsPath, install) || inside(install, wsPath)) {
      throw new TantularError('WORKSPACE_IS_INSTALLATION', 'the agent will not edit the copy of Tantular Coder it is running from. To work on Tantular Coder itself, open a different checkout of it');
    }
    // Fails closed: the process must hold exactly these grants, with no child processes or workers.
    validateLaunchConfiguration({
      execArgv: process.execArgv, nodeOptions: process.env.NODE_OPTIONS, nodeVersion: process.version,
      expected: { read: [install, wsPath, evidenceDir], write: [wsPath, evidenceDir] },
      sensitive: [path.parse(install).root, canonicalGrantPath(os.homedir())],
      permission: /** @type {any} */ (process).permission,
    });

    const { policy, hash: policyHash } = loadPolicy();
    const workspace = Workspace.open(wsPath, { excludeIgnored: policy.workspace.excludeIgnored, denyHardlinks: policy.workspace.denyHardlinks });
    const make = (/** @type {string} */ thinking = reasoning) => {
      if (hosted) return createHostedProvider({ kind: /** @type {any} */ (kind), baseUrl: hosted, model: /** @type {string} */ (v.model), apiKeyEnv: v['api-key-env'], reasoning: thinking, maxResponseBytes: policy.inference.maxResponseBytes });
      const made = createProvider({
        kind, profileId: v.profile ?? (kind === 'vertex-ai' ? 'gemini-helium' : 'tantular-latest'), maxResponseBytes: policy.inference.maxResponseBytes,
        vertexProject: v['vertex-project'], vertexLocation: v['vertex-location'], accessTokenEnv: v['access-token-env'],
      });
      /** @type {any} */ (made.provider).assertCredentials?.();
      return made;
    };
    const d = make().provider.describe();
    const clock = createClock();
    const consent = new ConsentLedger(clock);
    input = new Input(io.stdin, io.stdout);

    say(paint(color, '1', 'Tantular Coder agent'));
    say(`  folder  ${visible(workspace.root)}`);
    say(`  model   ${visible(d.model)} (${d.locality === 'local' ? 'on this computer' : `REMOTE: ${d.endpointHost}`})`);
    if (d.locality !== 'local') {
      const a = await input.ask('Code from this folder will be sent to that service, and may be billed. Continue? [y/N] ');
      if (!/^y(es)?$/i.test(a?.trim() ?? '')) {
        say('\nNothing was sent.');
        return 0;
      }
      consent.grant('remote-inference', { endpointHost: d.endpointHost, model: d.model }, 'cli:agent-session-prompt');
    }
    const client = new CommandClient(path.join(evidenceDir, 'commands'));
    const noCommands = await client.problem();
    if (noCommands) say(paint(color, '33', `  Commands are off: ${visible(noCommands)}. The agent can still edit.`));
    if (v.eval || v['eval-hard']) {
      if (noCommands) throw new TantularError('EVAL_UNAVAILABLE', 'the coding tasks are checked by running code, which needs the macOS sandbox');
      const a = await input.ask('The model will edit throwaway copies and run sandboxed commands without asking. Your own files are not involved. Start? [y/N] ');
      if (!/^y(es)?$/i.test(a?.trim() ?? '')) return 0;
      const stop = new AbortController();
      const end = () => stop.abort(new Error('interrupted'));
      input.onExtra = (l) => isQuit(l) && end();
      input.rl.on('SIGINT', end);
      process.on('SIGINT', end);
      const r = await runEvals({ check: !v['no-check'], tasksDir: path.join(install, 'evals', v['eval-hard'] ? 'hard' : 'tasks'), workDir: workspace.root, sessionDir: evidenceDir, client, say, signal: stop.signal, model: d.model, policy, policyHash, clock, consent, createProvider: make, contextTokens, reasoning: /** @type {any} */ (reasoning) });
      return r.passed === r.total ? 0 : 1;
    }
    if (v.goal === undefined) say('  Type a task, or /help. Every edit is shown to you before it is written.');

    let auto = false;
    let quitting = false;
    /** @type {AbortController|null} */
    let running = null;
    const quit = () => {
      quitting = true;
      running?.abort(new Error('interrupted'));
    };
    input.onExtra = (l) => {
      if (isQuit(l)) quit();
      else if (l.trim()) say(paint(color, '33', `  (ignored while working: ${visible(l.trim().slice(0, 60))} - wait for the prompt, or use Ctrl-C to stop, /quit to leave)`));
    };
    const approvals = new ProjectApprovals(evidenceDir, workspace.root);
    /** @type {string|null} notes the operator refused, or was told about, in this session */
    let notesSeen = null;
    const yes = async (/** @type {string} */ q) => /^y(es)?$/i.test((await /** @type {Input} */ (input).ask(`${q} [y/N] `))?.trim() ?? '');
    /** Before each task: ask about notes and a test command that the operator has not approved yet. */
    const checkProject = async () => {
      const n = readNotes(workspace);
      if (n && 'problem' in n) {
        if (notesSeen !== n.problem) say(paint(color, '33', `  ${visible(n.problem)}`));
        notesSeen = n.problem;
        return;
      }
      if (!n) return;
      if (approvals.mine.notes !== n.sha && notesSeen !== n.sha) {
        notesSeen = n.sha;
        say(`\n${paint(color, '1', `${NOTES_FILE} is new or has changed.`)} The model follows these notes in every task:`);
        for (const l of visible(n.text).trimEnd().split('\n')) say(`  ${l}`);
        if (await yes('Use these notes?')) approvals.set({ notes: n.sha });
      }
      const test = approvals.mine.notes === n.sha ? testCommandIn(n.text) : null;
      if (test && !noCommands && approvals.mine.test !== test && approvals.mine.refused_test !== test) {
        say(`\n${paint(color, '1', 'Test command:')} ${paint(color, '36', visible(test))}`);
        if (await yes('Run it by itself after every change, in the sandbox?')) approvals.set({ test, refused_test: undefined });
        else approvals.set({ refused_test: test });
      }
    };
    /** @type {Set<string>} commands the operator allowed for the whole session */
    const always = new Set();
    const showTests = (/** @type {'before'|'after'} */ when, /** @type {import('./commands.mjs').CommandResult} */ r) => {
      const ok = r.exit_code === 0;
      if (!ok) for (const l of visible(r.output).trimEnd().split('\n').slice(-12)) say(paint(color, '2', `  ${l.slice(0, 300)}`));
      say(paint(color, ok ? '32' : '33', `  Tests ${when === 'before' ? 'before the change' : 'now'}: ${ok ? 'pass' : describeResult(r)} (${(r.ms / 1000).toFixed(1)}s)`));
    };
    let check = !v['no-check'];
    const session = new AgentSession({
      check: () => check,
      onPass: (why) => say(paint(color, '2', why === 'check' ? '\n  Checking the work with a fresh look (/check off turns this off) ...' : '\n  Stopped halfway. Going on with a fresh look ...')),
      commands: noCommands ? null : client,
      project: () => {
        const n = readNotes(workspace);
        return { notes: n && 'text' in n && n.sha === approvals.mine.notes ? n.text : null, tests: approvals.mine.test ?? null };
      },
      onTests: (when, r) => showTests(when, r),
      workspace, policy, policyHash, createProvider: make, consent, contextTokens, reasoning: /** @type {any} */ (reasoning),
      permissionModel: true, confinement: { mode: 'permission-model', source: 'node --permission' },
      createEvidence: (n) => {
        const dir = path.join(evidenceDir, `task-${String(n).padStart(4, '0')}`);
        checkEvidenceLocation({ dir, workspaceRoot: workspace.root, permissionModel: true });
        return new EvidenceLog({ dir, clock, runId: newRunId() });
      },
      approveCommand: async (command, signal) => {
        say(`\n${paint(color, '1', 'Run this command?')}  (sandboxed: no network, cannot change your files)`);
        for (const l of visible(command).split('\n')) say(paint(color, '36', `  $ ${l}`));
        if (always.has(command)) return { approve: true, source: 'auto' };
        for (;;) {
          const a = await /** @type {Input} */ (input).ask('Run? [y]es / [a]lways this exact command / [n]o / or type what to do instead: ', { signal });
          if (a === null) return { approve: false, reason: 'no answer' };
          const t = a.trim();
          if (isQuit(t)) {
            quit();
            return { approve: false, reason: 'the operator left' };
          }
          if (/^a(lways)?$/i.test(t)) always.add(command);
          if (/^(y(es)?|a(lways)?)$/i.test(t)) return { approve: true, source: 'operator' };
          if (/^no?$/i.test(t)) return { approve: false };
          if (t) return { approve: false, reason: t.slice(0, 1000) };
        }
      },
      onResult: (summary, r) => {
        const lines = visible(r.output).trimEnd().split('\n');
        if (lines.length > 15) say(paint(color, '2', `  ... ${lines.length - 15} earlier lines`));
        for (const l of lines.slice(-15)) if (l) say(paint(color, '2', `  ${l.slice(0, 300)}`));
        say(paint(color, r.exit_code === 0 ? '32' : '33', `  ${summary} (${(r.ms / 1000).toFixed(1)}s)`));
      },
      onTool: (name, args) => name !== 'run_command' && say(paint(color, '2', `  · ${name} ${visible([args.query && `"${args.query}"`, args.path ?? args.from, args.start_line && `from line ${args.start_line}`].filter(Boolean).join(' '))}`)),
      approve: async (c, signal) => {
        const verb = { create: 'Create', edit: 'Edit', move: 'Move', delete: 'Delete' }[c.kind];
        say(`\n${paint(color, '1', `${verb} ${visible(c.rel)}${c.to ? ` to ${visible(c.to)}` : ''}`)}${c.kind === 'move' ? '' : `  (+${c.added} -${c.removed})`}`);
        const shown = visible(c.diff).trimEnd().split('\n').filter((l) => l || c.kind !== 'move');
        const max = c.kind === 'delete' ? 40 : Infinity;
        for (const l of shown.slice(0, max)) say(l.startsWith('+') ? paint(color, '32', l) : l.startsWith('-') ? paint(color, '31', l) : l);
        if (shown.length > max) say(`... ${shown.length - max} more lines`);
        // Test files are flagged for reviewers of proposals, but are ordinary edits here.
        const flags = c.flags.filter((f) => f !== 'tests');
        if (flags.length) say(paint(color, '33', `Sensitive file (${flags.join(', ')}): check this one carefully.`));
        if (auto && !flags.length && c.kind !== 'move' && c.kind !== 'delete') return { approve: true, source: 'auto' };
        for (;;) {
          const a = await /** @type {Input} */ (input).ask('Apply? [y]es / [n]o / or type what to do instead: ', { signal });
          if (a === null) return { approve: false, reason: 'no answer' };
          const t = a.trim();
          if (isQuit(t)) {
            quit();
            return { approve: false, reason: 'the operator left' };
          }
          if (/^y(es)?$/i.test(t)) {
            if (isNotes(c.to ?? c.rel) && c.after) approvals.set({ notes: sha256(c.after) }); // just read and approved
            return { approve: true, source: 'operator' };
          }
          if (/^no?$/i.test(t)) return { approve: false };
          if (t) return { approve: false, reason: t.slice(0, 1000) };
        }
      },
    });

    const interrupt = () => {
      if (running) running.abort(new Error('interrupted'));
      else input?.rl.close();
    };
    input.rl.on('SIGINT', interrupt);
    process.on('SIGINT', interrupt);

    const doTask = async (/** @type {string} */ goal) => {
      await checkProject();
      if (quitting) return 1;
      running = new AbortController();
      try {
        const r = await session.run(goal, running.signal);
        if (r.status === 'completed') say(`\n${visible(r.answer)}`);
        else say(`\n${paint(color, '33', `Stopped: ${r.status} (${visible(r.reason)})`)}${r.status === 'timeout' ? '\nA task has 30 minutes, not counting the time you take to answer, and a question waits 30 minutes for its answer. What you had not answered was not applied. Type "continue" to go on.' : r.status === 'budget_exhausted' ? '\nType "continue" to go on.' : r.reason === 'repeated_tool_calls' ? '\nThe model kept repeating itself. Try naming the file and function to change.' : ''}`);
        if (r.reopened) say('The work was done, but the second look then changed files and stopped before it was finished. Read those changes before you keep them.');
        if (r.files.length) say(paint(color, '2', `\nChanged: ${r.files.map(visible).join(', ')}   (/undo to revert the last change)`));
        if (r.tests?.after === 'fail') say(paint(color, '33', r.tests.before === 'fail' ? 'The tests failed before this change too, so the agent was not asked to repair them. To work on them, type: fix the failing tests' : 'The tests still fail. Tell the agent what to do, or use /undo.'));
        return r.status === 'completed' ? 0 : 1;
      } finally {
        running = null;
      }
    };

    const testCommand = async (/** @type {string} */ arg) => {
      if (noCommands) return say(`Not available: ${visible(noCommands)}.`);
      if (arg === 'off') {
        approvals.set({ test: undefined, refused_test: approvals.mine.test });
        return say('Tests no longer run by themselves.');
      }
      if (arg) {
        approvals.set({ test: arg.slice(0, 500), refused_test: undefined });
        say(`Runs after every change in this project from now on: ${visible(arg.slice(0, 500))}`);
      }
      const cmd = approvals.mine.test;
      if (!cmd) return say('No test command yet. Set one with: /test <command>   for example: /test node --test');
      running = new AbortController();
      try {
        showTests('after', await session.runTests(cmd, running.signal));
      } finally {
        running = null;
      }
    };

    const repairTask = async (/** @type {string} */ arg) => {
      if (noCommands) return say(`Not available: ${visible(noCommands)}.`);
      if (!arg) return say('Name the files with the mistake, then say what is wrong:\n  /repair prices.js the total is wrong for an empty list');
      const tests = approvals.mine.test;
      if (!tests) return say('A repair is checked with your tests. Set them first, for example: /test node --test');
      const { paths, goal } = parseRepair(workspace, arg);
      if (!paths.length) return say('Start with the files that hold the mistake: /repair prices.js the total is wrong for an empty list');
      numberedSource(workspace, paths); // refuse tests, secrets and binary files before asking
      say(`\n${paint(color, '1', 'Repair')} ${paths.map(visible).join(', ')}: ${visible(goal)}`);
      say(`The model reads these files and proposes up to 4 repairs. Each is tested in a throwaway copy, in the sandbox, with:`);
      for (const l of visible(tests).split('\n')) say(paint(color, '36', `  $ ${l}`));
      if (!(await yes('Your files stay as they are until you approve the result. Start?'))) return say('Nothing was started.');
      running = new AbortController();
      try {
        const r = await repairFiles(session, { paths, goal, tests, onStep: (s) => say(paint(color, '2', `  · ${s} ...`)) }, running.signal);
        const tries = `${r.attempts} ${r.attempts === 1 ? 'try' : 'tries'}`;
        if (r.status === 'repaired') {
          say(paint(color, r.after === 'pass' ? '32' : '33', `\nRepaired in ${tries}: ${r.files.map(visible).join(', ')}. Tests now: ${r.after === 'pass' ? 'pass' : 'NOT passing in your folder; read the change, or use /undo'}`));
          say(paint(color, '2', `Passing tests show only what they cover. /undo reverts the change${r.files.length > 1 ? ', one file at a time' : ''}.`));
        } else if (r.status === 'already-passing') say('Your tests already pass, so there is nothing to repair. Add a test that shows the mistake first.');
        else if (r.status === 'not-found') {
          say(paint(color, '33', `\nNo repair passed your tests in ${tries}. Your files are unchanged.`));
          (r.reasons ?? []).forEach((why, i) => {
            say(`  Try ${i + 1}:`);
            for (const l of visible(why).split('\n').slice(0, 8)) say(paint(color, '2', `    ${l.slice(0, 200)}`));
          });
          say('If an error above points to the test and not to your code, check the test. Otherwise name other files, or describe the task without /repair.');
        }
        else say(paint(color, '33', `\n${r.status === 'declined' ? 'Not applied' : r.status === 'timeout' ? 'Stopped after 30 minutes' : 'Stopped'}. ${r.files.length ? `Already changed: ${r.files.map(visible).join(', ')}` : 'Your files are unchanged.'}`));
      } finally {
        running = null;
      }
    };

    if (v.goal !== undefined) return await doTask(v.goal);
    await checkProject();
    while (!quitting) {
      const line = await input.ask(`\n${paint(color, '36', auto ? 'tantular (auto)> ' : 'tantular> ')}`);
      if (line === null) break;
      const t = cleanTask(line);
      if (!t) continue;
      if (isQuit(t.split('\n')[0])) break;
      if (t.includes('\n')) {
        if (/^\s*\/(help|auto|ask|check|changes|undo|test|repair|init|quit|exit)(\s|$)/m.test(t)) {
          say('That was several lines with a / command in them. Nothing was done: enter / commands one at a time.');
          continue;
        }
        say(paint(color, '2', `  (${t.split('\n').length} lines, taken as one task)`));
      }
      try {
        if (t === '/help') say(AGENT_HELP);
        else if (t === '/auto') {
          auto = true;
          say('Ordinary edits are now applied without asking. Sensitive files still ask. /ask turns this off.');
        } else if (t === '/check on' || t === '/check off' || t === '/check') {
          if (t !== '/check') check = t === '/check on';
          say(check ? 'Finished work is looked at a second time. /check off turns this off.' : 'Finished work is not looked at again. /check on turns this on.');
        } else if (t === '/ask') {
          auto = false;
          say('Every edit asks again.');
        } else if (t === '/changes') say(session.changes.length ? session.changes.map((c) => `  ${c.kind.padEnd(6)} ${visible(c.rel)}${c.to ? ` to ${visible(c.to)}` : ` (+${c.added} -${c.removed})`}`).join('\n') : 'No changes in this session.');
        else if (t === '/undo') {
          const c = session.undo();
          say(c ? `Undone: ${c.kind} ${visible(c.rel)}` : 'Nothing to undo.');
        } else if (t === '/test' || t.startsWith('/test ')) await testCommand(t.slice(5).trim());
        else if (t === '/repair' || t.startsWith('/repair ')) await repairTask(t.slice(7).trim());
        else if (t === '/init') await doTask(INIT_GOAL);
        else if (t.startsWith('/')) say('Unknown command. /help lists them.');
        else await doTask(t);
      } catch (e) {
        if (!(e instanceof TantularError)) throw e;
        say(`error: ${visible(e.message)}`);
      }
    }
    say(`\nSession records: ${evidenceDir}`);
    return 0;
  } catch (e) {
    if (e instanceof TantularError || /** @type {any} */ (e)?.code?.startsWith?.('ERR_PARSE_ARGS')) {
      io.stderr.write(`error: ${visible(/** @type {Error} */ (e).message)}\n`);
      return 2;
    }
    throw e;
  } finally {
    input?.rl.close();
  }
}
