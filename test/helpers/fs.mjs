// Test helpers: temporary workspaces and content hashing. Trusted, project-owned code.
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, lstatSync, readlinkSync, rmSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

/**
 * True when `dir` and every ancestor are owned by root or the current user and none is group- or
 * world-writable (sticky or not): the H02 evidence-location rule for ancestors.
 * @param {string} dir
 */
function hasSecureAncestry(dir) {
  const me = typeof process.getuid === 'function' ? process.getuid() : null;
  for (let p = dir; ; p = path.dirname(p)) {
    const st = lstatSync(p);
    if (me !== null && st.uid !== 0 && st.uid !== me) return false;
    if ((st.mode & 0o022) !== 0) return false;
    if (path.dirname(p) === p) return true;
  }
}

/** @type {string|null} */
let secureBase = null;

/**
 * A base for temporary fixtures that satisfies the H02 ancestor rule, so fixtures may hold evidence
 * directories. The first secure candidate wins: the OS temporary directory (secure on macOS, where it
 * is a per-user 0700 directory), then the CI runner's temporary directory, then the per-user runtime
 * directory. Linux /tmp (1777) is NOT secure under the strict rule. Canonical (native realpath), as
 * the rule refuses symbolic links in evidence paths (macOS /var is one).
 */
function secureTempBase() {
  if (secureBase) return secureBase;
  const candidates = [os.tmpdir(), process.env.RUNNER_TEMP, process.env.XDG_RUNTIME_DIR].filter(Boolean);
  for (const c of candidates) {
    try {
      const real = realpathSync.native(/** @type {string} */ (c));
      if (hasSecureAncestry(real)) return (secureBase = real);
    } catch {
      // not usable: try the next candidate
    }
  }
  throw new Error(`no temporary directory with a secure ancestry (owned by root or you, not group- or world-writable) among: ${candidates.join(', ')}. Set TMPDIR to such a directory.`);
}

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
