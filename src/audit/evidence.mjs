// @ts-check
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync, chmodSync, lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { redactDeep } from '../security/redaction/redact.mjs';
import { PolicyError } from '../core/errors.mjs';
import { createToolRegistry } from '../tools/registry.mjs';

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
  mode: oneOf(['analyze', 'plan', 'propose', 'search', 'auto', 'on', 'off', 'permission-model', 'unconfined-exception', 'not-asserted']),
  kind: oneOf(['mock', 'ollama', 'openai-compatible', 'remote-inference', 'retain-reasoning']),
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
  control: oneOf(['ollama-think', 'openai-reasoning-effort', 'chat-template-kwargs', 'none']),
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
  'grantedAt', 'rationale',
  // manifest
  'schema', 'tantular_coder_version', 'run_id', 'runtime', 'node', 'platform', 'arch', 'os_release', 'permission_model_active',
  'security_exception', 'declared_by', 'verified_by_engine', 'evidence_location', 'workspace_name', 'outcome', 'telemetry',
  'model_calls', 'calls', 'prompt_tokens', 'completion_tokens', 'wall_ms', 'load_ms', 'eval_ms', 'data_minimization', 'evidence_level',
  'context_max_named_entries', 'chain_head', 'event_count',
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
const KNOWN_TOOLS = new Set(createToolRegistry().keys());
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
   * Seal the log: records a final event and writes manifest.json with the chain head.
   * @param {Record<string, unknown>} manifest
   */
  seal(manifest) {
    const final = this.record('run.sealed', { events: this.events.length + 1 });
    this.sealed = true;
    const redacted = redactDeep({ ...manifest, run_id: this.runId, chain_head: final.hash, event_count: this.events.length });
    const full = this.level === 'minimal' ? /** @type {Record<string, unknown>} */ (minimize(redacted)) : redacted;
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
