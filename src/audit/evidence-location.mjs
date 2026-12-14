// @ts-check
/**
 * Evidence-location policy (Phase 1B H02; threats T25 and T26).
 *
 * Decides, WITHOUT creating or modifying anything, whether a directory may receive the evidence of
 * a new run. Refusals are PolicyErrors with stable rule IDs:
 *
 *   evidence-inside-workspace  the location is the workspace or lies inside it
 *   evidence-too-broad         the filesystem root, the home directory, an ancestor of the home
 *                              directory, or an ancestor of the workspace
 *   evidence-not-empty         an existing directory with any entry (hidden files included)
 *   evidence-not-directory     an existing non-directory, or a path below a file
 *   evidence-not-owned         an existing directory owned by another user
 *   evidence-symlink           the location, or any component of the path, is a symbolic link
 *                              (no exception for system links: supply the canonical path)
 *   evidence-not-canonical     the path differs from its on-disk form (case, Unicode normalization
 *                              or a symbolic link that could not be identified as such)
 *   evidence-insecure-parent   an ancestor that is group- or world-writable (the sticky bit is NOT
 *                              an exception), or owned by a user other than root or the current user
 *   evidence-unverifiable      a mandatory check could not be performed
 *
 * Identity (T26). Paths are compared by their on-disk identity, not their spelling:
 *   1. canonical paths come from the native realpath, which returns the on-disk name of existing
 *      components (case and Unicode form on case- or normalization-insensitive filesystems), and
 *      the requested path must equal its canonical form (no symbolic-link traversal);
 *   2. where metadata is readable, device and inode numbers are compared with those of the
 *      workspace and the home directory (a backstop that does not depend on name folding).
 * No lowercase or Unicode folding is applied: distinct directories on case-sensitive filesystems
 * stay distinct.
 *
 * Verification scope (owner decision, H02 remediation). Every check is MANDATORY and fails closed,
 * with one exception: when the caller states that the Node permission model is active, ancestors
 * outside the granted paths cannot be inspected without widening grants. Those ancestors, and only
 * those, are out of scope: every ancestor that CAN be inspected is still checked in full, and the
 * location itself and the directory it would be created in are mandatory. (Denials need not be
 * contiguous: Node 22 was observed to allow inspecting the filesystem root while intermediate
 * ancestors were denied, depending on the grant set.) The result says
 * `verification: 'scoped'` and lists what was out of scope, so the caller can disclose it before
 * any provider work and record it in the evidence log and the manifest. Out-of-scope checks are
 * never reported as passed.
 *
 * This is a point-in-time check: the writer (EvidenceLog) re-validates the directory and creates
 * its files exclusively, but a local attacker able to modify ancestors between the check and the
 * write is not excluded (TOCTOU).
 */
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PolicyError } from '../core/errors.mjs';

/** @param {unknown} e */
const code = (e) => /** @type {any} */ (e)?.code;
const isPermissionModelDenial = (/** @type {unknown} */ e) => code(e) === 'ERR_ACCESS_DENIED';
const uid = () => (typeof process.getuid === 'function' ? process.getuid() : null);

/**
 * The on-disk canonical form of a path: the native realpath of its longest existing prefix, followed
 * by the remaining (not yet existing) components.
 * @param {string} p
 */
export function canonicalPath(p) {
  const abs = path.resolve(p);
  /** @type {string[]} */
  const rest = [];
  let probe = abs;
  for (;;) {
    try {
      return path.join(realpathSync.native(probe), ...rest);
    } catch (e) {
      if (code(e) === 'ENOENT' && probe !== path.dirname(probe)) {
        // A missing target may hide a dangling symbolic link, which a later mkdir would follow.
        // Mandatory: a denial on this lstat fails closed.
        let dangling = false;
        try {
          dangling = lstatSync(probe).isSymbolicLink();
        } catch (le) {
          if (isPermissionModelDenial(le)) throw le;
        }
        if (dangling) throw new PolicyError('evidence-symlink', 'a component of the path is a dangling symbolic link');
        rest.unshift(path.basename(probe));
        probe = path.dirname(probe);
        continue;
      }
      if (code(e) === 'ENOTDIR') throw new PolicyError('evidence-not-directory', 'a component of the path is not a directory');
      if (isPermissionModelDenial(e)) throw e;
      throw new PolicyError('evidence-unverifiable', `cannot resolve the path (${code(e) ?? 'error'})`);
    }
  }
}

