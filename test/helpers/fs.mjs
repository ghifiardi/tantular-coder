// Test helpers: temporary workspaces and content hashing. Trusted, project-owned code.
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, lstatSync, readlinkSync, rmSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

/** Create a temp directory (realpath'd, since macOS /var is a symlink to /private/var). */
export function tempDir(prefix = 'tc-test-') {
  return realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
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
