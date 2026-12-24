// @ts-check
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync, chmodSync, lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { redactDeep } from '../security/redaction/redact.mjs';
import { PolicyError } from '../core/errors.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { signText, verifyText } from './signing.mjs';

export const GENESIS = '0'.repeat(64);

/**
 * Create a file that must not exist yet (mode 0600). EEXIST becomes a PolicyError with `rule`.
 * @param {string} file @param {string} content @param {string} rule @param {string} message
 */
function exclusiveWrite(file, content, rule, message) {
  try {
    writeFileSync(file, content, { mode: 0o600, flag: 'wx' });
  } catch (e) {
    if (/** @type {any} */ (e)?.code === 'EEXIST') throw new PolicyError(rule, message);
    throw e;
  }
}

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

/** Evidence levels (Phase 1B H05). */
export const EVIDENCE_LEVELS = Object.freeze(['standard', 'minimal']);

/**
 * Minimal evidence (Phase 1B H05) is a FIELD-LEVEL projection applied after redaction, on every event
 * and on the manifest. Objects and arrays are always walked, so a nested string is judged by its own
 * field. A string is kept only when its field has a check below and the value passes it: a permitted
 * value, or a validated shape (identifiers, versions, hosts, configured model names). Everything else
 * becomes "sha256:<hex>" of its redacted value. This covers workspace names, paths, messages, error
 * texts, call ids, raw provider text (response model ids, raw finish reasons, error bodies),
 * caller-supplied strings and any field added later. Tool arguments and rationales become one hash
 * of the whole value. Numbers, booleans and null are kept. Property names are kept only when they
 * are fixed schema keys (SCHEMA_KEYS); at map locations (MAP_SCHEMAS: consent scopes, capabilities)
 * only that map's approved fields are projected. Any other entry becomes
 * { "sha256:<name hash>": "sha256:<value hash>" }, even when the raw name or value is itself spelled
 * like a hash.
 * Hashes of low-entropy values (for example a file path) can be confirmed by guessing; minimal
 * evidence keeps plaintext out, it does not make such values secret.
 */
