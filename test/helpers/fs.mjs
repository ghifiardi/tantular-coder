// Test helpers: temporary workspaces and content hashing. Trusted, project-owned code.
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, lstatSync, readlinkSync, rmSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

/**
 * Why `dir` or an ancestor fails the H02 evidence-location rule for ancestors (owned by root or the
 * current user; not group- or world-writable, sticky or not), or null when it passes.
 * @param {string} dir
 * @returns {string|null}
 */
function insecureAncestry(dir) {
  const me = typeof process.getuid === 'function' ? process.getuid() : null;
  for (let p = dir; ; p = path.dirname(p)) {
    const st = lstatSync(p);
    if (me !== null && st.uid !== 0 && st.uid !== me) return 'an ancestor is owned by another user';
    if ((st.mode & 0o022) !== 0) return 'an ancestor is group- or world-writable';
    if (path.dirname(p) === p) return null;
  }
}

/** Below the home directory: the secure per-user fallback, outside shared temporary directories. */
export const FALLBACK_SEGMENTS = ['.cache', 'tantular-coder-test-fixtures'];

/**
 * Create (if needed) and validate the per-user fallback under `home`, component by component, BEFORE
 * it is used: the home directory must pass the ancestry rule, and every component below it must be a
 * real directory (not a symbolic link) owned by the current user and not group- or world-writable.
 * New components are created with mode 0700. Nothing is created below an insecure component.
 * @param {string} home
 */
function perUserFallback(home) {
  const realHome = realpathSync.native(home);
  const homeProblem = insecureAncestry(realHome);
  if (homeProblem) throw new Error(`home directory: ${homeProblem}`);
  const me = typeof process.getuid === 'function' ? process.getuid() : null;
  let cur = realHome;
  for (const seg of FALLBACK_SEGMENTS) {
    cur = path.join(cur, seg);
    try {
      mkdirSync(cur, { mode: 0o700 });
    } catch (e) {
      if (/** @type {any} */ (e)?.code !== 'EEXIST') throw e;
    }
    const st = lstatSync(cur);
    if (st.isSymbolicLink()) throw new Error(`${seg}: is a symbolic link`);
    if (!st.isDirectory()) throw new Error(`${seg}: is not a directory`);
    if (me !== null && st.uid !== me) throw new Error(`${seg}: is owned by another user`);
    if ((st.mode & 0o022) !== 0) throw new Error(`${seg}: is group- or world-writable`);
  }
  return cur;
}

/**
 * Select a base for temporary fixtures that satisfies the H02 ancestor rule, so fixtures may hold
 * evidence directories. Candidates, in order; the first secure one wins:
 *   1. the OS temporary directory (TMPDIR; a per-user 0700 directory on macOS);
 *   2. RUNNER_TEMP (CI runners);
 *   3. XDG_RUNTIME_DIR (the per-user runtime directory);
 *   4. a per-user fallback below the home directory (FALLBACK_SEGMENTS), validated component by
 *      component before use. It serves standard Linux setups where only /tmp (1777, NOT secure
 *      under the strict rule) is available, and is only created when 1-3 all fail.
 * Bases are canonical (native realpath): the rule refuses symbolic links in evidence paths. Throws a
 * diagnostic naming every candidate and why it failed when none qualifies.
 * @param {{ tmpdir?: string, env?: Record<string, string|undefined>, home?: string }} [o]
 * @returns {{ base: string, source: 'TMPDIR'|'RUNNER_TEMP'|'XDG_RUNTIME_DIR'|'per-user fallback' }}
 */
export function selectSecureTempBase(o = {}) {
  const env = o.env ?? process.env;
  /** @type {[string, string|undefined][]} */
  const candidates = [['TMPDIR', o.tmpdir ?? os.tmpdir()], ['RUNNER_TEMP', env.RUNNER_TEMP], ['XDG_RUNTIME_DIR', env.XDG_RUNTIME_DIR]];
  const failures = [];
  for (const [source, c] of candidates) {
    if (!c) {
      failures.push(`${source}: not set`);
      continue;
    }
    try {
      const real = realpathSync.native(c);
      const problem = insecureAncestry(real);
      if (!problem) return { base: real, source: /** @type {any} */ (source) };
      failures.push(`${source} (${c}): ${problem}`);
    } catch (e) {
      failures.push(`${source} (${c}): ${/** @type {any} */ (e)?.code ?? 'unusable'}`);
    }
  }
  const home = o.home ?? os.homedir();
  try {
    return { base: perUserFallback(home), source: 'per-user fallback' };
  } catch (e) {
    failures.push(`per-user fallback (${path.join(home, ...FALLBACK_SEGMENTS)}): ${/** @type {any} */ (e)?.message ?? 'unusable'}`);
  }
  throw new Error(`no temporary directory with a secure ancestry (owned by root or you, not group- or world-writable, no symbolic links) is available for test fixtures. Tried: ${failures.join('; ')}. Set TMPDIR to such a directory.`);
}

/** @type {string|null} */
let secureBase = null;
const secureTempBase = () => (secureBase ??= selectSecureTempBase().base);

/** Create a temp directory (mode 0700) under a secure, canonical base. */
export function tempDir(prefix = 'tc-test-') {
  return realpathSync.native(mkdtempSync(path.join(secureTempBase(), prefix)));
}

/**
 * Create a workspace from a { 'rel/path': 'content' } map.
 * @param {Record<string, string>} files
 */
export function makeWorkspace(files) {
  const base = tempDir();
  const root = path.join(base, 'ws');
  mkdirSync(root);
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return { base, root, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

/** Deterministic hash of a directory tree (names, types, contents, link targets). */
export function hashTree(root) {
  const h = createHash('sha256');
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const p = path.join(dir, name);
      const st = lstatSync(p);
      const rel = path.relative(root, p);
      if (st.isSymbolicLink()) h.update(`L:${rel}->${readlinkSync(p)}\n`);
      else if (st.isDirectory()) {
        h.update(`D:${rel}\n`);
        walk(p);
      } else h.update(`F:${rel}:${createHash('sha256').update(readFileSync(p)).digest('hex')}\n`);
    }
  };
  walk(root);
  return h.digest('hex');
}

/**
 * Fake secrets assembled at runtime so that no credential-shaped literal is committed to the
 * public repository (avoids secret-scanner noise). These are NOT real credentials.
 */
export const CANARY = {
  aws: ['AK', 'IA', 'TANTULARCANARY01'].join(''),
  github: ['gh', 'p_', 'TantularCanaryToken0123456789abcdefghij'].join(''),
  generic: 'tantular-canary-value-7f3a9c',
};
