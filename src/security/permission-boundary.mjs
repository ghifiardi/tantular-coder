// @ts-check
/**
 * Filesystem permission boundary validation (Phase 1B H03; threat T24, limitation L2).
 *
 * Validates the LAUNCH CONFIGURATION of a confined run: every permission-related flag the Node
 * process was started with, from `process.execArgv` and from the `NODE_OPTIONS` environment
 * variable, is enumerated and compared with the expected grant set. A secondary check asks
 * `process.permission.has()` about the expected paths and selected sensitive paths.
 *
 * Assurance (three levels; only the first two are claimed):
 *   1. launch-configuration validation   claimed
 *   2. selected permission probes         claimed (secondary)
 *   3. complete effective permissions     NOT claimed: Node 22 has no API that returns the runtime's
 *      effective grant set, so levels 1 and 2 strongly indicate, but cannot prove, that the
 *      effective permissions equal the expected ones.
 *
 * Refusals (PolicyError) with stable rule IDs:
 *   permission-grant-unparseable  a permission-related flag or grant source that cannot be
 *                                 enumerated exactly: an unsupported Node version, an unknown or
 *                                 negated permission flag, a value given to --permission, a comma
 *                                 "list", a relative path, an empty value, ambiguous NODE_OPTIONS
 *                                 quoting, a configuration-file grant source, or a permission model
 *                                 enabled by no enumerated flag
 *   permission-grant-unexpected   a grant outside the expected set: an extra or broader path, a
 *                                 wildcard, a non-canonical alias (symbolic link, case variant), a
 *                                 write grant on a read-only path, a prohibited capability
 *                                 (--allow-child-process, --allow-worker, --allow-addons,
 *                                 --allow-wasi), or a sensitive path a probe finds granted
 *   permission-grant-missing      an expected grant is absent (enumeration or probe)
 *
 * Behaviour measured on Node 22.17.0 and 22.24.0 (the only versions the enumerator accepts); the two
 * read the flags below identically:
 *   - grants are effective from execArgv and from NODE_OPTIONS (absent from execArgv), including
 *     NODE_OPTIONS loaded through --env-file (it is visible in process.env.NODE_OPTIONS);
 *   - repeated --allow-fs-read/--allow-fs-write flags each add a grant; a comma-separated value is
 *     ONE literal path (with a deprecation warning), not a list;
 *   - "--allow-fs-read <path>" (separate token) is accepted, as are underscore spellings
 *     ("--allow_fs_read"); "--no-permission" disables the model; "--permission=<x>" enables it;
 *   - "*" grants everything and "<dir>/*" grants a subtree;
 *   - "/a/", "/./a", "//a" and "/b/../a" grant "/a" (normalized); a case variant or a symbolic-link
 *     path is matched literally and does not grant the real location;
 *   - --experimental-config-file and --experimental-default-config-file load grants (even
 *     --permission itself) that appear in neither execArgv nor NODE_OPTIONS;
 *   - GRANT-ORDER DEFECT: when read grants span more than one top-level directory, some orders make
 *     the filesystem root itself listable (readdir and lstat of "/" are allowed, and
 *     process.permission.has() reports "/" granted); nothing below "/" was exposed in any measured
 *     case. Grants within one top-level directory, or two top-level directories where the second
 *     holds exactly one grant given LAST, were never affected. Node applies NODE_OPTIONS grants
 *     BEFORE execArgv grants, so "last" means last in that combined order. The "/" probe below refuses every
 *     affected launch (fail closed); `orderReadGrants` gives doctor a safe order where one exists.
 *     Measured only on 22.17.0: on 22.24.0 none of 310 grant orders exposed "/". The ordering and the
 *     probe stay in place for both.
 * Differences measured on 22.24.0 (it is stricter; prefer it, because 22.17.0 lacks later security
 * fixes of the permission model, among them CVE-2026-58043, CVE-2026-21715 and CVE-2026-106073):
 *   - resolving a path (realpath) needs a read grant, so a path that is not granted, or does not exist
 *     below a directory that is not granted, is "unresolvable" here and is refused under that rule;
 *   - no path outside the grants was reported as granted in 150 random grant sets (22.17.0: 27 sets).
 * Re-validate this module and its tests on every Node upgrade.
 *
 * Nothing is read from the granted paths: only path resolution (native realpath) and the
 * permission API are used.
 */