/** True when `child` is `parent` or lies inside it (path-segment aware). */
const within = (/** @type {string} */ child, /** @type {string} */ parent) =>
  child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

/** Existing ancestors of `p` (excluding `p`), nearest first, up to the filesystem root. */
function ancestors(/** @type {string} */ p) {
  const out = [];
  let cur = path.dirname(p);
  for (;;) {
    out.push(cur);
    const up = path.dirname(cur);
    if (up === cur) return out;
    cur = up;
  }
}

/**
 * @typedef {{ dir: string, exists: boolean, verification: 'full'|'scoped', out_of_scope: string[], unverified_ancestors: number }} EvidenceLocation
 */

/**
 * @param {{ dir: string, workspaceRoot: string, home?: string, permissionModel?: boolean }} o
 *   permissionModel: true only when the Node permission model is active; only then may a denial on
 *   an ancestor above the grants be treated as out of scope.
 * @returns {EvidenceLocation}
 */
export function checkEvidenceLocation(o) {
  const home = o.home ?? os.homedir();
  /** @type {Set<string>} */
  const outOfScope = new Set();
  const scopedAllowed = o.permissionModel === true;
  const unverifiable = (/** @type {string} */ what, /** @type {unknown} */ e) =>
    new PolicyError('evidence-unverifiable', `cannot verify ${what} (${code(e) ?? 'error'})`);

  const requested = path.resolve(o.dir);
  // The requested location itself must not be a symbolic link (checked BEFORE canonicalisation,
  // which would resolve the link away). Mandatory: a denial fails closed.
  try {
    if (lstatSync(requested).isSymbolicLink()) throw new PolicyError('evidence-symlink', 'the evidence directory is a symbolic link');
  } catch (e) {
    if (e instanceof PolicyError) throw e;
    if (isPermissionModelDenial(e)) throw e;
    if (code(e) === 'ENOTDIR') throw new PolicyError('evidence-not-directory', 'a component of the path is not a directory');
    if (code(e) !== 'ENOENT') throw new PolicyError('evidence-unverifiable', `cannot inspect the evidence directory (${code(e)})`);
  }
  const dir = canonicalPath(requested);
  const ws = canonicalPath(o.workspaceRoot);
  const homeCanon = (() => {
    try {
      return canonicalPath(home);
    } catch {
      return path.resolve(home);
    }
  })();

  // 1. Containment by canonical path.
  if (within(dir, ws)) throw new PolicyError('evidence-inside-workspace', '--evidence-dir must be outside the workspace');
  if (dir === path.parse(dir).root) throw new PolicyError('evidence-too-broad', 'refusing the filesystem root as an evidence directory');
  if (within(homeCanon, dir)) throw new PolicyError('evidence-too-broad', 'refusing the home directory or an ancestor of it as an evidence directory');
  if (within(ws, dir)) throw new PolicyError('evidence-too-broad', 'refusing an ancestor of the workspace as an evidence directory');

  // 2. No symbolic-link traversal: the requested path must be its own canonical form. This needs no
  //    metadata access, so it holds under the permission model too. Where metadata is readable a
  //    symbolic link is named as such; otherwise the difference is reported as non-canonical.
  if (dir !== requested) {
    for (const p of [...ancestors(requested).reverse(), requested]) {
      let l = null;
      try {
        l = lstatSync(p);
      } catch {
        continue;
      }
      if (l.isSymbolicLink()) throw new PolicyError('evidence-symlink', 'a component of the evidence path is a symbolic link; supply the canonical path');
    }
    throw new PolicyError('evidence-not-canonical', `the evidence path differs from its on-disk form; supply the canonical path: ${dir}`);
  }

  // 3. The location itself (mandatory when it exists; a denial fails closed).
  /** @type {import('node:fs').Stats|null} */
  let st = null;
  try {
    st = lstatSync(dir);
  } catch (e) {
    if (code(e) === 'ENOTDIR') throw new PolicyError('evidence-not-directory', 'a component of the path is not a directory');
    if (code(e) !== 'ENOENT') {
      if (isPermissionModelDenial(e)) throw e;
      throw new PolicyError('evidence-unverifiable', `cannot inspect the evidence directory (${code(e)})`);
    }
  }
  if (st) {
    if (st.isSymbolicLink()) throw new PolicyError('evidence-symlink', 'the evidence directory is a symbolic link');
    if (!st.isDirectory()) throw new PolicyError('evidence-not-directory', 'the evidence location is not a directory');
    if (uid() !== null && st.uid !== uid()) throw new PolicyError('evidence-not-owned', 'the evidence directory is owned by another user');
    if (readdirSync(dir).length > 0) throw new PolicyError('evidence-not-empty', 'the evidence directory is not empty; evidence of another run is never reused or modified');
  }

  // 4. Ancestors, nearest first: ownership and write permissions (no sticky exemption). The
  //    nearest EXISTING ancestor is where the location would be created: it is always mandatory.
  //    Under the permission model, an ancestor the model blocks is out of scope (counted); every
  //    other ancestor is checked in full.
  let nearestExisting = !st;
  let denied = 0;
  for (const a of ancestors(dir)) {
    /** @type {import('node:fs').Stats|null} */
    let l = null;
    try {
      l = lstatSync(a);
    } catch (e) {
      if (code(e) === 'ENOENT') continue;
      if (isPermissionModelDenial(e) && scopedAllowed && !nearestExisting) {
        denied += 1;
        continue;
      }
      throw unverifiable(nearestExisting ? 'the directory the evidence directory would be created in' : 'an ancestor of the evidence directory', e);
    }
    nearestExisting = false;
    const me = uid();
    if (me !== null && l.uid !== 0 && l.uid !== me) throw new PolicyError('evidence-insecure-parent', 'an ancestor of the evidence directory is owned by another user');
    if ((l.mode & 0o022) !== 0) throw new PolicyError('evidence-insecure-parent', 'an ancestor of the evidence directory is group- or world-writable');
  }
  if (denied) outOfScope.add('ownership and write permissions of ancestors above the permission-model grants');

  // 5. Identity by device and inode, independent of how the filesystem folds names. A backstop to
  //    the canonical comparison above; under the permission model, entries outside the grants are
  //    out of scope (recorded), every other failure fails closed.
  const id = (/** @type {import('node:fs').Stats} */ s) => `${s.dev}:${s.ino}`;
  const idOf = (/** @type {string} */ p) => {
    try {
      return id(lstatSync(p));
    } catch (e) {
      if (code(e) === 'ENOENT') return null;
      if (isPermissionModelDenial(e) && scopedAllowed) {
        outOfScope.add('device and inode identity backstop for paths outside the permission-model grants');
        return null;
      }
      throw unverifiable('path identity', e);
    }
  };
  const wsId = idOf(ws);
  const homeId = idOf(homeCanon);
  for (const a of [...(st ? [dir] : []), ...ancestors(dir)]) {
    const aid = idOf(a);
    if (aid && wsId && aid === wsId) throw new PolicyError('evidence-inside-workspace', '--evidence-dir must be outside the workspace');
  }
  if (st) {
    const dirId = id(st);
    for (const a of [ws, ...ancestors(ws)]) if (idOf(a) === dirId) throw new PolicyError('evidence-too-broad', 'refusing an ancestor of the workspace as an evidence directory');
    if (homeId) for (const a of [homeCanon, ...ancestors(homeCanon)]) if (idOf(a) === dirId) throw new PolicyError('evidence-too-broad', 'refusing the home directory or an ancestor of it as an evidence directory');
  }

  return { dir, exists: Boolean(st), verification: outOfScope.size ? 'scoped' : 'full', out_of_scope: [...outOfScope], unverified_ancestors: denied };
}
