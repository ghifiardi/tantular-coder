// @ts-check
/**
 * Separate local run ledger (Phase 1B H06).
 *
 * An append-only JSONL file, kept OUTSIDE every evidence directory, with one signed, hash-chained
 * entry per signed run. Each entry binds the run ID, the evidence chain head, the manifest digest,
 * the evidence directory's canonical path and the signer's key fingerprint, and links to the
 * previous entry's hash.
 *
 * What a surviving ledger detects (verifyLedger, verifyLedgerRuns): deletion of a ledgered run's
 * directory, substitution of a run's directory with other evidence (including another legitimately
 * signed run), and gaps, reordering, edits or forged entries in the ledger itself. Truncation of the
 * ledger's tail is detected only against a head retained elsewhere (expectedHead). Separation is of
 * LOCATION, not of control: an actor who controls the local account can rewrite or delete the ledger,
 * the evidence and the key together, and that remains undetectable locally (L4 residual).
 */
import { openSync, writeSync, fsyncSync, closeSync, readFileSync, existsSync, unlinkSync, lstatSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { PolicyError } from '../core/errors.mjs';
import { canonicalJson, sha256, verifyEvidenceDir } from './evidence.mjs';
import { assertProtectedLocation, signText, verifyText } from './signing.mjs';
import { canonicalPath } from './evidence-location.mjs';

export const LEDGER_SCHEMA = 'tantular-coder.ledger-entry/1';
export const LEDGER_GENESIS = '0'.repeat(64);

/**
 * The signed and hashed bytes of an entry: the UTF-8 canonical JSON of its body (every field except
 * `hash` and `signature`).
 * @param {Record<string, unknown>} entry
 */
export function ledgerEntryBytes(entry) {
  const { hash: _h, signature: _s, ...body } = entry;
  return canonicalJson(body);
}

/**
 * Parse a ledger file. A final line without a newline is a torn (interrupted) write.
 * @param {string} file
 * @returns {{ entries: any[], torn: boolean, error: string|null }}
 */
export function readLedger(file) {
  if (!existsSync(file)) return { entries: [], torn: false, error: null };
  const raw = readFileSync(file, 'utf8');
  const torn = raw.length > 0 && !raw.endsWith('\n');
  const lines = raw.split('\n');
  if (!torn) lines.pop();
  else lines.pop(); // the torn fragment is not an entry
  const entries = [];
  for (let i = 0; i < lines.length; i += 1) {
    try {
      entries.push(JSON.parse(lines[i]));
    } catch {
      return { entries, torn, error: `ledger line ${i + 1} is not valid JSON` };
    }
  }
  return { entries, torn, error: null };
}

/**
 * Verify the ledger's structure and signatures against a public key.
 * @param {string} file
 * @param {{ publicKey: import('node:crypto').KeyObject, fingerprint: string }} key
 * @param {{ expectedHead?: string }} [o]
 * @returns {{ ok: boolean, entries: any[], head: string, count: number, errors: string[], expected_head_found: boolean|null }}
 */
export function verifyLedger(file, key, o = {}) {
  /** @type {string[]} */
  const errors = [];
  if (!existsSync(file)) errors.push('the ledger file does not exist');
  const { entries, torn, error } = readLedger(file);
  if (error) errors.push(error);
  if (torn) errors.push('the ledger ends with a partial entry (interrupted write or truncation)');
  let prev = LEDGER_GENESIS;
  const runs = new Set();
  entries.forEach((e, i) => {
    const at = `ledger entry ${i + 1}`;
    if (!e || typeof e !== 'object' || e.schema !== LEDGER_SCHEMA) {
      errors.push(`${at} has an unknown format`);
      return;
    }
    if (e.seq !== i + 1) errors.push(`${at}: sequence gap (seq ${e.seq})`);
    if (e.prev !== prev) errors.push(`${at}: broken link to the previous entry (gap or rewrite)`);
    const bytes = ledgerEntryBytes(e);
    if (sha256(bytes) !== e.hash) errors.push(`${at}: hash mismatch (entry edited)`);
    if (e.public_key_fingerprint !== key.fingerprint) errors.push(`${at}: signed by a different key`);
    else if (!verifyText(key.publicKey, bytes, e.signature)) errors.push(`${at}: signature does not verify`);
    if (runs.has(e.run_id)) errors.push(`${at}: run ${String(e.run_id)} is ledgered twice`);
    runs.add(e.run_id);
    prev = typeof e.hash === 'string' ? e.hash : prev;
  });
  /** @type {boolean|null} */
  let expectedFound = null;
  if (o.expectedHead !== undefined) {
    // Entries are read from an untrusted file and may be structurally invalid (for example JSON null):
    // those were reported above and never match a retained head.
    expectedFound = o.expectedHead === LEDGER_GENESIS || entries.some((e) => e?.hash === o.expectedHead);
    if (!expectedFound) errors.push('the retained ledger head is not in the ledger: the ledger was truncated or rewritten');
  }
  return { ok: errors.length === 0, entries, head: prev, count: entries.length, errors, expected_head_found: expectedFound };
}

/** @param {number} ms */
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Run `fn` while holding the ledger's lock file (`<ledger>.lock`, created exclusively). Concurrent
 * appenders wait up to `waitMs`. A lock left by an interrupted process is never broken
 * automatically: the operator removes it after checking that no append is running.
 * @template T
 * @param {string} file @param {() => T} fn @param {{ waitMs?: number }} [o]
 * @returns {T}
 */
export function withLedgerLock(file, fn, o = {}) {
  const lock = `${file}.lock`;
  const deadline = Date.now() + (o.waitMs ?? 2000);
  let fd;
  for (;;) {
    try {
      fd = openSync(lock, 'wx', 0o600);
      break;
    } catch (e) {
      if (/** @type {any} */ (e)?.code !== 'EEXIST') throw e;
      if (Date.now() >= deadline) throw new PolicyError('ledger-busy', `the ledger is locked (${path.basename(lock)} exists). If no other signing process is running, an earlier one was interrupted: verify the ledger, then remove the lock file`);
      pause(25);
    }
  }
  try {
    writeSync(fd, `${process.pid}\n`);
    closeSync(fd);
    return fn();
  } finally {
    unlinkSync(lock);
  }
}

/**
 * Check (and create, mode 0700) the ledger's parent directory and the ledger's location.
 * @param {string} file @param {{ evidenceDirs?: string[], home?: string }} [o]
 */
export function prepareLedgerLocation(file, o = {}) {
  // The path AS GIVEN must not be a symbolic link (the location check below resolves links).
  try {
    if (lstatSync(path.resolve(file)).isSymbolicLink()) throw new PolicyError('ledger-location', 'the ledger must be a regular file, not a link');
  } catch (e) {
    if (e instanceof PolicyError) throw e;
  }
  const target = assertProtectedLocation(file, { label: 'ledger', evidenceDirs: o.evidenceDirs, home: o.home });
  const parent = path.dirname(target);
  if (!existsSync(parent)) mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (existsSync(target)) {
    const st = lstatSync(target);
    if (st.isSymbolicLink() || !st.isFile()) throw new PolicyError('ledger-location', 'the ledger must be a regular file, not a link');
  }
  return target;
}

/**
 * Append one signed entry. Must be called while holding the ledger lock. Refuses to append to a
 * ledger that does not verify (including a torn final entry) or that already holds the run.
 * The entry is written with a single write and fsync.
 * @param {string} file
 * @param {{ privateKey: import('node:crypto').KeyObject, publicKey: import('node:crypto').KeyObject, fingerprint: string }} key
 * @param {{ run_id: string, chain_head: string, manifest_sha256: string, evidence_dir: string, recorded_at: string }} rec
 */
export function appendLedgerEntry(file, key, rec) {
  const current = verifyLedger(file, key);
  const existing = existsSync(file);
  const fatal = current.errors.filter((e) => !(e === 'the ledger file does not exist' && !existing));
  if (fatal.length > 0) throw new PolicyError('ledger-invalid', `the ledger does not verify; nothing was appended: ${fatal.join('; ')}`);
  if (current.entries.some((e) => e.run_id === rec.run_id)) throw new PolicyError('ledger-duplicate-run', 'the run is already in the ledger');
  const body = {
    schema: LEDGER_SCHEMA,
    seq: current.count + 1,
    prev: current.head,
    run_id: rec.run_id,
    chain_head: rec.chain_head,
    manifest_sha256: rec.manifest_sha256,
    evidence_dir: rec.evidence_dir,
    public_key_fingerprint: key.fingerprint,
    recorded_at: rec.recorded_at,
  };
  const bytes = canonicalJson(body);
  const entry = { ...body, hash: sha256(bytes), signature: signText(key.privateKey, bytes) };
  const fd = openSync(file, 'a', 0o600);
  try {
    writeSync(fd, `${JSON.stringify(entry)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return { head: entry.hash, count: body.seq };
}

/**
 * Find a run's ledger entry and compare it with verified evidence.
 * @param {any[]} entries @param {string} dir @param {{ run_id?: string, head?: string, manifest_sha256?: string }} v
 * @returns {string|null} a problem, or null when the evidence matches its entry
 */
export function compareWithLedger(entries, dir, v) {
  const entry = entries.find((e) => e?.run_id === v.run_id);
  if (!entry) return 'the run is not in the ledger';
  if (entry.chain_head !== v.head || entry.manifest_sha256 !== v.manifest_sha256) return 'the evidence differs from its ledger entry (substitution or rewrite)';
  if (entry.evidence_dir !== canonicalPath(dir)) return 'the run was ledgered at a different evidence directory (substitution or move)';
  return null;
}

/**
 * Verify the ledger and every run it lists: each recorded evidence directory must exist, verify as
 * signed by the key, and match its entry.
 * @param {string} file
 * @param {{ publicKey: import('node:crypto').KeyObject, fingerprint: string }} key
 * @param {{ expectedHead?: string }} [o]
 */
export function verifyLedgerRuns(file, key, o = {}) {
  const ledger = verifyLedger(file, key, o);
  /** @type {string[]} */
  const missing = [];
  /** @type {{ run_id: string, problem: string }[]} */
  const mismatched = [];
  for (const e of ledger.entries) {
    if (typeof e?.evidence_dir !== 'string' || !existsSync(e.evidence_dir)) {
      missing.push(String(e?.run_id));
      continue;
    }
    const v = verifyEvidenceDir(e.evidence_dir, { publicKey: key });
    if (v.status !== 'signed') {
      mismatched.push({ run_id: String(e.run_id), problem: `evidence does not verify as signed (${v.status}${v.error ? `: ${v.error}` : ''})` });
      continue;
    }
    if (v.run_id !== e.run_id || v.head !== e.chain_head || v.manifest_sha256 !== e.manifest_sha256) {
      mismatched.push({ run_id: String(e.run_id), problem: 'the directory holds different evidence than ledgered (substitution or rewrite)' });
    }
  }
  return { ...ledger, ok: ledger.ok && missing.length === 0 && mismatched.length === 0, missing, mismatched };
}
