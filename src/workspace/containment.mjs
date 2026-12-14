// @ts-check
/**
 * Workspace containment: the ONLY module that maps model-supplied paths to filesystem objects.
 * PROTECTED PATH: changes require human review.
 *
 * Controls (discovery report §10 T2–T5, §11):
 *  - relative POSIX paths only; reject NUL/control chars, absolute paths, drive letters, "~",
 *    backslashes and any ".." segment;
 *  - lstat every component: symbolic links are refused (no following, even to in-root targets);
 *  - realpath containment check as a second, independent test;
 *  - regular files only; hard-linked files (nlink > 1) refused;
 *  - secret denylist (case-insensitive) and git-ignored paths refused;
 *  - files opened with O_NOFOLLOW and the opened descriptor's dev/ino compared with the checked
 *    path to narrow (not eliminate) check-to-use races.
 * Residual risk: a concurrently mutating, hostile local filesystem can still race these checks.
 *
 * Workspace-root identity (Phase 1B H02, T26): the root and the home directory are compared by
 * on-disk identity: the native realpath (on-disk case and Unicode form of existing components) and,
 * where metadata is readable, device and inode numbers. No case or Unicode folding is applied, so
 * distinct directories on case-sensitive filesystems stay distinct.
 */
import { lstatSync, realpathSync, readFileSync, openSync, fstatSync, readSync, closeSync, constants as FS } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PolicyError } from '../core/errors.mjs';
import { deniedPathRule } from '../security/redaction/path-denylist.mjs';
import { parseIgnore, isIgnored } from './ignore-rules.mjs';

export const MAX_PATH_LENGTH = 1024;
export const MAX_FILE_BYTES = 1024 * 1024; // files larger than this are never read

/**
 * Validate and normalise a model-supplied relative path. Pure: no filesystem access.
 * @param {unknown} input
 * @returns {string} normalised POSIX relative path ('' for the workspace root)
 */
export function normalizeRelPath(input) {
  if (typeof input !== 'string') throw new PolicyError('path-type', 'path must be a string');
  if (input.length > MAX_PATH_LENGTH) throw new PolicyError('path-too-long', `path longer than ${MAX_PATH_LENGTH}`);
  if (input.includes('\0')) throw new PolicyError('path-nul', 'path contains NUL');
  // eslint-disable-next-line no-control-regex
  if (/[\u0001-\u001f\u007f]/.test(input)) throw new PolicyError('path-control-char', 'path contains control characters');
  if (input.includes('\\')) throw new PolicyError('path-backslash', 'backslashes are not allowed in paths');
  if (input.startsWith('/') || /^[A-Za-z]:/.test(input)) throw new PolicyError('path-absolute', 'absolute paths are not allowed');
  if (input.startsWith('~')) throw new PolicyError('path-home', 'home-relative paths are not allowed');
  const segments = input.split('/').filter((s) => s !== '' && s !== '.');
  if (segments.some((s) => s === '..')) throw new PolicyError('path-traversal', 'parent-directory segments are not allowed');
  return segments.join('/');
}

export class Workspace {
  /**
   * @param {string} root realpath of the workspace root
   * @param {{ excludeIgnored: boolean, denyHardlinks: boolean }} options
   * @param {import('./ignore-rules.mjs').IgnoreRule[]} ignoreRules
   */
  constructor(root, options, ignoreRules) {
    this.root = root;
    this.options = options;
    this.ignoreRules = ignoreRules;
    this.name = path.basename(root);
  }

  /**
   * Open a workspace. Refuses the filesystem root, the home directory and any ancestor of it.
   * @param {string} rootPath
   * @param {{ excludeIgnored?: boolean, denyHardlinks?: boolean }} [options]
   */
  static open(rootPath, options = {}) {
    if (typeof rootPath !== 'string' || !rootPath) throw new PolicyError('workspace-invalid', 'workspace path required');
    let root;
    try {
      root = realpathSync.native(path.resolve(rootPath));
    } catch {
      throw new PolicyError('workspace-not-found', 'workspace does not exist');
    }
    if (!lstatSync(root).isDirectory()) throw new PolicyError('workspace-not-directory', 'workspace is not a directory');
    const home = safeRealpath(os.homedir());
    if (root === path.parse(root).root) throw new PolicyError('workspace-too-broad', 'refusing the filesystem root as a workspace');
    if (home && (root === home || home.startsWith(root + path.sep))) {
      throw new PolicyError('workspace-too-broad', 'refusing the home directory (or an ancestor) as a workspace');
    }
    if (home && isSameOrAncestorByIdentity(root, home)) {
      throw new PolicyError('workspace-too-broad', 'refusing the home directory (or an ancestor) as a workspace');
    }
    let ignoreText = '';
    try {
      const gi = path.join(root, '.gitignore');
      const st = lstatSync(gi);
      if (st.isFile() && st.size <= 256 * 1024) ignoreText = readFileSync(gi, 'utf8');
    } catch {
      /* no .gitignore */
    }
    return new Workspace(
      root,
      { excludeIgnored: options.excludeIgnored ?? true, denyHardlinks: options.denyHardlinks ?? true },
      parseIgnore(ignoreText),
    );
  }

