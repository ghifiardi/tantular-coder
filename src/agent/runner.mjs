// @ts-check
/**
 * The command helper: the ONLY shipped file that may start a program (scripts/check-forbidden-imports.mjs).
 *
 * It is a separate process. The agent, which talks to the model, stays unable to start programs under
 * Node's permission model; it leaves each command the operator approved as a file in the session's
 * private commands directory, and this helper runs it and leaves the result there.
 *
 * Every command runs in the macOS sandbox (sandbox-exec): no network, no writing outside a scratch
 * directory (so not to the workspace either: files change only through approved edits), and no reading
 * of other user data or of secret files in the workspace. The helper proves those limits when it starts
 * and refuses all commands if any of them does not hold, or on any other operating system.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

export const COMMAND_TIMEOUT_MS = 300_000;
const HEAD_BYTES = 4000;
const TAIL_BYTES = 12_000;

/**
 * Files that no command may read, wherever they are: the sandbox's version of the secret denylist that the
 * agent's own reads obey (src/security/redaction/path-denylist.mjs; a test keeps the two in step).
 * Written in lower case; the sandbox has no case-insensitive matching, so each letter becomes [xX].
 */
const anyCase = (/** @type {string} */ s) => s.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);
export const SECRET_PATHS = [
  // Directories, with everything in them. `.tantular-coder` is a parameter below: evals run inside one.
  ...['git', 'hg', 'svn', 'ssh', 'gnupg', 'aws', 'azure', 'gcloud', 'kube', 'docker', 'secrets'].map((d) => `/\\.${d}(/|$)`),
  '/secrets(/|$)',
  // Files.
  ...[
    '\\.env[^/]*', '[^/]*\\.env',
    '[^/]*\\.(pem|key|p12|pfx|jks|keystore|p8|ppk|asc|gpg|kdbx)', '[^/]*\\.(kubeconfig|keychain|keychain-db)',
    '[^/]*\\.tfstate(\\.backup)?', '[^/]*\\.tfvars(\\.json)?',
    'id_(rsa|dsa|ecdsa|ed25519)(_sk)?(\\.pub)?', 'service[-_]?account[^/]*\\.json',
    '\\.npmrc', '\\.pypirc', '[._]netrc', '\\.git-credentials', '\\.htpasswd', 'credentials(\\.json)?', 'credentials\\.yml\\.enc',
    'credentials\\.tfrc\\.json', 'application_default_credentials\\.json', 'known_hosts', 'authorized_keys', '\\.(bash|zsh)_history',
    'settings\\.local\\.json', '\\.pgpass', 'pgpass\\.conf', '\\.my\\.cnf', '\\.s3cfg', '\\.boto', '\\.dockercfg', '\\.vault-token',
    '\\.terraformrc', 'terraform\\.rc', 'wallet\\.dat', 'kubeconfig',
  ].map((f) => `/${f}$`),
].map(anyCase);