import { realpathSync, lstatSync, statSync } from 'node:fs';
import path from 'node:path';
import { PolicyError } from '../core/errors.mjs';

/** Node versions this enumerator has been validated against (exact match on process.version). */
export const SUPPORTED_NODE_VERSIONS = ['v22.24.0', 'v22.17.0'];

const FS_FLAGS = new Map([
  ['allow-fs-read', 'fs.read'],
  ['allow-fs-write', 'fs.write'],
]);
const ENABLE_FLAGS = new Set(['permission', 'experimental-permission']);
const PROHIBITED_FLAGS = new Set(['allow-child-process', 'allow-worker', 'allow-addons', 'allow-wasi']);
const UNENUMERABLE_SOURCES = new Set(['experimental-config-file', 'experimental-default-config-file']);
/** Capability scopes probed with process.permission.has(); each must be false. */
const PROHIBITED_SCOPES = ['child', 'worker', 'wasi', 'addon'];

const unparseable = (/** @type {string} */ msg) => new PolicyError('permission-grant-unparseable', msg);
const unexpected = (/** @type {string} */ msg) => new PolicyError('permission-grant-unexpected', msg);
const missingGrant = (/** @type {string} */ msg) => new PolicyError('permission-grant-missing', msg);

/** A flag name as Node matches it: without leading dashes, underscores read as dashes. */
const flagName = (/** @type {string} */ raw) => raw.replace(/^--?/, '').replaceAll('_', '-');
/** Whether a normalized flag name concerns permissions in any way. */
const permissionRelated = (/** @type {string} */ name) =>
  ENABLE_FLAGS.has(name) || FS_FLAGS.has(name) || PROHIBITED_FLAGS.has(name) || UNENUMERABLE_SOURCES.has(name) || name.startsWith('allow-') || name.includes('permission') || name.includes('config-file');

/**
 * Split NODE_OPTIONS into tokens the way Node 22 does for the supported subset: whitespace separates
 * tokens; a double-quoted segment may contain spaces. Backslashes and single quotes are not
 * interpreted here: if either appears, permission-related content fails closed as ambiguous.
 * @param {string} s
 * @returns {string[]}
 */
export function tokenizeNodeOptions(s) {
  if (/[\\']/.test(s) && /allow|permission|config-file/i.test(s)) {
    throw unparseable('NODE_OPTIONS uses backslashes or single quotes together with permission-related options; its grants cannot be enumerated exactly');
  }
  /** @type {string[]} */
  const out = [];
  let cur = '';
  let inToken = false;
  let quoted = false;
  for (const ch of s) {
    if (ch === '"') {
      quoted = !quoted;
      inToken = true;
      continue;
    }
    if (!quoted && /\s/.test(ch)) {
      if (inToken) out.push(cur);
      cur = '';
      inToken = false;
      continue;
    }
    cur += ch;
    inToken = true;
  }
  if (quoted) throw unparseable('NODE_OPTIONS has an unterminated double quote');
  if (inToken) out.push(cur);
  return out;
}

/**
 * Enumerate permission-related flags from one source. Non-permission options are ignored.
 * @param {string[]} tokens
 * @param {'execArgv'|'NODE_OPTIONS'} source
 */
function enumerateSource(tokens, source) {
  let enabled = false;
  /** @type {{ scope: 'fs.read'|'fs.write', value: string, source: string }[]} */
  const grants = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok.startsWith('-') || tok === '-' || tok === '--') continue;
    const eq = tok.indexOf('=');
    const name = flagName(eq === -1 ? tok : tok.slice(0, eq));
    const inline = eq === -1 ? null : tok.slice(eq + 1);
    if (name.startsWith('no-') && permissionRelated(name.slice(3))) throw unparseable(`${source}: negated permission flag "--${name}" is not supported`);
    if (!permissionRelated(name)) continue;
    if (ENABLE_FLAGS.has(name)) {
      if (inline !== null) throw unparseable(`${source}: "--${name}" takes no value`);
      enabled = true;
    } else if (FS_FLAGS.has(name)) {
      let value = inline;
      if (value === null) {
        const next = tokens[i + 1];
        if (next === undefined || next.startsWith('-')) throw unparseable(`${source}: "--${name}" has no path`);
        value = next;
        i += 1;
      }
      grants.push({ scope: /** @type {'fs.read'|'fs.write'} */ (FS_FLAGS.get(name)), value, source });
    } else if (PROHIBITED_FLAGS.has(name)) {
      throw unexpected(`${source}: "--${name}" grants a prohibited capability`);
    } else if (UNENUMERABLE_SOURCES.has(name)) {
      throw unparseable(`${source}: "--${name}" can carry permission grants that cannot be enumerated`);
    } else {
      throw unparseable(`${source}: unknown permission-related flag "--${name}"`);
    }
  }
  return { enabled, grants };
}