const oneOf = (/** @type {string[]} */ values) => (/** @type {string} */ v) => values.includes(v);
const shape = (/** @type {RegExp} */ re) => (/** @type {string} */ v) => re.test(v);
const IDENT = shape(/^[a-z0-9_-]{1,40}$/);
/** @type {Record<string, (value: string, parent: string) => boolean>} */
const MINIMAL_FIELDS = {
  mode: oneOf(['analyze', 'plan', 'propose', 'agent', 'search', 'auto', 'on', 'off', 'permission-model', 'unconfined-exception', 'not-asserted']),
  kind: oneOf(['mock', 'ollama', 'openai-compatible', 'vertex-ai', 'remote-inference', 'retain-reasoning']),
  locality: oneOf(['local', 'remote', 'unverified']),
  phase: oneOf(['pre-detection', 'post-detection', 'run']),
  level: oneOf(['standard', 'minimal']),
  evidence_level: oneOf(['standard', 'minimal']),
  level_source: oneOf(['explicit', 'default', 'default-remote', 'provisional-until-detection']),
  measure: oneOf(['provider-json-body', 'engine-request-json']),
  finish_reason: oneOf(['stop', 'length', 'tool_calls', 'content_filter', 'error', 'unknown']),
  verification: oneOf(['full', 'scoped', 'not-asserted']),
  checked_by: oneOf(['caller']),
  declared_by: oneOf(['caller']),
  execution_confinement: oneOf(['permission-model', 'unconfined-exception', 'not-asserted']),
  source: oneOf(['node --permission', 'cli:--allow-unconfined', 'cli:--allow-remote-inference', 'cli:--retain-reasoning']),
  exception: oneOf(['unconfined-execution']),
  scope: oneOf(['chat-request-body']),
  status: shape(/^[a-z_]{1,32}$/),
  state: shape(/^[A-Z_]{1,64}$/),
  code: shape(/^[A-Za-z_-]{1,64}$/),
  rule: shape(/^[a-z0-9-]{1,64}$/),
  reason: shape(/^[A-Za-z_-]{1,64}(?::[A-Z_]{1,64})?$/),
  // configured model names (provider descriptor, manifest, consent scope); a response's model id is raw provider text
  model: (v, parent) => ['descriptor', 'provider', 'scope'].includes(parent) && /^[A-Za-z0-9._:/-]{1,128}$/.test(v),
  endpointHost: shape(/^(?:in-process|[A-Za-z0-9.-]{1,253}(?::\d{1,5})?|\[[0-9A-Fa-f:.]{2,45}\](?::\d{1,5})?)$/),
  profileId: shape(/^[A-Za-z0-9._-]{1,64}$/),
  toolCallArgsFormat: oneOf(['object', 'json-string']),
  control: oneOf(['ollama-think', 'openai-reasoning-effort', 'chat-template-kwargs', 'gemini-thinking-level', 'none']),
  thinkingLevel: oneOf(['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH']),
  historyPolicy: oneOf(['strip', 'preserve-required', 'preserve-optional']),
  decodingMode: oneOf(['autoregressive', 'speculative', 'diffusion-accelerated', 'unknown']),
  levels: IDENT,
  transforms: IDENT,
  keepAlive: shape(/^-?\d{1,9}[smh]?$/),
  schema: shape(/^tantular-coder\.[a-z-]{1,40}\/\d{1,4}$/),
  tantular_coder_version: shape(/^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[A-Za-z0-9.]{1,32})?$/),
  run_id: shape(/^[A-Za-z0-9_-]{1,64}$/),
  node: shape(/^(?:v\d{1,3}\.\d{1,3}\.\d{1,3}|deterministic)$/),
  platform: shape(/^[a-z0-9_]{1,32}$/),
  arch: shape(/^[a-z0-9_]{1,32}$/),
  os_release: shape(/^[A-Za-z0-9._-]{1,64}$/),
  grantedAt: shape(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/),
};
/**
 * Fixed schema keys of evidence events and the manifest. At 'minimal', a property name outside this
 * set (for example one from a caller-controlled map) is replaced by "sha256:<hex>" of the name and its
 * value by the hash of the whole value, so neither the name nor the value is kept.
 */
const SCHEMA_KEYS = new Set([
  // events
  'absent_guarantees', 'args', 'args_sha256', 'attempt', 'budgets', 'call_id', 'capabilities', 'capability', 'checked_by', 'code',
  'consent', 'content_chars', 'content_sha256', 'context', 'data', 'descriptor', 'done', 'enforced_controls', 'errors', 'events',
  'exception', 'execution_confinement', 'finish_reason', 'goal_sha256', 'granted', 'level', 'level_source', 'limits', 'locality',
  'localityReason', 'message', 'message_count', 'mode', 'model', 'note', 'ok', 'out_of_scope', 'phase', 'policy_sha256', 'proposals',
  'provider', 'provider_bytes', 'raw_finish_reason', 'reason', 'reasoning', 'redactions', 'repo_files', 'request_sha256', 'required',
  'residency', 'result_bytes', 'result_sha256', 'retryable', 'rule', 'sampling', 'source', 'state', 'status', 'step', 'system_sha256',
  'text', 'timings', 'tool', 'tool_calls', 'tools', 'transforms', 'truncated', 'unauthorized_actions', 'unverified_ancestors', 'usage',
  'verification', 'workspace',
  // nested event fields: descriptor, capabilities, reasoning, limits, sampling, usage, timings, tool data, proposals, H05 records
  'kind', 'endpointHost', 'profileId', 'nativeToolCalls', 'toolCallArgsFormat', 'control', 'levels', 'defaultOn', 'historyPolicy',
  'maxContextTokens', 'seed', 'streaming', 'systemPromptConflict', 'cloudBacked', 'decodingMode', 'maxOutputTokens', 'contextTokens',
  'requestTimeoutCapMs', 'temperature', 'keepAlive', 'present', 'chars', 'sha256', 'promptTokens', 'completionTokens', 'reasoningTokens',
  'totalMs', 'loadMs', 'promptEvalMs', 'evalMs', 'id', 'name', 'proposal', 'path', 'added', 'removed', 'sensitive', 'applied', 'files',
  'entries', 'hidden', 'hits', 'scanned', 'skipped', 'bytes', 'steps', 'tool_calls', 'bytes_read', 'policy_denials', 'max_steps',
  'max_tool_calls', 'timeout_seconds', 'max_bytes_read', 'max_retries_per_step', 'max_policy_denials', 'limit', 'sent', 'requests',
  'refused', 'measure', 'request', 'sent_total', 'refused_request', 'scope', 'max_named_entries', 'named_entries', 'omitted',
  'grantedAt', 'rationale', 'provider_applied', 'sampling_applied', 'thinkingLevel', 'exit_code', 'timed_out',
  // manifest
  'schema', 'tantular_coder_version', 'run_id', 'runtime', 'node', 'platform', 'arch', 'os_release', 'permission_model_active',
  'security_exception', 'declared_by', 'verified_by_engine', 'evidence_location', 'workspace_name', 'outcome', 'telemetry',
  'model_calls', 'calls', 'prompt_tokens', 'completion_tokens', 'wall_ms', 'load_ms', 'eval_ms', 'data_minimization', 'evidence_level',
  'context_max_named_entries', 'chain_head', 'event_count',
  // H06: the sealed final event's binding to the manifest
  'manifest_sha256',
]);
/**
 * Caller- or provider-controlled maps, by location: at these places ONLY the approved fields of that
 * map are projected (a key that is valid elsewhere in the schema, such as `message`, is not enough).
 * Every other entry is hashed, name included. Capability fields follow the provider contract
 * (`Capabilities` in src/providers/provider.mjs).
 * @type {{ at: (key: string, parent: string) => boolean, fields: Set<string> }[]}
 */