  /**
   * Resolve a model-supplied path to a checked filesystem object.
   * @param {unknown} input
   * @param {{ expect?: 'file'|'dir'|'any' }} [opts]
   * @returns {{ rel: string, abs: string, isDir: boolean, size: number, dev: number, ino: number }}
   */
  resolve(input, opts = {}) {
    const rel = normalizeRelPath(input);
    const denied = rel ? deniedPathRule(rel) : null;
    if (denied) throw new PolicyError(denied, 'path is on the secret/sensitive denylist', { path: rel });

    // Walk each component with lstat: refuse symbolic links anywhere in the path.
    let current = this.root;
    const parts = rel ? rel.split('/') : [];
    let st = lstatSync(this.root);
    for (let i = 0; i < parts.length; i += 1) {
      current = path.join(current, parts[i]);
      try {
        st = lstatSync(current);
      } catch {
        throw new PolicyError('path-not-found', 'path does not exist', { path: rel });
      }
      if (st.isSymbolicLink()) throw new PolicyError('symlink-denied', 'symbolic links are not followed', { path: parts.slice(0, i + 1).join('/') });
      if (i < parts.length - 1 && !st.isDirectory()) throw new PolicyError('path-not-found', 'path component is not a directory', { path: rel });
    }

    // Independent containment check on the canonical path.
    const real = safeRealpath(current);
    if (!real || (real !== this.root && !real.startsWith(this.root + path.sep))) {
      throw new PolicyError('outside-workspace', 'resolved path is outside the workspace', { path: rel });
    }

    const isDir = st.isDirectory();
    if (!isDir && !st.isFile()) throw new PolicyError('special-file', 'only regular files and directories are accessible', { path: rel });
    if (this.options.excludeIgnored && rel && isIgnored(this.ignoreRules, rel, isDir)) {
      throw new PolicyError('gitignored', 'path is excluded by .gitignore', { path: rel });
    }
    if (!isDir && this.options.denyHardlinks && st.nlink > 1) {
      throw new PolicyError('hardlink-denied', 'hard-linked files are not read', { path: rel });
    }
    if (opts.expect === 'file' && isDir) throw new PolicyError('not-a-file', 'path is a directory', { path: rel });
    if (opts.expect === 'dir' && !isDir) throw new PolicyError('not-a-directory', 'path is not a directory', { path: rel });
    return { rel, abs: current, isDir, size: st.size, dev: st.dev, ino: st.ino };
  }

  /**
   * Read a window of a text file safely.
   * @param {unknown} input
   * @param {{ offset?: number, limit: number }} opts
   * @returns {{ rel: string, text: string, bytes: number, totalBytes: number, truncated: boolean }}
   */
  readText(input, opts) {
    const target = this.resolve(input, { expect: 'file' });
    if (target.size > MAX_FILE_BYTES) throw new PolicyError('file-too-large', `file larger than ${MAX_FILE_BYTES} bytes`, { path: target.rel });
    const offset = Math.max(0, opts.offset ?? 0);
    const fd = openSync(target.abs, FS.O_RDONLY | FS.O_NOFOLLOW | (FS.O_NONBLOCK ?? 0));
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.dev !== target.dev || st.ino !== target.ino) {
        throw new PolicyError('race-detected', 'file changed between check and open', { path: target.rel });
      }
      const probe = Buffer.alloc(Math.min(8192, st.size));
      readSync(fd, probe, 0, probe.length, 0);
      if (probe.includes(0)) throw new PolicyError('binary-file', 'binary files are not read', { path: target.rel });
      const length = Math.max(0, Math.min(opts.limit, st.size - offset));
      const buf = Buffer.alloc(length);
      const n = length > 0 ? readSync(fd, buf, 0, length, offset) : 0;
      return { rel: target.rel, text: buf.subarray(0, n).toString('utf8'), bytes: n, totalBytes: st.size, truncated: offset + n < st.size };
    } finally {
      closeSync(fd);
    }
  }

  /**
   * Whether a relative path (already normalised) may be listed or searched (no throw).
   * @param {string} rel
   * @param {boolean} isDir
   */
  isVisible(rel, isDir) {
    if (deniedPathRule(rel)) return false;
    if (this.options.excludeIgnored && isIgnored(this.ignoreRules, rel, isDir)) return false;
    return true;
  }
}

/** @param {string} p */
function safeRealpath(p) {
  try {
    return realpathSync.native(p);
  } catch {
    return null;
  }
}

/**
 * True when `dir` is `target` or one of its ancestors, compared by device and inode. Metadata that
 * cannot be read (for example outside the Node permission model's grants) is skipped: the
 * canonical-path comparison above remains the primary check.
 * @param {string} dir @param {string} target
 */
function isSameOrAncestorByIdentity(dir, target) {
  let want;
  try {
    const st = lstatSync(dir);
    want = `${st.dev}:${st.ino}`;
  } catch {
    return false;
  }
  for (let cur = target; ; cur = path.dirname(cur)) {
    try {
      const st = lstatSync(cur);
      if (`${st.dev}:${st.ino}` === want) return true;
    } catch {
      /* unreadable or absent: no identity evidence */
    }
    if (path.dirname(cur) === cur) return false;
  }
}