/**
 * The canonical form of an absolute path: the native realpath of its longest existing prefix, then
 * the remaining components. Used for both grants and expected paths.
 * @param {string} p
 */
export function canonicalGrantPath(p) {
  const abs = path.resolve(p);
  /** @type {string[]} */
  const rest = [];
  let probe = abs;
  for (;;) {
    try {
      return path.join(realpathSync.native(probe), ...rest);
    } catch (e) {
      const code = /** @type {any} */ (e)?.code;
      if ((code === 'ENOENT' || code === 'ENOTDIR') && probe !== path.dirname(probe)) {
        // a dangling symbolic link is an alias too: keep its own name so it never compares equal
        try {
          if (lstatSync(probe).isSymbolicLink()) return `${abs}\0dangling-link`;
        } catch {
          /* not present */
        }
        rest.unshift(path.basename(probe));
        probe = path.dirname(probe);
        continue;
      }
      return `${abs}\0unresolvable`;
    }
  }
}

/**
 * Validate one grant value and return its canonical path.
 * @param {{ scope: string, value: string, source: string }} g
 */
function grantPath(g) {
  const v = g.value;
  const where = `${g.source}: --allow-${g.scope === 'fs.read' ? 'fs-read' : 'fs-write'}`;
  if (v === '') throw unparseable(`${where} has an empty path`);
  if (v.includes('*')) throw unexpected(`${where} uses a wildcard ("${v}"); wildcard grants are refused`);
  if (v.includes(',')) throw unparseable(`${where} contains a comma ("${v}"); Node 22 treats it as one literal path, not a list`);
  if (!path.isAbsolute(v)) throw unparseable(`${where} is relative ("${v}"); give an absolute path`);
  const normalized = path.resolve(v);
  const canonical = canonicalGrantPath(normalized);
  if (canonical !== normalized) throw unexpected(`${where} names a path that is not its canonical on-disk form (a symbolic link, a case or Unicode variant, or unresolvable): "${v}"`);
  return canonical;
}

/** True when `child` is `parent` or lies inside it (path-segment aware). */
const within = (/** @type {string} */ child, /** @type {string} */ parent) =>
  child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

/**
 * The expected grant set of a confined model run (owner decisions, H03):
 *   read:  the installation, the workspace, the evidence location, and each input file the command
 *          names (--mock-script, --policy-file, --system-prompt-file) that none of those covers;
 *   write: the evidence location only.
 * The evidence location is the explicit --evidence-dir, or the default evidence root when it is
 * omitted (the run directory is created below it at runtime); null for --no-evidence-files.
 * All paths canonical. Shared by the CLI (validation) and doctor (the printed invocation).
 * @param {{ installDir: string, workspace: string, evidence: string|null, inputFiles?: string[] }} o
 * @returns {{ read: string[], write: string[] }}
 */
export function expectedGrantSet(o) {
  const base = [o.installDir, o.workspace, ...(o.evidence ? [o.evidence] : [])].map(canonicalGrantPath);
  const read = [...base];
  for (const f of o.inputFiles ?? []) {
    const c = canonicalGrantPath(f);
    if (!base.some((b) => within(c, b))) read.push(c);
  }
  return { read: [...new Set(read)], write: o.evidence ? [canonicalGrantPath(o.evidence)] : [] };
}

/** The top-level directory of an absolute path ("/srv/a/b" -> "/srv"). */
const topLevel = (/** @type {string} */ p) => {
  const root = path.parse(p).root;
  const first = p.slice(root.length).split(path.sep)[0];
  return root + first;
};

/**
 * Order read grants so that Node 22.17's grant-order defect (see the header) is not triggered,
 * where a safe order is known: one top-level directory (any order), or two where one of them holds
 * exactly one grant (that grant goes last). Otherwise `safe` is false: no invocation with these
 * paths can pass the "/" probe on Node 22.17.
 * @param {string[]} paths canonical, distinct
 * @returns {{ ordered: string[], safe: boolean, top_level_directories: number }}
 */