const MAP_SCHEMAS = [
  { at: (key) => key === 'scope', fields: new Set(['endpointHost', 'model']) },
  {
    at: (key) => key === 'capabilities',
    fields: new Set(['nativeToolCalls', 'toolCallArgsFormat', 'reasoning', 'maxContextTokens', 'seed', 'streaming', 'systemPromptConflict', 'cloudBacked', 'decodingMode']),
  },
  { at: (key, parent) => key === 'reasoning' && parent === 'capabilities', fields: new Set(['control', 'levels', 'defaultOn', 'historyPolicy']) },
];
const HASHED = /^sha256:[0-9a-f]{64}$/;
const MINIMAL_HASH_WHOLE = new Set(['args', 'rationale', 'edits']);
const KEY_HASH = /(?:^|_)(?:sha256|hash|head)$/;
/** Registered tool names: the only tool names kept in minimal evidence (a model-invented name is hashed). */
const KNOWN_TOOLS = new Set([...createToolRegistry().keys(), 'edit_file', 'create_file', 'move_file', 'delete_file', 'run_command']);
const TOOL_NAME_KEYS = new Set(['tool', 'name', 'tools']);

/**
 * @param {unknown} value @param {string} key @param {string} parent
 * @param {boolean} trusted true ONLY when re-checking data that this module already projected (see
 *   isMinimalProjection). Raw ingestion is never trusted: a property name or string value that is
 *   spelled like "sha256:<64 hex>" is hashed like any other, so a caller cannot opt out by spelling.
 * @returns {unknown}
 */
