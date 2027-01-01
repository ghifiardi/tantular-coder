// @ts-check
/**
 * Google Vertex AI provider for Gemini Helium (`:generateContent`, non-streaming). OPTIONAL and
 * explicit opt-in: it is constructed only for `--provider vertex-ai` with a vertex-ai profile, and
 * nothing falls back to it.
 *
 * Boundaries kept by this module:
 *  - Destination: the endpoint is DERIVED from an allowlisted location (global, us) and a validated
 *    project ID. No caller-supplied URL is accepted (the one exception is a loopback-only test
 *    endpoint that the registry and the CLI never set).
 *  - Locality: always remote, whatever the endpoint. Remote-inference consent is always required.
 *  - Credential: a short-lived OAuth access token read from a named environment variable at each
 *    request. It is never stored on the instance, logged, or put into an error. Refreshing it is the
 *    operator's job, outside this process; a rejected token ends the run (no retry, no refresh).
 *  - Errors: HTTP error bodies are dropped. Messages are built from the status code only.
 *  - Thought signatures: opaque `thoughtSignature` values are kept in private fields of this instance
 *    (one instance per run), replayed unchanged in their original parts, and never returned to the
 *    engine, so they cannot reach evidence. Thought text is never requested and is discarded if sent;
 *    a signature on a thought part is kept and replayed in a thought part with empty text.
 *  - Evidence: appliedSettings() reports the thinking level and output budget actually sent, and that
 *    sampling was not applied, so evidence does not imply settings this model never received.
 *  - Unsupported flows fail closed with a PROTOCOL error (see `unsupported()` call sites).
 */
import { requestJson } from './http.mjs';
import { makeResponse } from './provider.mjs';
import { mergeCapabilities } from './capabilities.mjs';
import { classifyEndpoint, EgressGuard } from '../security/egress.mjs';
import { normalizeContent } from '../validation/output-normalizer.mjs';
import { ProviderError, TantularError } from '../core/errors.mjs';

/** Supported locations and their API origins. Anything else is refused. */
export const VERTEX_LOCATIONS = Object.freeze({
  global: 'https://aiplatform.googleapis.com',
  us: 'https://aiplatform.us.rep.googleapis.com',
});
export const VERTEX_DEFAULT_LOCATION = 'global';
/** Models this provider will address. A profile for any other model is refused. */
export const VERTEX_MODELS = Object.freeze(['gemini-helium', 'gemini-4-carbon']);
export const THINKING_LEVELS = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh']);

/** Hard ceiling on the output budget sent in one request (thinking tokens count toward it). */
export const VERTEX_MAX_OUTPUT_TOKENS = 8192;
/** Model turns remembered for signature replay in one run (the engine caps a run at 10 steps x 3 attempts). */
const MAX_REMEMBERED_TURNS = 64;
const MAX_SIGNATURE_CHARS = 1024 * 1024;

const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const TOKEN_RE = /^[\x21-\x7e]{16,4096}$/;
const WIRE_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const ENUM_TOKEN_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const MODEL_VERSION_RE = /^[A-Za-z0-9._:/-]{1,128}$/;
/** Environment variables that hold long-lived credentials or credential file paths, never a short-lived token. */
const REFUSED_TOKEN_ENV_NAMES = new Set(['GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_API_KEY', 'GEMINI_API_KEY']);
/** Part kinds this client does not implement. A response that carries one is refused. */
const UNSUPPORTED_PART_KINDS = ['inlineData', 'fileData', 'executableCode', 'codeExecutionResult', 'functionResponse', 'videoMetadata'];
const SCHEMA_TYPES = /** @type {Record<string, string>} */ ({ object: 'OBJECT', string: 'STRING', integer: 'INTEGER', number: 'NUMBER', boolean: 'BOOLEAN', array: 'ARRAY' });
const SCHEMA_SCALARS = ['description', 'enum', 'minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems'];

/** @param {string} what */
const unsupported = (what) => new ProviderError('PROTOCOL', `unsupported Vertex AI flow: ${what}`);
/** @param {unknown} v */
const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
/** @param {unknown} n */
const num = (n) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null);
/** @param {unknown} v */
const enumToken = (v) => (typeof v === 'string' && ENUM_TOKEN_RE.test(v) ? v : null);