export function orderReadGrants(paths) {
  /** @type {Map<string, string[]>} */
  const groups = new Map();
  for (const p of paths) groups.set(topLevel(p), [...(groups.get(topLevel(p)) ?? []), p]);
  const g = [...groups.values()];
  if (g.length <= 1) return { ordered: [...paths], safe: true, top_level_directories: g.length };
  if (g.length === 2) {
    const single = g.find((x) => x.length === 1);
    if (single) {
      const other = g.find((x) => x !== single) ?? [];
      return { ordered: [...other, ...single], safe: true, top_level_directories: 2 };
    }
  }
  return { ordered: [...paths], safe: false, top_level_directories: g.length };
}

/**
 * Why a path cannot be expressed as an exact Node 22 grant, or null. (A comma or "*" would be read
 * as a literal-path list or a wildcard; such paths can never pass validation.)
 * @param {string} p
 */
export function inexpressibleGrant(p) {
  if (p.includes('*')) return 'contains "*", which Node treats as a wildcard';
  if (p.includes(',')) return 'contains ",", which Node 22 does not accept in a grant path';
  if (p.includes('\0')) return 'cannot be resolved to a canonical path';
  return null;
}

/**
 * Why a supplied input file (--mock-script, --policy-file, --system-prompt-file) cannot be granted
 * exactly, or null. An input must resolve to an existing REGULAR file: a directory (or any other
 * type) would make its exact grant a directory-wide or otherwise non-file grant. Fails closed:
 * a type that cannot be verified is a refusal, never a pass.
 *   - not granted under the permission model (its type cannot be read) -> permission-grant-missing
 *   - missing, a directory or another non-regular type                -> permission-grant-unexpected
 *   - unresolvable, or any other error                                 -> permission-grant-unparseable
 * @param {string} p as given on the command line
 * @returns {{ rule: string, message: string } | null}
 */
export function inputFileProblem(p) {
  const c = canonicalGrantPath(p);
  if (c.includes('\0')) return { rule: 'permission-grant-unparseable', message: `input file "${p}" cannot be resolved to a canonical path` };
  let st;
  try {
    st = statSync(c);
  } catch (e) {
    const code = /** @type {any} */ (e)?.code;
    if (code === 'ERR_ACCESS_DENIED') return { rule: 'permission-grant-missing', message: `input file "${c}" is not granted, so its type cannot be verified; grant exactly this file` };
    if (code === 'ENOENT' || code === 'ENOTDIR') return { rule: 'permission-grant-unexpected', message: `input file "${c}" does not exist; only an existing regular file can be granted` };
    return { rule: 'permission-grant-unparseable', message: `input file "${c}": its type cannot be verified (${code ?? 'error'})` };
  }
  if (!st.isFile()) return { rule: 'permission-grant-unexpected', message: `input file "${c}" is ${st.isDirectory() ? 'a directory' : 'not a regular file'}; only a regular file can be granted` };
  return null;
}

/**
 * @typedef {{
 *   node_version: string,
 *   sources: { execArgv: number, NODE_OPTIONS: number },
 *   grants: { read: string[], write: string[] },
 *   probes: { checked: number, sensitive_paths: number, capabilities: string[] },
 *   assurance: string,
 * }} LaunchValidation
 */

export const ASSURANCE_STATEMENT =
  'launch configuration validated (execArgv and NODE_OPTIONS) and selected permission probes passed; complete effective runtime permissions are not enumerable on Node 22 and are not claimed';

/**
 * Enumerate the permission grants of a launch without validating them against an expected set.
 * Throws permission-grant-unparseable or permission-grant-unexpected for what cannot be enumerated
 * or is never acceptable.
 * @param {{ execArgv: string[], nodeOptions?: string, nodeVersion: string }} o
 */
export function enumerateLaunchGrants(o) {
  if (!SUPPORTED_NODE_VERSIONS.includes(o.nodeVersion)) {
    throw unparseable(`the permission-grant enumerator is validated for Node ${SUPPORTED_NODE_VERSIONS.join(', ')} only (running ${o.nodeVersion})`);
  }
  const a = enumerateSource(o.execArgv, 'execArgv');
  const b = enumerateSource(o.nodeOptions ? tokenizeNodeOptions(o.nodeOptions) : [], 'NODE_OPTIONS');
  return { enabled: a.enabled || b.enabled, grants: [...a.grants, ...b.grants], counts: { execArgv: a.grants.length, NODE_OPTIONS: b.grants.length } };
}