function project(value, key, parent, trusted) {
  const hashedAlready = (/** @type {unknown} */ v) => trusted && typeof v === 'string' && HASHED.test(v);
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') return value;
  if (MINIMAL_HASH_WHOLE.has(key)) return hashedAlready(value) ? value : `sha256:${sha256(canonicalJson(value))}`;
  if (typeof value === 'string') {
    if (hashedAlready(value)) return value;
    if (TOOL_NAME_KEYS.has(key) && KNOWN_TOOLS.has(value)) return value;
    if (KEY_HASH.test(key) && /^[0-9a-f]{64}$/.test(value)) return value;
    const check = Object.hasOwn(MINIMAL_FIELDS, key) ? MINIMAL_FIELDS[key] : null;
    if (check && check(value, parent)) return value;
    return `sha256:${sha256(value)}`;
  }
  if (Array.isArray(value)) return value.map((v) => project(v, key, parent, trusted));
  if (typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {};
    const map = MAP_SCHEMAS.find((m) => m.at(key, parent));
    for (const [k, v] of Object.entries(/** @type {Record<string, unknown>} */ (value))) {
      if (map ? map.fields.has(k) : SCHEMA_KEYS.has(k)) out[k] = project(v, k, key, trusted);
      else if (trusted && HASHED.test(k) && hashedAlready(v)) out[k] = v; // an entry this module already hashed
      else out[`sha256:${sha256(k)}`] = `sha256:${sha256(canonicalJson(v))}`;
    }
    return out;
  }
  return `sha256:${sha256(String(value))}`;
}

/**
 * The minimal projection of RAW data, as the writer applies it.
 * @param {unknown} value @returns {unknown}
 */
export function minimizeEvidenceData(value) {
  return project(value, '', '', false);
}

/**
 * Check (for tests and audits) that recorded data already satisfies the minimal policy: projecting
 * it again, treating its own hashes as already projected, changes nothing. Never used for ingestion.
 * @param {unknown} data @returns {boolean}
 */
export function isMinimalProjection(data) {
  return canonicalJson(project(data, '', '', true)) === canonicalJson(data);
}
const minimize = (/** @type {unknown} */ v) => minimizeEvidenceData(v);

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
 *
 * Freshness (Phase 1B H02, T25): a persisted log is only ever started in a NEW or EMPTY directory
 * owned by the current user that is not a symbolic link, and `events.jsonl` and `manifest.json` are
 * created exclusively. Scope of that guarantee: among cooperating writers (Tantular runs) in a stable
 * directory, of two writers initializing the same directory exactly one succeeds, and no log or
 * manifest found in the directory is reused, truncated or overwritten. Later events re-open the log
 * by path for appending, so a process that substitutes files in the directory after initialization
 * is NOT excluded. Location policy is decided earlier by `evidence-location.mjs`.
 */
export class EvidenceLog {
  /**
   * @param {{ dir?: string|null, clock: { nowIso(): string }, runId: string, level?: 'standard'|'minimal' }} opts
   */
  constructor(opts) {
    if (opts.level !== undefined && !EVIDENCE_LEVELS.includes(opts.level)) throw new Error(`unknown evidence level ${opts.level}`);
    /** 'standard' (the pre-H05 behaviour) or 'minimal' (see minimize()). */
    this.level = opts.level ?? 'standard';
    this.provisional = false;
    this.dir = opts.dir ?? null;
    this.clock = opts.clock;
    this.runId = opts.runId;
    /** @type {{ seq: number, ts: string, type: string, data: unknown, prev: string, hash: string }[]} */
    this.events = [];
    this.head = GENESIS;
    this.sealed = false;
    if (this.dir) {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const st = lstatSync(this.dir);
      if (st.isSymbolicLink()) throw new PolicyError('evidence-symlink', 'the evidence directory is a symbolic link');
      if (!st.isDirectory()) throw new PolicyError('evidence-not-directory', 'the evidence location is not a directory');
      if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new PolicyError('evidence-not-owned', 'the evidence directory is owned by another user');
      if (readdirSync(this.dir).length > 0) throw new PolicyError('evidence-not-empty', 'the evidence directory is not empty; evidence of another run is never reused or modified');
      chmodSync(this.dir, 0o700);
      this.file = path.join(this.dir, 'events.jsonl');
      // Exclusive create: if another writer won the race since the emptiness check, this fails (EEXIST).
      exclusiveWrite(this.file, '', 'evidence-not-empty', 'another writer created events.jsonl first; evidence of another run is never overwritten');
    }
  }