/** Later rules win. Paths of this computer arrive as parameters, never spliced into this text. */
export const SANDBOX_PROFILE = `(version 1)
(deny default)
(allow process-exec process-fork)
(allow signal (target same-sandbox))
(allow process-info* (target same-sandbox))
(allow sysctl-read)
(allow ipc-posix-sem)
(allow pseudo-tty)
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.logger"))
(allow file-read* file-map-executable)
(deny file-read-data (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/private/var/root") (subpath "/Library/Keychains"))
(allow file-read-data (subpath (param "WS")) (subpath (param "NODE")))
(deny file-read-data (subpath (param "OWN")) ${SECRET_PATHS.map((r) => `(regex #"${r}")`).join(' ')})
(deny file-read-data (subpath (param "SESSION")))
(allow file-read-data file-write* (subpath (param "SCRATCH")))
(allow file-write-data (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))
(allow file-ioctl (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))
`;

/**
 * `node`: the Node.js that "tantular setup" installed for Tantular Coder, or absent. Commands may read it, not change it.
 * @typedef {{ workspace: string, dir: string, scratch: string, node?: string }} Places
 */
/** @typedef {(places: Places, script: string) => { file: string, args: string[] }} Wrap */

/**
 * The shell for a command. The bash of macOS writes here-documents (<<) to a system folder that the sandbox closes, with no
 * way to choose another; zsh, reading the command as sh would, puts them where TMPPREFIX says: in the scratch directory.
 * @param {string} script
 */
export const shellFor = (script) => (script.includes('<<') ? ['/bin/zsh', '--emulate', 'sh', '-f', '-c', script] : ['/bin/bash', '--noprofile', '--norc', '-c', script]);

/** @type {Wrap} */
export const macSandbox = (p, script) => ({
  file: '/usr/bin/sandbox-exec',
  // Without a Node.js of its own, the parameter names the session's directory, which a later rule closes.
  args: ['-D', `WS=${p.workspace}`, '-D', `NODE=${p.node || p.dir}`, '-D', `OWN=${path.join(p.workspace, '.tantular-coder')}`, '-D', `SESSION=${p.dir}`, '-D', `SCRATCH=${p.scratch}`, '-p', SANDBOX_PROFILE, ...shellFor(script)],
});

/**
 * Run one command to its end. Output keeps its beginning and its end when it is long.
 * @param {Places} places @param {string} command
 * @param {{ wrap: Wrap, timeoutMs?: number, cancelled?: () => boolean, extraEnv?: Record<string, string> }} o
 * @returns {Promise<{ exit_code: number|null, signal: string|null, timed_out: boolean, cancelled: boolean, output: string, ms: number }>}
 */
export function runCommand(places, command, o) {
  const started = performance.now();
  const { file, args } = o.wrap(places, command);
  return new Promise((resolve) => {
    let head = Buffer.alloc(0);
    let tail = Buffer.alloc(0);
    let dropped = 0;
    let timedOut = false;
    let cancelled = false;
    // Only these variables: tokens in the operator's environment never reach a command.
    const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: places.scratch, TMPDIR: places.scratch, TMPPREFIX: path.join(places.scratch, 'zsh'), LANG: process.env.LANG ?? 'en_US.UTF-8', TERM: 'dumb', NO_COLOR: '1', CI: '1', ...o.extraEnv };
    // Node.js 22.24 hands its own --permission flags on to every child in NODE_OPTIONS. They are meant for this helper: in a
    // command they would only stop Node.js from reading the project. What limits a command is the sandbox.
    const child = spawn('/usr/bin/env', ['-u', 'NODE_OPTIONS', file, ...args], { cwd: places.workspace, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const killGroup = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    };
    const take = (/** @type {Buffer} */ b) => {
      if (head.length < HEAD_BYTES) {
        const n = Math.min(b.length, HEAD_BYTES - head.length);
        head = Buffer.concat([head, b.subarray(0, n)]);
        b = b.subarray(n);
      }
      tail = Buffer.concat([tail, b]);
      if (tail.length > TAIL_BYTES) {
        dropped += tail.length - TAIL_BYTES;
        tail = tail.subarray(tail.length - TAIL_BYTES);
      }
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const watch = setInterval(() => {
      if (performance.now() - started > (o.timeoutMs ?? COMMAND_TIMEOUT_MS)) timedOut = true;
      else if (o.cancelled?.()) cancelled = true;
      if (timedOut || cancelled) killGroup();
    }, 100);
    let done = false;
    const finish = (/** @type {number|null} */ code, /** @type {string|null} */ signal, extra = '') => {
      if (done) return;
      done = true;
      clearInterval(watch);
      const output = `${head.toString('utf8')}${dropped ? `\n[... ${dropped} bytes left out ...]\n` : ''}${tail.toString('utf8')}${extra}`;
      resolve({ exit_code: code, signal, timed_out: timedOut, cancelled, output, ms: Math.round(performance.now() - started) });
    };
    child.on('error', (e) => finish(null, null, `could not start: ${e.message}`));
    // Programs left running in the background end with their command.
    child.on('exit', killGroup);
    child.on('close', finish);
  });
}

/**
 * Check, by trying, that the sandbox really holds.
 * @param {Places} places @param {Wrap} wrap @returns {Promise<string|null>} the problem, or null
 */
export async function sandboxProblem(places, wrap) {
  const mark = randomBytes(8).toString('hex');
  const secret = path.join(places.dir, `probe-${mark}`);
  const written = path.join(places.dir, `written-${mark}`);
  writeFileSync(secret, `secret-${mark}`, { mode: 0o600 });
  const tests = [
    'echo "works" > "$TMPDIR/probe" && cat "$TMPDIR/probe"',
    `cat "$SECRET"`,
    `echo x > "$WRITTEN"`,
    `if : > "$PROBE_WS"; then echo "ws-written"; rm -f "$PROBE_WS"; fi`,
    // Refused by the sandbox: "Operation not permitted". Without it: "Connection refused", or success.
    `if (exec 3<>/dev/tcp/127.0.0.1/9) 2>"$TMPDIR/net" || ! grep -q "not permitted" "$TMPDIR/net"; then echo "net-open"; fi`,
    'true',
  ].join('\n');
  const r = await runCommand(places, tests, { wrap, timeoutMs: 15_000, extraEnv: { SECRET: secret, WRITTEN: written, PROBE_WS: path.join(places.workspace, `.tantular-probe-${mark}`) } });
  if (r.exit_code !== 0 || !r.output.includes('works')) return `the sandbox did not start (${r.output.trim().slice(0, 200) || `exit ${r.exit_code}`})`;
  if (r.output.includes(`secret-${mark}`)) return 'the sandbox did not stop reading private files';
  if (existsSync(written) || r.output.includes('ws-written')) return 'the sandbox did not stop writing files';
  if (r.output.includes('net-open')) return 'the sandbox did not stop network access';

  // The same rules on a small project that holds secrets, because the real one may have none to try.
  const project = path.join(places.dir, `probe-project-${mark}`);
  const files = ['open.txt', 'secrets/a.txt', '.Azure/a', '.git/config', '.pgpass', 'Service-Account.json', 'app.env', '.tantular-coder/a'];
  for (const f of files) {
    mkdirSync(path.dirname(path.join(project, f)), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(project, f), `${f}-${mark}\n`, { mode: 0o600 });
  }
  const s = await runCommand({ workspace: project, dir: path.join(places.dir, `probe-none-${mark}`), scratch: places.scratch }, `cat ${files.join(' ')}; true`, { wrap, timeoutMs: 15_000 });
  const seen = files.filter((f) => s.output.includes(`${f}-${mark}`));
  if (!seen.includes('open.txt')) return 'the sandbox did not allow reading the project';
  if (seen.length > 1) return `the sandbox did not stop reading secret files (${seen.slice(1).join(', ')})`;
  return null;
}

/** Write a file so that a reader never sees half of it. @param {string} file @param {unknown} value */
function put(file, value) {
  writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/**
 * Serve requests until `stopped()`. One command at a time.
 * @param {{ workspace: string, dir: string, node?: string, wrap?: Wrap, check?: boolean, stopped: () => boolean }} o
 */
export async function serveCommands(o) {
  const places = { workspace: o.workspace, dir: o.dir, scratch: path.join(o.dir, 'scratch'), node: o.node };
  mkdirSync(places.scratch, { recursive: true, mode: 0o700 });
  const wrap = o.wrap ?? macSandbox;
  let problem = null;
  if (!o.wrap && process.platform !== 'darwin') problem = 'commands need the macOS sandbox';
  else if (o.check !== false) problem = await sandboxProblem(places, wrap);
  put(path.join(o.dir, 'ready.json'), { ok: problem === null, problem });
  if (problem !== null) return;
  while (!o.stopped()) {
    const next = readdirSync(o.dir).filter((f) => /^\d{4}\.request\.json$/.test(f)).sort().find((f) => !existsSync(path.join(o.dir, f.replace('request', 'result'))));
    if (!next) {
      await new Promise((r) => setTimeout(r, 50));
      continue;
    }
    const base = path.join(o.dir, next.slice(0, 4));
    const { command } = JSON.parse(readFileSync(`${base}.request.json`, 'utf8'));
    // A command the system refuses to start (for example, one that is too long) is a failed command, not the end of this helper.
    const failed = (/** @type {any} */ e) => ({ exit_code: null, signal: null, timed_out: false, cancelled: false, output: `could not start: ${e?.message ?? e}`, ms: 0 });
    put(`${base}.result.json`, await runCommand(places, String(command), { wrap, cancelled: () => o.stopped() || existsSync(`${base}.cancel`) }).catch(failed));
  }
}