/**
 * Validate a confined launch: the enumerated grants must equal the expected set exactly (after
 * normalization and canonicalization; repeated grants count once), and the probes must agree.
 * @param {{
 *   execArgv: string[], nodeOptions?: string, nodeVersion: string,
 *   expected: { read: string[], write: string[] },
 *   sensitive: string[],
 *   permission: { has(scope: string, ref?: string): boolean } | null | undefined,
 *   inputFiles?: string[],
 * }} o  expected paths must already be canonical (canonicalGrantPath); inputFiles as given
 * @returns {LaunchValidation}
 */
export function validateLaunchConfiguration(o) {
  const e = enumerateLaunchGrants(o);
  if (!o.permission) throw unparseable('the permission model is not active');
  if (!e.enabled) throw unparseable('the permission model is active but no --permission flag was found in execArgv or NODE_OPTIONS (an unenumerated grant source, such as a configuration file)');
  // Every supplied input must be an existing regular file before any grant is accepted for it.
  for (const f of o.inputFiles ?? []) {
    const problem = inputFileProblem(f);
    if (problem) throw new PolicyError(problem.rule, problem.message);
  }

  const expectedRead = new Set(o.expected.read);
  const expectedWrite = new Set(o.expected.write);
  /** @type {Set<string>} */
  const read = new Set();
  /** @type {Set<string>} */
  const write = new Set();
  for (const g of e.grants) {
    const p = grantPath(g);
    const allowed = g.scope === 'fs.read' ? expectedRead : expectedWrite;
    if (!allowed.has(p)) {
      const broader = [...expectedRead, ...expectedWrite].some((x) => within(x, p));
      throw unexpected(`${g.source}: ${g.scope} grant "${g.value}" is ${broader ? 'broader than' : 'outside'} the expected ${g.scope === 'fs.write' ? 'write grant (the evidence directory only)' : 'read grants'}`);
    }
    (g.scope === 'fs.read' ? read : write).add(p);
  }
  for (const p of expectedRead) if (!read.has(p)) throw missingGrant(`the expected read grant for "${p}" is missing`);
  for (const p of expectedWrite) if (!write.has(p)) throw missingGrant(`the expected write grant for "${p}" is missing`);

  // Secondary: selected probes must agree with the enumeration.
  const perm = o.permission;
  let checked = 0;
  for (const p of expectedRead) {
    checked += 1;
    if (!perm.has('fs.read', p)) throw missingGrant(`probe: read access to "${p}" is not granted although it was enumerated`);
  }
  for (const p of expectedWrite) {
    checked += 1;
    if (!perm.has('fs.write', p)) throw missingGrant(`probe: write access to "${p}" is not granted although it was enumerated`);
  }
  for (const s of o.sensitive) {
    // A path that cannot be resolved without a grant is probed by its plain name: with its "\0" mark the
    // question would always be answered "no", whatever is granted.
    const p = s.split('\0')[0];
    for (const scope of ['fs.read', 'fs.write']) {
      checked += 1;
      if (perm.has(scope, p)) {
        const isRoot = p === path.parse(p).root;
        throw unexpected(
          `probe: ${scope} access to a sensitive path ("${p}") is granted, which no enumerated grant explains` +
            (isRoot ? '. On Node 22.17 this happens when grants span several top-level directories in certain orders (a permission-model defect; NODE_OPTIONS grants apply before command-line grants); use the grant order printed by "tantular-coder doctor", or keep the paths under one top-level directory' : ''),
        );
      }
    }
  }
  for (const scope of PROHIBITED_SCOPES) {
    checked += 1;
    if (perm.has(scope)) throw unexpected(`probe: the "${scope}" capability is granted`);
  }
  return {
    node_version: o.nodeVersion,
    sources: e.counts,
    grants: { read: [...read].sort(), write: [...write].sort() },
    probes: { checked, sensitive_paths: o.sensitive.length, capabilities: PROHIBITED_SCOPES },
    assurance: ASSURANCE_STATEMENT,
  };
}