  /**
   * Set the level. It can only be tightened, except that a PROVISIONAL minimal level (used until
   * capability detection confirms a local provider) may be released to standard: events recorded
   * meanwhile stay minimal, which is stricter than the final level.
   * @param {'standard'|'minimal'} level @param {{ provisional?: boolean }} [opts]
   */
  setLevel(level, opts = {}) {
    if (!EVIDENCE_LEVELS.includes(level)) throw new Error(`unknown evidence level ${level}`);
    if (this.level === 'minimal' && level !== 'minimal' && !this.provisional) throw new Error('evidence level can only be tightened');
    this.level = level;
    this.provisional = level === 'minimal' && Boolean(opts.provisional);
  }

  /**
   * @param {string} type
   * @param {unknown} [data]
   */
  record(type, data = {}) {
    if (this.sealed) throw new Error('evidence log is sealed');
    const safe = redactDeep(data);
    const body = { seq: this.events.length + 1, ts: this.clock.nowIso(), type, data: this.level === 'minimal' ? minimize(safe) : safe, prev: this.head };
    const event = { ...body, hash: hashEvent(body) };
    this.events.push(event);
    this.head = event.hash;
    if (this.file) appendFileSync(this.file, `${JSON.stringify(event)}\n`);
    return event;
  }

  /**
   * Write an auxiliary artefact (e.g. a patch proposal) inside the evidence directory.
   * Content is redacted. Returns the relative artefact name and its sha256. At the 'minimal' level
   * the artefact holds workspace content, so it is NOT written (persisted: false); the content is
   * still returned to the caller, which shows it to the operator, and its sha256 is recorded.
   * @param {string} name simple relative name, e.g. proposals/0001.diff
   * @param {string} content
   */
  writeArtifact(name, content) {
    if (!/^[a-z0-9_-]+(\/[a-z0-9_.-]+)?$/i.test(name) || name.includes('..')) throw new Error(`invalid artifact name ${name}`);
    const safe = /** @type {string} */ (redactDeep(content));
    const digest = sha256(safe);
    if (this.level === 'minimal') return { name, sha256: digest, content: safe, persisted: false };
    if (this.dir) {
      const target = path.join(this.dir, name);
      mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, safe, { mode: 0o600, flag: 'wx' });
    }
    return { name, sha256: digest, content: safe, persisted: Boolean(this.dir) };
  }

  /**
   * Seal the log (Phase 1B H06, T27). The manifest body (everything except `chain_head`) is
   * finalized first and its digest, manifestDigest(), is recorded in the final `run.sealed` event.
   * The manifest then records that event's hash as `chain_head`. The chain thus commits to the
   * manifest and the manifest to the chain, without a circular dependency.
   * @param {Record<string, unknown>} manifest
   */
  seal(manifest) {
    if (this.sealed) throw new Error('evidence log is sealed');
    const eventCount = this.events.length + 1;
    const redacted = redactDeep({ ...manifest, run_id: this.runId, event_count: eventCount });
    const body = /** @type {Record<string, unknown>} */ (this.level === 'minimal' ? minimize(redacted) : redacted);
    delete body.chain_head;
    const final = this.record('run.sealed', { events: eventCount, manifest_sha256: manifestDigest(body) });
    this.sealed = true;
    const full = { ...body, chain_head: final.hash };
    if (this.dir) exclusiveWrite(path.join(this.dir, 'manifest.json'), `${JSON.stringify(full, null, 2)}\n`, 'evidence-manifest-exists', 'a manifest.json already exists; it is never overwritten');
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
 * The manifest digest (H06): hex SHA-256 of the UTF-8 canonical JSON (sorted keys, see
 * canonicalJson) of the manifest object WITHOUT its `chain_head` field.
 * @param {Record<string, unknown>} manifest
 */
export function manifestDigest(manifest) {
  const { chain_head: _ignored, ...body } = manifest;
  return sha256(canonicalJson(body));
}

export const SIGNATURE_FILE = 'signature.json';
export const SIGNATURE_SCHEMA = 'tantular-coder.evidence-signature/1';

/**
 * The exact bytes an evidence signature covers: the UTF-8 canonical JSON of
 * { algorithm, chain_head, manifest_sha256, public_key_fingerprint, run_id, schema }.
 * @param {{ run_id: string, chain_head: string, manifest_sha256: string, public_key_fingerprint: string }} b
 */
export function signaturePayload(b) {
  return canonicalJson({ schema: SIGNATURE_SCHEMA, algorithm: 'ed25519', run_id: b.run_id, chain_head: b.chain_head, manifest_sha256: b.manifest_sha256, public_key_fingerprint: b.public_key_fingerprint });
}

/**
 * Verification statuses (H06):
 * - `invalid`: the evidence is malformed, the chain is broken, the files disagree, events follow the
 *   seal, the signature does not match the evidence or the key, or a signature accompanies legacy
 *   evidence. ok: false.
 * - `incomplete`: the chain verifies but the run was not sealed (no sealed final event and no
 *   manifest), or the manifest is missing after the seal. Removal of the end of the run cannot be
 *   excluded. ok: false. A manifest without a sealed final event is `invalid` (events removed).
 * - `legacy`: sealed and consistent, but written before H06: the final event does not bind the
 *   manifest digest, so manifest fields could be edited undetected. Never signed. ok: true only
 *   when no public key and no ledger are required.
 * - `unsigned`: complete and bound, no signature. ok: true unless a public key was supplied.
 * - `signed-unverified`: complete, bound and carrying a signature record that matches the evidence,
 *   but no public key was supplied, so the signature itself was NOT checked.
 * - `signed`: complete, bound, and signed by the supplied public key.
 * @typedef {{ ok: boolean, status: 'invalid'|'incomplete'|'legacy'|'unsigned'|'signed-unverified'|'signed',
 *   complete: boolean, bound: boolean, error?: string, index?: number, head?: string, events?: number,
 *   run_id?: string, manifest_sha256?: string,
 *   signature: { present: boolean, verified: boolean, public_key_fingerprint: string|null } }} EvidenceVerification
 */

/**
 * Read and verify an evidence directory (H06, T27). A public key, when supplied, is REQUIRED to
 * have signed the evidence.
 * @param {string} dir
 * @param {{ publicKey?: { publicKey: import('node:crypto').KeyObject, fingerprint: string } }} [opts]
 * @returns {EvidenceVerification}
 */
export function verifyEvidenceDir(dir, opts = {}) {
  /** @type {EvidenceVerification['signature']} */
  const signature = { present: false, verified: false, public_key_fingerprint: null };
  /** @param {string} error @param {Record<string, unknown>} [extra] @returns {EvidenceVerification} */
  const invalid = (error, extra = {}) => ({ ok: false, status: 'invalid', complete: false, bound: false, error, signature, ...extra });
  const eventsPath = path.join(dir, 'events.jsonl');
  if (!existsSync(eventsPath)) return invalid('events.jsonl is missing');
  const raw = readFileSync(eventsPath, 'utf8');
  if (raw.length > 0 && !raw.endsWith('\n')) return invalid('events.jsonl ends with a partial line (truncated or interrupted write)');
  /** @type {any[]} */
  let events;
  try {
    events = raw.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return invalid('events.jsonl is not valid JSON lines');
  }
  const chain = verifyChain(events);
  if (!chain.ok) return invalid(/** @type {string} */ (chain.error), { index: chain.index });
  const head = /** @type {string} */ (chain.head);
  const base = { head, events: events.length };
  const sealIndex = events.findIndex((e) => e.type === 'run.sealed');
  if (sealIndex !== -1 && sealIndex !== events.length - 1) return invalid('events follow the sealed final event', base);
  const sealed = sealIndex === events.length - 1 && events.length > 0 ? events[sealIndex] : null;
  const manifestPath = path.join(dir, 'manifest.json');
  const hasManifest = existsSync(manifestPath);
  if (!sealed && hasManifest) return invalid('a manifest exists but there is no sealed final event (events were removed)', base);
  if (!sealed || !hasManifest) {
    if (existsSync(path.join(dir, SIGNATURE_FILE))) return invalid('a signature accompanies incomplete evidence', base);
    return { ok: false, status: 'incomplete', complete: false, bound: false, error: !sealed ? 'no sealed final event' : 'manifest.json is missing', signature, ...base };
  }
  /** @type {any} */
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    return invalid('manifest.json is not valid JSON', base);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return invalid('manifest.json is not an object', base);
  if (manifest.chain_head !== head) return invalid('manifest chain_head does not match events', base);
  if (manifest.event_count !== events.length) return invalid('manifest event_count does not match events', base);
  if (sealed.data?.events !== events.length) return invalid('the sealed final event does not match the event count', base);
  const runId = typeof manifest.run_id === 'string' ? manifest.run_id : undefined;
  const bound = Object.hasOwn(sealed.data ?? {}, 'manifest_sha256');
  const sigPath = path.join(dir, SIGNATURE_FILE);
  signature.present = existsSync(sigPath);
  if (!bound) {
    if (signature.present) return invalid('a signature accompanies legacy evidence (manifest not bound); it is not accepted', base);
    return { ok: !opts.publicKey, status: 'legacy', complete: true, bound: false, run_id: runId, signature, ...base, ...(opts.publicKey ? { error: 'legacy evidence is never signed' } : {}) };
  }
  const digest = manifestDigest(manifest);
  if (sealed.data.manifest_sha256 !== digest) return invalid('the manifest does not match the digest bound in the sealed final event', base);
  if (!runId) return invalid('manifest run_id is missing', base);
  const done = { complete: true, bound: true, run_id: runId, manifest_sha256: digest, signature, ...base };
  if (!signature.present) {
    return opts.publicKey ? { ok: false, status: 'unsigned', error: 'the evidence is not signed (a public key was supplied)', ...done } : { ok: true, status: 'unsigned', ...done };
  }
  /** @type {any} */
  let rec;
  try {
    rec = JSON.parse(readFileSync(sigPath, 'utf8'));
  } catch {
    return invalid('signature.json is not valid JSON', base);
  }
  if (!rec || rec.schema !== SIGNATURE_SCHEMA || rec.algorithm !== 'ed25519') return invalid('signature.json has an unknown format', base);
  signature.public_key_fingerprint = typeof rec.public_key_fingerprint === 'string' ? rec.public_key_fingerprint : null;
  if (rec.run_id !== runId || rec.chain_head !== head || rec.manifest_sha256 !== digest) return invalid('the signature record does not match the evidence', base);
  if (!opts.publicKey) return { ok: true, status: 'signed-unverified', ...done };
  if (rec.public_key_fingerprint !== opts.publicKey.fingerprint) return invalid('the evidence is signed by a different key than the one supplied', base);
  // The signed bytes are rebuilt from the VERIFIED values, never taken from the signature record.
  const payload = signaturePayload({ run_id: runId, chain_head: head, manifest_sha256: digest, public_key_fingerprint: opts.publicKey.fingerprint });
  if (!verifyText(opts.publicKey.publicKey, payload, rec.signature)) return invalid('the signature does not verify', base);
  signature.verified = true;
  return { ok: true, status: 'signed', ...done };
}

/**
 * Sign a complete, bound, unsigned evidence directory: creates signature.json exclusively (mode
 * 0600). The evidence must verify as `unsigned` first; nothing is written otherwise.
 * @param {string} dir
 * @param {{ privateKey: import('node:crypto').KeyObject, publicKey: import('node:crypto').KeyObject, fingerprint: string }} key
 */
export function signEvidenceDir(dir, key) {
  const v = verifyEvidenceDir(dir);
  if (v.status !== 'unsigned') throw new PolicyError('evidence-not-signable', `only complete, unsigned H06 evidence can be signed (status: ${v.status}${v.error ? `: ${v.error}` : ''})`);
  const fields = { run_id: /** @type {string} */ (v.run_id), chain_head: /** @type {string} */ (v.head), manifest_sha256: /** @type {string} */ (v.manifest_sha256), public_key_fingerprint: key.fingerprint };
  const record = { schema: SIGNATURE_SCHEMA, algorithm: 'ed25519', ...fields, signature: signText(key.privateKey, signaturePayload(fields)) };
  exclusiveWrite(path.join(dir, SIGNATURE_FILE), `${JSON.stringify(record, null, 2)}\n`, 'evidence-already-signed', 'a signature.json already exists; it is never overwritten');
  return fields;
}