/**
 * Validate a Google Cloud project ID (6-30 characters: lowercase letters, digits and hyphens,
 * starting with a letter, not ending with a hyphen). Project numbers and legacy domain-scoped IDs
 * are refused. The value is not echoed.
 * @param {unknown} project
 * @returns {string}
 */
export function validateVertexProject(project) {
  if (typeof project !== 'string' || !PROJECT_ID_RE.test(project)) {
    throw new TantularError('VERTEX_PROJECT_INVALID', 'the Vertex AI project must be a Google Cloud project ID: 6-30 characters, lowercase letters, digits and hyphens, starting with a letter and not ending with a hyphen');
  }
  return project;
}

/**
 * @param {unknown} location
 * @returns {keyof typeof VERTEX_LOCATIONS}
 */
export function validateVertexLocation(location) {
  if (typeof location !== 'string' || !Object.hasOwn(VERTEX_LOCATIONS, location)) {
    throw new TantularError('VERTEX_LOCATION_UNSUPPORTED', `the Vertex AI location must be one of: ${Object.keys(VERTEX_LOCATIONS).join(', ')}`);
  }
  return /** @type {keyof typeof VERTEX_LOCATIONS} */ (location);
}

/**
 * @param {unknown} name
 * @returns {string}
 */
export function validateTokenEnvName(name) {
  if (typeof name !== 'string' || !ENV_NAME_RE.test(name)) throw new TantularError('CREDENTIALS_ENV_INVALID', 'the access-token environment variable name must be letters, digits and underscores, not starting with a digit');
  if (REFUSED_TOKEN_ENV_NAMES.has(name.toUpperCase())) throw new TantularError('CREDENTIALS_ENV_INVALID', `${name} holds a long-lived credential or a credential file path; name a variable that holds a short-lived OAuth access token`);
  return name;
}

/**
 * The only endpoint this provider addresses, derived from validated inputs.
 * @param {{ project: string, location: string, model: string }} p
 */
export function vertexEndpoint(p) {
  const project = validateVertexProject(p.project);
  const location = validateVertexLocation(p.location);
  if (!VERTEX_MODELS.includes(p.model)) throw new TantularError('VERTEX_MODEL_UNSUPPORTED', `the vertex-ai provider supports only: ${VERTEX_MODELS.join(', ')}`);
  const origin = VERTEX_LOCATIONS[location];
  return { origin, host: new URL(origin).host, path: `/v1/projects/${project}/locations/${location}/publishers/google/models/${p.model}:generateContent` };
}

/**
 * Read the short-lived access token from the named environment variable. The value is validated for
 * shape only and is never included in an error.
 * @param {string} envName
 * @param {Record<string, string|undefined>} [env]
 * @returns {string}
 */
export function readAccessToken(envName, env = process.env) {
  const raw = env[envName];
  const refresh = 'obtain a short-lived OAuth access token outside Tantular Coder, export it in that variable and re-run';
  if (typeof raw !== 'string' || raw.trim() === '') throw new ProviderError('CREDENTIALS_MISSING', `environment variable ${envName} is not set or is empty: ${refresh}`);
  const token = raw.trim();
  if (token.startsWith('{') || token.startsWith('-----BEGIN') || /^AIza/.test(token)) {
    throw new ProviderError('CREDENTIALS_INVALID', `environment variable ${envName} does not hold an OAuth access token (it looks like a key file, a private key or an API key, which are not accepted): ${refresh}`);
  }
  if (!TOKEN_RE.test(token)) throw new ProviderError('CREDENTIALS_INVALID', `environment variable ${envName} does not hold a well-formed OAuth access token (16-4096 printable characters without spaces, and no "Bearer " prefix): ${refresh}`);
  return token;
}

/**
 * Tool parameter schema for a function declaration: an allowlisted subset of the tool's schema.
 * Keywords outside the subset are not sent. This only shapes what the model is told; every call is
 * still validated locally against the full schema before anything runs.
 * @param {any} schema
 * @returns {Record<string, unknown>}
 */
export function toVertexSchema(schema) {
  /** @type {Record<string, unknown>} */
  const out = {};
  if (!isPlainObject(schema)) return out;
  if (typeof schema.type === 'string' && SCHEMA_TYPES[schema.type]) out.type = SCHEMA_TYPES[schema.type];
  for (const k of SCHEMA_SCALARS) if (schema[k] !== undefined) out[k] = schema[k];
  if (Array.isArray(schema.required) && schema.required.length) out.required = schema.required.map(String);
  if (isPlainObject(schema.properties)) out.properties = Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, toVertexSchema(v)]));
  if (isPlainObject(schema.items)) out.items = toVertexSchema(schema.items);
  return out;
}

