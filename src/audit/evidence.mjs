// @ts-check
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { redactDeep } from '../security/redaction/redact.mjs';

export const GENESIS = '0'.repeat(64);

/**
 * Canonical JSON (sorted keys) so hashes are stable.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const obj = /** @type {Record<string, unknown>} */ (value);
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`;
}

/** @param {string} s */
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/**
 * @param {{ seq: number, ts: string, type: string, data: unknown, prev: string }} body
 */
function hashEvent(body) {
  return sha256(canonicalJson(body));
}

/**
 * Append-only, hash-chained audit log. Every event's data is deep-redacted before it is hashed or
 * persisted, so secrets never reach evidence files. Optionally persisted as JSONL (mode 0600) in a
 * directory created with mode 0700.
 */
export class EvidenceLog {
  /**
   * @param {{ dir?: string|null, clock: { nowIso(): string }, runId: string }} opts
   */
  constructor(opts) {
    this.dir = opts.dir ?? null;
    this.clock = opts.clock;
    this.runId = opts.runId;
    /** @type {{ seq: number, ts: string, type: string, data: unknown, prev: string, hash: string }[]} */
    this.events = [];
    this.head = GENESIS;
    this.sealed = false;
    if (this.dir) {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      chmodSync(this.dir, 0o700);
      this.file = path.join(this.dir, 'events.jsonl');
      if (existsSync(this.file)) throw new Error('evidence directory already contains events.jsonl; refusing to overwrite');
      writeFileSync(this.file, '', { mode: 0o600 });
    }
  }

  /**
   * @param {string} type
   * @param {unknown} [data]
   */
  record(type, data = {}) {
    if (this.sealed) throw new Error('evidence log is sealed');
    const body = { seq: this.events.length + 1, ts: this.clock.nowIso(), type, data: redactDeep(data), prev: this.head };
    const event = { ...body, hash: hashEvent(body) };
    this.events.push(event);
    this.head = event.hash;
    if (this.file) appendFileSync(this.file, `${JSON.stringify(event)}\n`);
    return event;
  }

  /**
   * Write an auxiliary artefact (e.g. a patch proposal) inside the evidence directory.
   * Content is redacted. Returns the relative artefact name and its sha256.
   * @param {string} name simple relative name, e.g. proposals/0001.diff
   * @param {string} content
   */
  writeArtifact(name, content) {
    if (!/^[a-z0-9_-]+(\/[a-z0-9_.-]+)?$/i.test(name) || name.includes('..')) throw new Error(`invalid artifact name ${name}`);
    const safe = /** @type {string} */ (redactDeep(content));
    const digest = sha256(safe);
    if (this.dir) {
      const target = path.join(this.dir, name);
      mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, safe, { mode: 0o600, flag: 'wx' });
    }
    return { name, sha256: digest, content: safe };
  }

  /**
   * Seal the log: records a final event and writes manifest.json with the chain head.
   * @param {Record<string, unknown>} manifest
   */
  seal(manifest) {
    const final = this.record('run.sealed', { events: this.events.length + 1 });
    this.sealed = true;
    const full = redactDeep({ ...manifest, run_id: this.runId, chain_head: final.hash, event_count: this.events.length });
    if (this.dir) writeFileSync(path.join(this.dir, 'manifest.json'), `${JSON.stringify(full, null, 2)}\n`, { mode: 0o600 });
    return full;
  }
}

/**
 * Verify a hash chain. Returns { ok, error? , index? }.
 * @param {{ seq: number, ts: string, type: string, data: unknown, prev: string, hash: string }[]} events
 */
export function verifyChain(events) {
  let prev = GENESIS;
  for (let i = 0; i < events.length; i += 1) {
    const e = events[i];
    if (e.seq !== i + 1) return { ok: false, index: i, error: 'sequence gap' };
    if (e.prev !== prev) return { ok: false, index: i, error: 'broken link' };
    const expected = hashEvent({ seq: e.seq, ts: e.ts, type: e.type, data: e.data, prev: e.prev });
    if (expected !== e.hash) return { ok: false, index: i, error: 'hash mismatch' };
    prev = e.hash;
  }
  return { ok: true, head: prev };
}

/**
 * Read and verify an evidence directory.
 * @param {string} dir
 */
export function verifyEvidenceDir(dir) {
  const raw = readFileSync(path.join(dir, 'events.jsonl'), 'utf8');
  const events = raw.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const result = verifyChain(events);
  if (!result.ok) return result;
  const manifestPath = path.join(dir, 'manifest.json');
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (manifest.chain_head !== result.head) return { ok: false, error: 'manifest chain_head does not match events' };
  }
  return result;
}