/**
 * Replace a transport error with one that carries no remote text: the status code decides the
 * message. Error bodies can echo request content or identifiers, so they are dropped.
 * @param {unknown} e
 * @returns {ProviderError}
 */
export function sanitizeVertexError(e) {
  if (!(e instanceof ProviderError)) return new ProviderError('PROTOCOL', 'provider failure');
  if (e.code === 'NETWORK') return new ProviderError('NETWORK', 'network error reaching the Vertex AI endpoint');
  if (e.code !== 'HTTP_ERROR') return e;
  const status = Number(e.details.status);
  if (status === 401) return new ProviderError('AUTH_REJECTED', 'HTTP 401 (UNAUTHENTICATED): the access token was rejected or has expired. Refresh it outside Tantular Coder and re-run; the request is not retried', { status });
  /** @type {Record<number, string>} */
  const known = {
    400: 'HTTP 400 (INVALID_ARGUMENT): the request was refused; the response body is not recorded',
    403: 'HTTP 403 (PERMISSION_DENIED): the caller may not use this model in this project and location (check the project ID, that the Vertex AI API is enabled, and the IAM role of the token\'s identity)',
    404: 'HTTP 404 (NOT_FOUND): the model is not available for this project and location',
    429: 'HTTP 429 (RESOURCE_EXHAUSTED): quota or rate limit reached',
  };
  return new ProviderError('HTTP_ERROR', known[status] ?? `HTTP ${status}: the response body is not recorded`, { status });
}

export class VertexAIProvider {
  /** Tool-call turns by the engine-facing call IDs. @type {Map<string, { parts: any[], calls: { id: string, name: string, wireId: string|undefined }[] }>} */
  #toolTurns = new Map();
  /** Text-only turns, newest last. @type {{ raw: string, parts: any[] }[]} */
  #textTurns = [];
  /** Engine-facing call IDs already issued in this run. @type {Set<string>} */
  #usedIds = new Set();
  #turnSeq = 0;

  /**
   * @param {{ project: string, location?: string, model: string, profile: any, accessTokenEnv: string, maxResponseBytes: number,
   *           loopbackEndpointForTests?: string }} opts
   *   `loopbackEndpointForTests` exists for offline tests only: it must be a loopback origin, and the
   *   registry and the CLI never set it. It does not change the remote classification.
   */
  constructor(opts) {
    if (opts.profile?.provider !== 'vertex-ai') throw new TantularError('PROFILE_MISMATCH', 'the vertex-ai provider requires a vertex-ai profile');
    this.model = opts.model;
    this.profile = opts.profile;
    this.location = validateVertexLocation(opts.location ?? VERTEX_DEFAULT_LOCATION);
    const ep = vertexEndpoint({ project: opts.project, location: this.location, model: opts.model });
    let origin = ep.origin;
    if (opts.loopbackEndpointForTests !== undefined) {
      const test = classifyEndpoint(opts.loopbackEndpointForTests);
      if (test.scope !== 'loopback') throw new TantularError('VERTEX_ENDPOINT_REFUSED', 'the test endpoint must be a loopback address');
      origin = test.origin;
    }
    /** Single-origin egress guard: the derived origin and nothing else. */
    this.egress = new EgressGuard([origin]);
    this.endpointHost = new URL(origin).host;
    // Non-enumerable: the URL contains the project ID, which stays out of serialised output.
    Object.defineProperty(this, 'url', { value: `${origin}${ep.path}`, enumerable: false });
    this.accessTokenEnv = validateTokenEnvName(opts.accessTokenEnv);
    this.maxResponseBytes = opts.maxResponseBytes;
    this.capabilities = mergeCapabilities({ ...(opts.profile.capabilities ?? {}), cloudBacked: true, streaming: false, seed: false });
    const t = opts.profile.thinking ?? {};
    this.thinking = { off: t.off ?? 'minimal', on: t.on ?? 'medium' };
    for (const level of Object.values(this.thinking)) if (!THINKING_LEVELS.includes(level)) throw new TantularError('PROFILE_INVALID', `unsupported thinking level in profile ${opts.profile.id}`);
  }

  /** @returns {import('./provider.mjs').ProviderDescriptor} */
  describe() {
    return { kind: 'vertex-ai', model: this.model, endpointHost: this.endpointHost, locality: 'remote', localityReason: 'Google Cloud Vertex AI: inference always leaves this machine', profileId: this.profile.id };
  }

  /** Serialises as the public descriptor only (no URL, no remembered turns). */
  toJSON() {
    return this.describe();
  }

  /** Fails, without any request, when the access token is absent or malformed. */
  assertCredentials() {
    readAccessToken(this.accessTokenEnv);
  }

  /** No network detection: capabilities come from the profile. Credentials are checked before the first request. */
  async detectCapabilities() {
    this.assertCredentials();
    return this.capabilities;
  }

  /**
   * History as `contents`. Model turns are the ORIGINAL parts this instance received (text and
   * functionCall parts with their thoughtSignature, call order and IDs). A model turn this instance
   * did not produce, or tool results that do not match the preceding calls one-to-one and in order,
   * are refused.
   * @param {import('./provider.mjs').Message[]} messages
   */
  #contents(messages) {
    /** @type {{ role: 'user'|'model', parts: any[] }[]} */
    const out = [];
    /** @type {{ calls: { id: string, name: string, wireId: string|undefined }[], parts: any[] } | null} */
    let pending = null;
    const closePending = () => {
      if (!pending) return;
      if (pending.parts.length !== pending.calls.length) throw unsupported('a tool-call turn without a result for every call');
      out.push({ role: 'user', parts: pending.parts });
      pending = null;
    };
    for (const m of messages) {
      if (m.role === 'tool') {
        const expected = pending?.calls[pending.parts.length];
        if (!pending || !expected) throw unsupported('a tool result without a matching tool call');
        if (m.toolCallId !== expected.id || (m.toolName !== undefined && m.toolName !== expected.name)) throw unsupported('tool results out of call order');
        pending.parts.push({ functionResponse: { ...(expected.wireId !== undefined ? { id: expected.wireId } : {}), name: expected.name, response: { output: m.content } } });
        continue;
      }
      closePending();
      if (m.role === 'user') {
        out.push({ role: 'user', parts: [{ text: m.content }] });
      } else if (m.role === 'assistant' && m.toolCalls?.length) {
        const turn = this.#toolTurns.get(m.toolCalls.map((c) => c.id).join('\n'));
        if (!turn || turn.calls.some((c, i) => c.name !== m.toolCalls?.[i]?.name)) throw unsupported('a tool-call turn that this provider did not return in this run');
        out.push({ role: 'model', parts: structuredClone(turn.parts) });
        pending = { calls: turn.calls, parts: [] };
      } else if (m.role === 'assistant') {
        const turn = this.#textTurns.findLast((t) => m.content === normalizeContent(t.raw).text || m.content === normalizeContent(t.raw, { stripFences: true }).text);
        if (!turn) throw unsupported('a model turn that this provider did not return in this run');
        out.push({ role: 'model', parts: structuredClone(turn.parts) });
      } else {
        throw unsupported(`a ${String(m.role)} message in the conversation`);
      }
    }
    closePending();
    return out;
  }

  /** @param {import('./provider.mjs').ChatRequest} req */
  #generation(req) {
    const level = req.reasoning.mode === 'off' ? this.thinking.off : this.thinking.on;
    return {
      thinkingLevel: level.toUpperCase(),
      maxOutputTokens: Math.max(1, Math.min(Math.floor(Number(req.limits.maxOutputTokens) || 1), VERTEX_MAX_OUTPUT_TOKENS)),
    };
  }

  /**
   * What this provider actually sends for a request, for evidence: the engine's `sampling` record is
   * what the engine asked for, and this says it was not applied. Pure, like buildBody.
   * @param {import('./provider.mjs').ChatRequest} req
   * @returns {import('./provider.mjs').AppliedSettings}
   */
  appliedSettings(req) {
    const g = this.#generation(req);
    return { sampling_applied: false, thinkingLevel: g.thinkingLevel, maxOutputTokens: g.maxOutputTokens };
  }

  /**
   * The JSON request body. Pure: it reads remembered turns and changes nothing, so the engine can
   * measure it for the provider byte budget before the request is sent.
   * @param {import('./provider.mjs').ChatRequest} req
   * @returns {Record<string, unknown>}
   */
  buildBody(req) {
    const g = this.#generation(req);
    /** @type {Record<string, unknown>} */
    const body = {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: this.#contents(req.messages),
      // Sampling parameters and seed are not sent: this model ignores or refuses them.
      generationConfig: {
        maxOutputTokens: g.maxOutputTokens,
        thinkingConfig: { thinkingLevel: g.thinkingLevel },
      },
    };
    if (req.tools?.length) {
      body.tools = [{
        functionDeclarations: req.tools.map((t) => {
          const parameters = toVertexSchema(t.parameters);
          const hasProperties = isPlainObject(parameters.properties) && Object.keys(/** @type {object} */ (parameters.properties)).length > 0;
          return { name: t.name, description: t.description, ...(hasProperties ? { parameters } : {}) };
        }),
      }];
      body.toolConfig = { functionCallingConfig: { mode: 'AUTO' } };
    }
    return body;
  }

  /**
   * Normalise one generateContent response and remember its model turn for replay.
   * @param {any} json
   * @param {{ httpStatus: number|null, wallMs: number|null }} meta
   */
  #normalize(json, meta) {
    if (!isPlainObject(json)) throw unsupported('a response that is not a JSON object');
    const usageMeta = isPlainObject(json.usageMetadata) ? json.usageMetadata : {};
    const base = {
      usage: { promptTokens: num(usageMeta.promptTokenCount), completionTokens: num(usageMeta.candidatesTokenCount), reasoningTokens: num(usageMeta.thoughtsTokenCount) },
      timings: { totalMs: meta.wallMs, loadMs: null, promptEvalMs: null, evalMs: null },
      model: { id: typeof json.modelVersion === 'string' && MODEL_VERSION_RE.test(json.modelVersion) ? json.modelVersion : this.model, endpointHost: this.endpointHost },
      transport: { httpStatus: meta.httpStatus },
      done: null,
    };
    if (json.candidates !== undefined && !Array.isArray(json.candidates)) throw unsupported('a response whose candidates field is not a list');
    const candidates = json.candidates ?? [];
    if (candidates.length === 0) {
      const block = enumToken(json.promptFeedback?.blockReason);
      if (!isPlainObject(json.promptFeedback) || json.promptFeedback.blockReason === undefined) throw unsupported('a response without candidates');
      return makeResponse({ ...base, content: '', toolCalls: [], finishReason: 'content_filter', rawFinishReason: `PROMPT_BLOCKED_${block ?? 'UNRECOGNIZED'}`.slice(0, 64) });
    }
    if (candidates.length > 1) throw unsupported('a response with more than one candidate');
    const cand = candidates[0];
    if (!isPlainObject(cand)) throw unsupported('a malformed candidate');
    const rawParts = cand.content === undefined ? [] : cand.content?.parts ?? [];
    if (!Array.isArray(rawParts) || (cand.content !== undefined && !isPlainObject(cand.content))) throw unsupported('a candidate whose content is malformed');
    if (cand.content?.role !== undefined && cand.content.role !== 'model') throw unsupported('a candidate that is not a model turn');

    const turn = (this.#turnSeq += 1);
    /** @type {any[]} */
    const parts = [];
    /** @type {{ id: string, name: string, wireId: string|undefined }[]} */
    const calls = [];
    /** @type {{ id: string, name: string, argumentsRaw: string }[]} */
    const toolCalls = [];
    let content = '';
    const issued = new Set();
    for (const p of rawParts) {
      if (!isPlainObject(p)) throw unsupported('a malformed response part');
      const kind = UNSUPPORTED_PART_KINDS.find((k) => p[k] !== undefined);
      if (kind) throw unsupported(`a response part of kind ${kind}`);
      // The REST API spells it thoughtSignature; thought_signature (the proto field name) is accepted on
      // input too, and the value is always replayed as thoughtSignature. Both at once is ambiguous.
      if (p.thoughtSignature !== undefined && p.thought_signature !== undefined) throw unsupported('a part with two thought signatures');
      const rawSignature = p.thoughtSignature !== undefined ? p.thoughtSignature : p.thought_signature;
      if (rawSignature !== undefined && (typeof rawSignature !== 'string' || rawSignature.length > MAX_SIGNATURE_CHARS)) throw unsupported('a malformed thought signature');
      const signature = rawSignature !== undefined ? { thoughtSignature: rawSignature } : {};
      if (p.thought === true) {
        // Thought text is never requested and, if sent, is discarded. A signature it carries is still
        // required on the next turn, so it is kept and replayed in a thought part with no text.
        if (rawSignature !== undefined) parts.push({ thought: true, text: '', ...signature });
        continue;
      }
      if (p.functionCall !== undefined) {
        const fc = p.functionCall;
        if (!isPlainObject(fc) || p.text !== undefined) throw unsupported('a malformed function call part');
        if (fc.id !== undefined && typeof fc.id !== 'string') throw unsupported('a function call with a malformed id');
        const name = typeof fc.name === 'string' ? fc.name : '';
        const index = toolCalls.length;
        let id = typeof fc.id === 'string' && WIRE_ID_RE.test(fc.id) ? fc.id : `call_${turn}_${index}`;
        if (this.#usedIds.has(id) || issued.has(id)) id = `call_${turn}_${index}`;
        if (this.#usedIds.has(id) || issued.has(id)) throw unsupported('function call ids that cannot be made unique');
        issued.add(id);
        let argumentsRaw = '';
        try {
          argumentsRaw = JSON.stringify(fc.args === undefined ? {} : fc.args) ?? '';
        } catch {
          argumentsRaw = '';
        }
        toolCalls.push({ id, name, argumentsRaw });
        calls.push({ id, name, wireId: fc.id });
        parts.push({ functionCall: { ...(fc.id !== undefined ? { id: fc.id } : {}), name: fc.name, args: fc.args === undefined ? {} : fc.args }, ...signature });
      } else if (p.text !== undefined) {
        if (typeof p.text !== 'string') throw unsupported('a text part that is not a string');
        content += p.text;
        parts.push({ text: p.text, ...signature });
      } else if (rawSignature !== undefined) {
        parts.push({ text: '', ...signature });
      } else {
        throw unsupported('a response part with no supported content');
      }
    }

    const raw = cand.finishReason === undefined ? null : enumToken(cand.finishReason) ?? 'UNRECOGNIZED';
    /** @type {import('./provider.mjs').NormalizedResponse['finishReason']} */
    let finish = 'unknown';
    if (raw === 'STOP') finish = toolCalls.length ? 'tool_calls' : 'stop';
    else if (raw === 'MAX_TOKENS') finish = 'length';
    else if (raw && ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY', 'MODEL_ARMOR', 'LANGUAGE'].includes(raw)) finish = 'content_filter';
    else if (raw && ['MALFORMED_FUNCTION_CALL', 'UNEXPECTED_TOOL_CALL'].includes(raw)) finish = 'error';
    // A turn that did not finish normally is not acted on: its calls are dropped, so nothing executes.
    const acted = finish === 'tool_calls' ? toolCalls : [];

    if (acted.length || (finish === 'stop' && content)) {
      if (this.#toolTurns.size + this.#textTurns.length >= MAX_REMEMBERED_TURNS) throw unsupported('more model turns in one run than this provider remembers');
      for (const id of issued) this.#usedIds.add(id);
      if (acted.length) this.#toolTurns.set(calls.map((c) => c.id).join('\n'), { parts, calls });
      else this.#textTurns.push({ raw: content, parts });
    }
    return makeResponse({ ...base, content, toolCalls: acted, finishReason: finish, rawFinishReason: raw });
  }

  /**
   * @param {import('./provider.mjs').ChatRequest} req
   * @param {{ signal: AbortSignal }} opts
   */
  async chat(req, opts) {
    const body = this.buildBody(req);
    const token = readAccessToken(this.accessTokenEnv);
    let res;
    try {
      res = await requestJson(/** @type {any} */ (this).url, {
        body,
        headers: { authorization: `Bearer ${token}` },
        signal: opts.signal,
        timeoutMs: req.limits.timeoutMs,
        maxResponseBytes: this.maxResponseBytes,
        egress: this.egress,
      });
    } catch (e) {
      throw sanitizeVertexError(e);
    }
    return this.#normalize(res.json, { httpStatus: res.status, wallMs: res.wallMs });
  }
}
