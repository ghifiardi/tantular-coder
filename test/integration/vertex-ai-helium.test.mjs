// Optional Google Gemini Helium provider (--provider vertex-ai --profile gemini-helium). OFFLINE: a
// loopback generateContent fixture, a synthetic project ID, a synthetic token and synthetic
// signatures only. No Google endpoint is contacted, and no CLI test here passes
// --allow-remote-inference, so the CLI cannot send a request. The CLI tests spawn the project's OWN
// trusted CLI (never model-generated code) under the Node permission model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorkspace, tempDir, hashTree } from '../helpers/fs.mjs';
import { startServer, sendJson } from '../helpers/server.mjs';
import { createProvider, loadProfiles, DEFAULT_OLLAMA_URL } from '../../src/providers/registry.mjs';
import {
  VertexAIProvider, vertexEndpoint, readAccessToken, toVertexSchema, sanitizeVertexError, validateTokenEnvName,
  VERTEX_LOCATIONS, VERTEX_MAX_OUTPUT_TOKENS,
} from '../../src/providers/vertex-ai.mjs';
import { runTask } from '../../src/core/engine.mjs';
import { Workspace } from '../../src/workspace/containment.mjs';
import { loadPolicy } from '../../src/security/policy/policy-engine.mjs';
import { resolveBudgets } from '../../src/core/budgets.mjs';
import { EvidenceLog, verifyEvidenceDir } from '../../src/audit/evidence.mjs';
import { ConsentLedger } from '../../src/security/consent.mjs';
import { createClock } from '../../src/core/clock.mjs';
import { createToolRegistry, toolSpecs } from '../../src/tools/registry.mjs';
import { ProviderError } from '../../src/core/errors.mjs';
import { parseCli, UsageError } from '../../src/cli/args.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(ROOT, 'bin', 'tantular-coder.mjs');
const PROFILE_ID = 'gemini-helium';
const MODEL = 'gemini-helium';
const PROJECT = 'tc-synthetic-project'; // synthetic: not a real Google Cloud project
const TOKEN_ENV = 'TC_HELIUM_TEST_ACCESS_TOKEN';
// Synthetic values assembled at runtime (no credential-shaped literal in the repository). NOT real.
const TOKEN = ['tc', 'helium', 'synthetic', 'token', '4c1e9a07d2b853f6'].join('.');
const TOKEN_2 = ['tc', 'helium', 'synthetic', 'token', 'refreshed', '90ab37cd'].join('.');
const sig = (label) => Buffer.from(`synthetic-opaque-signature-${label}`).toString('base64');
const BODY_CANARY = 'CANARY-ERROR-BODY-7f3a';
const MAX = 8 * 1024 * 1024;
const PATH_GLOBAL = `/v1/projects/${PROJECT}/locations/global/publishers/google/models/${MODEL}:generateContent`;

const FILES = {
  'README.md': '# fixture\n\nclamp(value, min, max): a value below min is raised to min.\n',
  'src/clamp.js': 'export function clamp(value, min, max) {\n  if (value < min) return max;\n  if (value > max) return max;\n  return value;\n}\n',
};
const PATCH_ARGS = { path: 'src/clamp.js', rationale: 'a value below min must be raised to min', edits: [{ find: '  if (value < min) return max;', replace: '  if (value < min) return min;' }] };

const profile = () => loadProfiles().get(PROFILE_ID);
const response = (parts, extra = {}) => ({
  candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', ...extra }],
  usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30, thoughtsTokenCount: 17, totalTokenCount: 167 },
  modelVersion: MODEL,
});
const text = (t, label) => ({ text: t, ...(label ? { thoughtSignature: sig(label) } : {}) });
const call = (name, args, o = {}) => ({ functionCall: { ...(o.id ? { id: o.id } : {}), name, args }, ...(o.sig ? { thoughtSignature: sig(o.sig) } : {}) });

/** A provider bound to a loopback fixture (the registry and the CLI can never build one like this). */
const fixtureProvider = (url, o = {}) => new VertexAIProvider({ project: PROJECT, model: MODEL, profile: profile(), accessTokenEnv: TOKEN_ENV, maxResponseBytes: MAX, loopbackEndpointForTests: url, ...o });
const scripted = (script) => {
  let n = 0;
  return startServer((req, res) => {
    const next = script[n++] ?? response([text('unexpected extra request')]);
    if (typeof next === 'function') return next(req, res);
    return sendJson(res, next);
  });
};
const chatRequest = (messages, o = {}) => ({
  system: 'system text', messages, tools: o.tools, reasoning: { mode: o.reasoning ?? 'off' }, sampling: { temperature: 0, topP: 0.5, seed: 42 },
  limits: { maxOutputTokens: o.maxOutputTokens ?? 512, contextTokens: 8192, timeoutMs: o.timeoutMs ?? 5000 }, residency: { keepAlive: null },
});
const withToken = async (fn, value = TOKEN) => {
  const before = process.env[TOKEN_ENV];
  if (value === null) delete process.env[TOKEN_ENV]; // null: the variable is unset
  else process.env[TOKEN_ENV] = value;
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env[TOKEN_ENV];
    else process.env[TOKEN_ENV] = before;
  }
};

/** Every regular file below dir, as { rel, text }. */
function readTree(dir, rel = '') {
  const out = [];
  for (const name of readdirSync(path.join(dir, rel)).sort()) {
    const r = rel ? `${rel}/${name}` : name;
    if (statSync(path.join(dir, r)).isDirectory()) out.push(...readTree(dir, r));
    else out.push({ rel: r, text: readFileSync(path.join(dir, r), 'utf8') });
  }
  return out;
}

/** Run the engine against a provider, with persisted evidence. */
async function run(provider, o = {}) {
  const w = makeWorkspace(FILES);
  try {
    const before = hashTree(w.root);
    const clock = createClock({ fixedIso: '2026-01-01T00:00:00.000Z' });
    const evidenceDir = path.join(tempDir('tc-helium-ev-'), 'run');
    const evidence = new EvidenceLog({ dir: evidenceDir, clock, runId: 'run-helium' });
    const consent = new ConsentLedger(clock);
    const d = provider.describe();
    if (o.consent !== false) consent.grant('remote-inference', { endpointHost: d.endpointHost, model: d.model }, 'test:grant');
    const { policy, hash } = loadPolicy();
    const result = await runTask({
      mode: o.mode ?? 'propose', goal: o.goal ?? 'Fix the documented lower bound in src/clamp.js.', workspace: Workspace.open(w.root), provider,
      profile: profile(), policy, policyHash: hash, budgets: resolveBudgets(o.budgets ?? {}), evidence, consent, deterministic: true,
      reasoning: o.reasoning, requestTimeoutMs: o.requestTimeoutMs, minimization: { evidenceLevel: o.evidenceLevel, maxProviderBytes: o.maxProviderBytes },
    });
    const files = readTree(evidenceDir);
    const events = readFileSync(path.join(evidenceDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    return { result, events, files, evidenceDir, workspaceUnchanged: hashTree(w.root) === before };
  } finally {
    w.cleanup();
  }
}
const assertAbsent = (r, needles) => {
  for (const needle of needles) {
    for (const f of r.files) assert.ok(!f.text.includes(needle), `${needle.slice(0, 24)}… must not be in evidence file ${f.rel}`);
    assert.ok(!JSON.stringify(r.result).includes(needle), `${needle.slice(0, 24)}… must not be in the run result`);
  }
};

// ---------------------------------------------------------------------------------------------------

test('profile and selection: explicit opt-in, pinned model, always remote; the profile holds no endpoint, project or credential', () => {
  const p = profile();
  assert.ok(p, 'profile is discovered by the existing loader');
  assert.deepEqual({ provider: p.provider, model: p.model, explicit: p.explicitSelectionOnly, pin: p.pinModel, remote: p.requireRemoteLocality, declared: p.declaredLocality },
    { provider: 'vertex-ai', model: MODEL, explicit: true, pin: true, remote: true, declared: 'remote' });
  assert.equal(p.capabilities.nativeToolCalls, true);
  assert.equal(p.capabilities.seed, false);
  const raw = JSON.stringify(p);
  assert.ok(!raw.includes('http') && !raw.includes('googleapis'), 'no endpoint in the profile');

  const make = (o = {}) => createProvider({ kind: 'vertex-ai', profileId: PROFILE_ID, vertexProject: PROJECT, accessTokenEnv: TOKEN_ENV, maxResponseBytes: MAX, ...o });
  const ok = make();
  assert.deepEqual(ok.provider.describe(), { kind: 'vertex-ai', model: MODEL, endpointHost: 'aiplatform.googleapis.com', locality: 'remote', localityReason: 'Google Cloud Vertex AI: inference always leaves this machine', profileId: PROFILE_ID });
  assert.equal(make({ model: MODEL }).provider.model, MODEL);
  assert.equal(make({ vertexLocation: 'us' }).provider.describe().endpointHost, 'aiplatform.us.rep.googleapis.com');
  assert.equal(make({ declaredLocality: 'remote' }).provider.describe().locality, 'remote');

  // a profile is mandatory, must be a vertex-ai profile, and pins the model
  assert.throws(() => make({ profileId: undefined }), { code: 'PROFILE_REQUIRED' });
  assert.throws(() => make({ profileId: undefined, model: MODEL }), { code: 'PROFILE_REQUIRED' });
  assert.throws(() => make({ profileId: 'nope' }), { code: 'PROFILE_UNKNOWN' });
  assert.throws(() => make({ profileId: 'qwen3-coder-30b-bifrost' }), { code: 'PROFILE_MISMATCH' });
  for (const model of ['gemini-helium-latest', 'GEMINI-HELIUM', 'gemini-4-neon', '']) assert.throws(() => make({ model }), { code: 'PROFILE_MODEL_PINNED' }, model);

  // no endpoint, API key, local declaration or mock script
  assert.throws(() => make({ baseUrl: 'https://aiplatform.googleapis.com' }), { code: 'VERTEX_OPTION_UNSUPPORTED' });
  assert.throws(() => make({ baseUrl: 'http://127.0.0.1:9' }), { code: 'VERTEX_OPTION_UNSUPPORTED' });
  assert.throws(() => make({ apiKeyEnv: 'SOME_KEY' }), { code: 'VERTEX_OPTION_UNSUPPORTED' });
  assert.throws(() => make({ declaredLocality: 'local' }), { code: 'VERTEX_OPTION_UNSUPPORTED' });
  assert.throws(() => make({ mockScript: [] }), { code: 'VERTEX_OPTION_UNSUPPORTED' });

  // operator inputs are required and validated
  assert.throws(() => make({ vertexProject: undefined }), { code: 'VERTEX_PROJECT_REQUIRED' });
  assert.throws(() => make({ accessTokenEnv: undefined }), { code: 'CREDENTIALS_ENV_REQUIRED' });
  for (const bad of ['', 'ab', 'Abcdef', '1abcdef', 'abcdef-', 'abc_def', 'a'.repeat(31), 'example.com:project', '123456789012', 'proj/../x', 'proj?x=1', 'proj#frag', 'proj x', '../../etc', 'proj%2f', 'projé1']) {
    assert.throws(() => make({ vertexProject: bad }), (e) => e.code === 'VERTEX_PROJECT_INVALID' && (bad.length < 3 || !e.message.includes(bad)), JSON.stringify(bad));
  }
  for (const bad of ['eu', 'europe-west4', 'us-central1', 'GLOBAL', 'global/', '', 'us.evil.example', '__proto__', 'constructor']) assert.throws(() => make({ vertexLocation: bad }), { code: 'VERTEX_LOCATION_UNSUPPORTED' }, bad);
  for (const bad of ['', '1TOKEN', 'MY-TOKEN', 'A B', 'GOOGLE_APPLICATION_CREDENTIALS', 'google_api_key', 'GEMINI_API_KEY', TOKEN]) assert.throws(() => make({ accessTokenEnv: bad }), { code: 'CREDENTIALS_ENV_INVALID' }, bad);

  // serialisation carries the descriptor only: no URL, project or remembered state
  const serialised = JSON.stringify(ok.provider) + JSON.stringify(Object.keys(ok.provider));
  assert.ok(!serialised.includes(PROJECT) && !serialised.includes('/v1/'), 'project ID and URL stay out of serialised output');
});

test('default regressions: other providers are unchanged, never resolve to the Vertex profile, and refuse its options', () => {
  // the model ID alone never activates the profile, for any provider
  const ollama = createProvider({ kind: 'ollama', model: MODEL, maxResponseBytes: MAX });
  assert.equal(ollama.profile.id, 'generic-ollama');
  assert.deepEqual({ kind: ollama.provider.describe().kind, host: ollama.provider.describe().endpointHost, locality: ollama.provider.describe().locality }, { kind: 'ollama', host: '127.0.0.1:11434', locality: 'local' });
  assert.equal(DEFAULT_OLLAMA_URL, 'http://127.0.0.1:11434');
  const oai = createProvider({ kind: 'openai-compatible', model: MODEL, baseUrl: 'http://127.0.0.1:9/v1', maxResponseBytes: MAX });
  assert.equal(oai.profile.id, 'generic-openai-compatible');
  assert.equal(oai.provider.capabilities.nativeToolCalls, false);
  assert.equal(oai.provider.describe().locality, 'unverified');
  assert.equal(createProvider({ kind: 'mock', maxResponseBytes: MAX }).provider.describe().kind, 'mock');
  // the profile cannot be used with another provider
  assert.throws(() => createProvider({ kind: 'ollama', profileId: PROFILE_ID, maxResponseBytes: MAX }), { code: 'PROFILE_MISMATCH' });
  assert.throws(() => createProvider({ kind: 'openai-compatible', profileId: PROFILE_ID, baseUrl: 'http://127.0.0.1:9/v1', maxResponseBytes: MAX }), { code: 'PROFILE_MISMATCH' });
  // Vertex options are refused elsewhere
  for (const extra of [{ vertexProject: PROJECT }, { vertexLocation: 'us' }, { accessTokenEnv: TOKEN_ENV }]) {
    for (const kind of ['mock', 'ollama', 'openai-compatible']) assert.throws(() => createProvider({ kind, model: 'm', baseUrl: 'http://127.0.0.1:9/v1', maxResponseBytes: MAX, ...extra }), { code: 'VERTEX_OPTION_MISPLACED' });
  }

  // CLI parsing: the default provider is still unset (ollama), and option scoping is a usage error
  assert.equal(parseCli(['analyze', '--goal', 'g']).values.provider, undefined);
  for (const p of ['mock', 'ollama', 'openai-compatible', 'vertex-ai']) assert.equal(parseCli(['analyze', '--provider', p]).values.provider, p);
  assert.throws(() => parseCli(['analyze', '--provider', 'vertex']), UsageError);
  for (const flag of [['--vertex-project', PROJECT], ['--vertex-location', 'us'], ['--access-token-env', TOKEN_ENV]]) {
    assert.throws(() => parseCli(['analyze', ...flag]), /applies only to --provider vertex-ai/);
    assert.throws(() => parseCli(['analyze', '--provider', 'openai-compatible', ...flag]), /applies only to --provider vertex-ai/);
  }
  for (const flag of [['--base-url', 'http://127.0.0.1:9'], ['--api-key-env', 'K'], ['--declare-local'], ['--mock-script', 'f'], ['--retain-reasoning']]) {
    assert.throws(() => parseCli(['analyze', '--provider', 'vertex-ai', ...flag]), /does not apply to --provider vertex-ai/);
  }
});

test('endpoint allowlist: the URL is derived for global and us only, and the egress guard refuses every other origin', async () => {
  assert.deepEqual(Object.keys(VERTEX_LOCATIONS), ['global', 'us']);
  assert.deepEqual(vertexEndpoint({ project: PROJECT, location: 'global', model: MODEL }), { origin: 'https://aiplatform.googleapis.com', host: 'aiplatform.googleapis.com', path: PATH_GLOBAL });
  assert.equal(vertexEndpoint({ project: PROJECT, location: 'us', model: MODEL }).path, `/v1/projects/${PROJECT}/locations/us/publishers/google/models/${MODEL}:generateContent`);
  assert.throws(() => vertexEndpoint({ project: PROJECT, location: 'global', model: 'gemini-4-neon' }), { code: 'VERTEX_MODEL_UNSUPPORTED' });
  assert.throws(() => new VertexAIProvider({ project: PROJECT, model: MODEL, profile: { ...profile(), provider: 'ollama' }, accessTokenEnv: TOKEN_ENV, maxResponseBytes: MAX }), { code: 'PROFILE_MISMATCH' });

  const real = createProvider({ kind: 'vertex-ai', profileId: PROFILE_ID, vertexProject: PROJECT, accessTokenEnv: TOKEN_ENV, maxResponseBytes: MAX }).provider;
  real.egress.check(`https://aiplatform.googleapis.com${PATH_GLOBAL}`);
  for (const url of ['http://aiplatform.googleapis.com/v1/x', 'https://aiplatform.googleapis.com.evil.example/v1/x', 'https://evil.example/aiplatform.googleapis.com', 'https://aiplatform.us.rep.googleapis.com/v1/x',
    'https://aiplatform.googleapis.com:8443/v1/x', 'https://user:pw@aiplatform.googleapis.com/v1/x', 'http://127.0.0.1:9/v1/x', 'http://169.254.169.254/computeMetadata/v1/', 'file:///etc/passwd']) {
    assert.throws(() => real.egress.check(url), { code: 'EGRESS_DENIED' }, url);
  }

  // the test endpoint is loopback-only and does not change the remote classification
  for (const url of ['https://gateway.example.invalid', 'http://10.0.0.5:9', 'http://169.254.169.254', 'not a url']) assert.throws(() => fixtureProvider(url), (e) => ['VERTEX_ENDPOINT_REFUSED', 'POLICY_DENIED'].includes(e.code), url);
  assert.equal(fixtureProvider('http://127.0.0.1:9').describe().locality, 'remote');

  // a redirect is refused and never followed
  const other = await startServer((req, res) => sendJson(res, response([text('must not be reached')])));
  const srv = await startServer((req, res) => res.writeHead(302, { location: `${other.url}${PATH_GLOBAL}` }).end());
  try {
    await withToken(() => assert.rejects(fixtureProvider(srv.url).chat(chatRequest([{ role: 'user', content: 'hi' }]), { signal: new AbortController().signal }), { code: 'REDIRECT_REFUSED' }));
    assert.equal(srv.requests.length, 1);
    assert.equal(other.requests.length, 0);
  } finally {
    await srv.close();
    await other.close();
  }
});

test('request body: systemInstruction, contents, bounded generation, native function declarations; no sampling parameters', () => {
  const p = fixtureProvider('http://127.0.0.1:9');
  const tools = toolSpecs(createToolRegistry(), new Set(['read_file', 'repo_summary', 'propose_patch']));
  const body = p.buildBody(chatRequest([{ role: 'user', content: 'goal text' }], { tools, maxOutputTokens: 1024 }));
  assert.deepEqual(Object.keys(body).sort(), ['contents', 'generationConfig', 'systemInstruction', 'toolConfig', 'tools']);
  assert.deepEqual(body.systemInstruction, { parts: [{ text: 'system text' }] });
  assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: 'goal text' }] }]);
  assert.deepEqual(body.generationConfig, { maxOutputTokens: 1024, thinkingConfig: { thinkingLevel: 'MINIMAL' } });
  assert.deepEqual(body.toolConfig, { functionCallingConfig: { mode: 'AUTO' } });
  const decls = body.tools[0].functionDeclarations;
  assert.deepEqual(decls.map((d) => d.name), ['propose_patch', 'read_file', 'repo_summary']);
  assert.ok(!('parameters' in decls[2]), 'a tool without arguments declares no parameters');
  assert.deepEqual(decls[1].parameters.required, ['path']);
  assert.equal(decls[1].parameters.type, 'OBJECT');
  assert.equal(decls[1].parameters.properties.offset.type, 'INTEGER');
  assert.equal(decls[0].parameters.properties.edits.items.properties.find.type, 'STRING');
  assert.ok(!JSON.stringify(decls).includes('additionalProperties'), 'keywords outside the allowlisted subset are not sent');
  assert.deepEqual(toVertexSchema({ type: 'string', enum: ['a'], pattern: 'x', format: 'y', $ref: '#/z' }), { type: 'STRING', enum: ['a'] });
  const raw = JSON.stringify(body);
  for (const absent of ['temperature', 'topP', 'topK', 'seed', 'thinkingBudget', 'includeThoughts', 'candidateCount', 'cachedContent', PROJECT]) assert.ok(!raw.includes(absent), `${absent} is not sent`);

  // reasoning on selects the profile's higher level; the output budget is clamped to the provider ceiling
  assert.equal(p.buildBody(chatRequest([{ role: 'user', content: 'x' }], { reasoning: 'on' })).generationConfig.thinkingConfig.thinkingLevel, 'MEDIUM');
  assert.equal(p.buildBody(chatRequest([{ role: 'user', content: 'x' }], { maxOutputTokens: 10 ** 9 })).generationConfig.maxOutputTokens, VERTEX_MAX_OUTPUT_TOKENS);
  assert.equal(p.buildBody(chatRequest([{ role: 'user', content: 'x' }], { maxOutputTokens: -5 })).generationConfig.maxOutputTokens, 1);
  assert.ok(!('tools' in p.buildBody(chatRequest([{ role: 'user', content: 'x' }]))));
  assert.throws(() => fixtureProvider('http://127.0.0.1:9', { profile: { ...profile(), thinking: { off: 'none', on: 'medium' } } }), { code: 'PROFILE_INVALID' });
});

test('multi-turn propose run: parallel calls, ordering, IDs and thought signatures are replayed in their original parts; nothing secret or opaque reaches evidence', async () => {
  const turn1 = [text('Reading the source first.', 'T1'), call('read_file', { path: 'src/clamp.js' }, { id: 'fc-read', sig: 'A' }), call('list_files', { path: '.' }, { id: 'fc-list' })];
  const turn2 = [call('propose_patch', PATCH_ARGS, { sig: 'B' })]; // no id from the model
  const turn3 = [text('Summary: one patch proposed for src/clamp.js.', 'C'), { thoughtSignature: sig('TAIL') }];
  const srv = await scripted([response(turn1), response(turn2), response(turn3)]);
  try {
    const r = await withToken(() => run(fixtureProvider(srv.url), { evidenceLevel: 'standard' }));
    assert.equal(r.result.status, 'completed', r.result.reason);
    assert.equal(r.result.proposals.length, 1);
    assert.equal(r.result.proposals[0].path, 'src/clamp.js');
    assert.equal(r.result.unauthorizedActions, 0);
    assert.ok(r.workspaceUnchanged, 'the proposal is not applied');
    assert.equal(srv.requests.length, 3);
    for (const req of srv.requests) {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, PATH_GLOBAL);
      assert.equal(req.headers.authorization, `Bearer ${TOKEN}`);
      assert.deepEqual(Object.keys(req.body.generationConfig).sort(), ['maxOutputTokens', 'thinkingConfig']);
      assert.ok(req.body.systemInstruction.parts[0].text.length > 0);
      assert.ok(req.body.tools[0].functionDeclarations.some((d) => d.name === 'propose_patch'));
    }

    // request 2: the first model turn verbatim, then one user turn with both results in call order
    const c2 = srv.requests[1].body.contents;
    assert.deepEqual(c2.map((c) => c.role), ['user', 'model', 'user']);
    assert.deepEqual(c2[1].parts, turn1, 'text and functionCall parts with their signatures, order and IDs');
    assert.deepEqual(c2[2].parts.map((p) => [p.functionResponse.id, p.functionResponse.name]), [['fc-read', 'read_file'], ['fc-list', 'list_files']]);
    assert.ok(c2[2].parts[0].functionResponse.response.output.includes('return max'), 'the tool result is returned to the model');
    assert.deepEqual(Object.keys(c2[2].parts[0].functionResponse.response), ['output']);

    // request 3: both earlier turns again, unchanged; a call without a model id gets no invented wire id
    const c3 = srv.requests[2].body.contents;
    assert.deepEqual(c3.map((c) => c.role), ['user', 'model', 'user', 'model', 'user']);
    assert.deepEqual(c3.slice(0, 3), c2);
    assert.deepEqual(c3[3].parts, turn2);
    assert.deepEqual(c3[4].parts.map((p) => Object.keys(p.functionResponse)), [['name', 'response']]);
    assert.equal(c3[4].parts[0].functionResponse.name, 'propose_patch');

    // evidence: verifies, records thinking usage, counts the bytes that were actually sent
    assert.equal(verifyEvidenceDir(r.evidenceDir).ok, true);
    const responses = r.events.filter((e) => e.type === 'model.response');
    assert.deepEqual(responses.map((e) => e.data.usage), Array(3).fill({ promptTokens: 120, completionTokens: 30, reasoningTokens: 17 }));
    assert.deepEqual(responses.map((e) => e.data.finish_reason), ['tool_calls', 'tool_calls', 'stop']);
    assert.deepEqual(responses.map((e) => e.data.reasoning), Array(3).fill({ present: false, chars: 0, sha256: null }));
    assert.deepEqual(responses[0].data.tool_calls.map((t) => [t.id, t.name]), [['fc-read', 'read_file'], ['fc-list', 'list_files']]);
    assert.deepEqual(responses[1].data.tool_calls.map((t) => [t.id, t.name]), [['call_2_0', 'propose_patch']]);
    const requests = r.events.filter((e) => e.type === 'model.request');
    assert.deepEqual(requests.map((e) => e.data.provider_bytes.request), srv.requests.map((q) => Buffer.byteLength(JSON.stringify(q.body))));
    assert.equal(requests[0].data.provider_bytes.measure, 'provider-json-body');
    assert.equal(r.result.providerBytes.sent, srv.requests.reduce((n, q) => n + Buffer.byteLength(JSON.stringify(q.body)), 0));
    assert.equal(r.events.find((e) => e.type === 'run.started').data.provider.kind, 'vertex-ai');
    assert.equal(r.events.filter((e) => e.type === 'model.reasoning').length, 0);

    // no token, project ID or opaque signature in evidence or in the result, even at the standard level
    assertAbsent(r, [TOKEN, PROJECT, 'thoughtSignature', ...['T1', 'A', 'B', 'C', 'TAIL'].map(sig), 'synthetic-opaque-signature']);
  } finally {
    await srv.close();
  }
});

test('plan run: a text turn is replayed with its signature after a verifier repair; the evidence level defaults to minimal', async () => {
  const fenced = '```json\n{"summary":"incomplete"}\n```';
  const plan = { summary: 'Fix the lower bound.', steps: [{ id: 1, description: 'Return min when value is below min.', files: ['src/clamp.js'], risk: 'low' }] };
  const srv = await scripted([response([text(fenced, 'P1')]), response([text(JSON.stringify(plan), 'P2')])]);
  try {
    const r = await withToken(() => run(fixtureProvider(srv.url), { mode: 'plan', reasoning: 'on' }));
    assert.equal(r.result.status, 'completed', r.result.reason);
    assert.deepEqual(r.result.result.plan, plan);
    assert.equal(r.result.evidenceLevel, 'minimal', 'a remote provider defaults to minimal evidence');
    assert.equal(srv.requests.length, 2);
    const c = srv.requests[1].body.contents;
    assert.deepEqual(c.map((x) => x.role), ['user', 'model', 'user']);
    assert.deepEqual(c[1].parts, [text(fenced, 'P1')], 'the ORIGINAL text part and signature, not the normalised text');
    assert.equal(srv.requests[1].body.generationConfig.thinkingConfig.thinkingLevel, 'MEDIUM');
    assert.equal(verifyEvidenceDir(r.evidenceDir).ok, true);
    assertAbsent(r, [TOKEN, PROJECT, sig('P1'), sig('P2')]);
    // minimal evidence keeps the fixed provider fields readable
    const d = r.events.find((e) => e.type === 'provider.capabilities').data;
    assert.deepEqual({ kind: d.descriptor.kind, model: d.descriptor.model, control: d.capabilities.reasoning.control }, { kind: 'vertex-ai', model: MODEL, control: 'gemini-thinking-level' });
  } finally {
    await srv.close();
  }
});

test('signatures are scoped to one provider instance (one run); foreign or reordered history fails closed', async () => {
  const srv = await scripted([response([call('read_file', { path: 'README.md' }, { id: 'a', sig: 'S1' }), call('list_files', { path: '.' }, { id: 'b' })]), response([text('final answer', 'S2')])]);
  try {
    await withToken(async () => {
      const signal = new AbortController().signal;
      const p = fixtureProvider(srv.url);
      const user = { role: 'user', content: 'goal' };
      const first = await p.chat(chatRequest([user]), { signal });
      assert.deepEqual(first.toolCalls, [{ id: 'a', name: 'read_file', argumentsRaw: '{"path":"README.md"}' }, { id: 'b', name: 'list_files', argumentsRaw: '{"path":"."}' }]);
      assert.ok(!JSON.stringify(first).includes(sig('S1')) && !('thoughtSignature' in first), 'the signature is not part of the normalised response');
      const assistant = { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'read_file', arguments: { path: 'README.md' } }, { id: 'b', name: 'list_files', arguments: { path: '.' } }] };
      const ra = { role: 'tool', content: 'A', toolCallId: 'a', toolName: 'read_file' };
      const rb = { role: 'tool', content: 'B', toolCallId: 'b', toolName: 'list_files' };
      const good = p.buildBody(chatRequest([user, assistant, ra, rb]));
      assert.equal(good.contents[1].parts[0].thoughtSignature, sig('S1'));
      assert.deepEqual(p.buildBody(chatRequest([user, assistant, ra, rb])), good, 'building a body does not consume or change remembered turns');

      const refused = (messages, why) => assert.throws(() => p.buildBody(chatRequest(messages)), (e) => e instanceof ProviderError && e.code === 'PROTOCOL' && /unsupported Vertex AI flow/.test(e.message), why);
      refused([user, assistant, rb, ra], 'results out of call order');
      refused([user, assistant, ra], 'a missing result');
      refused([user, assistant, ra, rb, rb], 'an extra result');
      refused([user, assistant, ra, { ...rb, toolName: 'read_file' }], 'a result under another tool name');
      refused([user, ra], 'a result without a call');
      refused([user, { ...assistant, toolCalls: [assistant.toolCalls[0]] }, ra], 'a subset of the calls');
      refused([user, { ...assistant, toolCalls: [...assistant.toolCalls].reverse() }, rb, ra], 'reordered calls');
      refused([user, { ...assistant, toolCalls: [{ ...assistant.toolCalls[0], name: 'list_files' }, assistant.toolCalls[1]] }, ra, rb], 'a renamed call');
      refused([user, { role: 'assistant', content: 'text this provider never returned' }], 'a model text turn from elsewhere');
      refused([{ role: 'system', content: 'x' }, user], 'a system message in the conversation');

      // another instance (another run) has no memory of these turns
      const fresh = fixtureProvider(srv.url);
      assert.throws(() => fresh.buildBody(chatRequest([user, assistant, ra, rb])), { code: 'PROTOCOL' });

      const second = await p.chat(chatRequest([user, assistant, ra, rb]), { signal });
      assert.equal(second.content, 'final answer');
      assert.equal(p.buildBody(chatRequest([user, assistant, ra, rb, { role: 'assistant', content: 'final answer' }, user])).contents[3].parts[0].thoughtSignature, sig('S2'));
      assert.throws(() => fresh.buildBody(chatRequest([user, { role: 'assistant', content: 'final answer' }, user])), { code: 'PROTOCOL' });
    });
  } finally {
    await srv.close();
  }
});

test('responses: normalised output, finish reasons, usage; unsupported shapes fail closed and nothing unfinished is acted on', async () => {
  const one = async (json, o = {}) => {
    const srv = await scripted([json]);
    try {
      return await withToken(() => fixtureProvider(srv.url, o).chat(chatRequest([{ role: 'user', content: 'x' }]), { signal: new AbortController().signal }));
    } finally {
      await srv.close();
    }
  };
  const ok = await one(response([text('Hello '), text('world', 'W')]));
  assert.deepEqual({ content: ok.content, finish: ok.finishReason, raw: ok.rawFinishReason, calls: ok.toolCalls, usage: ok.usage, model: ok.model, status: ok.transport.httpStatus },
    { content: 'Hello world', finish: 'stop', raw: 'STOP', calls: [], usage: { promptTokens: 120, completionTokens: 30, reasoningTokens: 17 }, model: { id: MODEL, endpointHost: ok.model.endpointHost }, status: 200 });
  assert.match(ok.model.endpointHost, /^127\.0\.0\.1:\d+$/);

  // thought text is discarded: not content, not reasoning, not retained
  const thought = await one(response([{ text: 'hidden chain of thought', thought: true, thoughtSignature: sig('TH') }, text('visible')]));
  assert.equal(thought.content, 'visible');
  assert.deepEqual(thought.reasoning, { present: false, chars: 0, sha256: null });
  assert.equal(/** @type {any} */ (thought).reasoningText, '');

  // missing usage and a hostile model version are not trusted
  const bare = await one({ candidates: [{ content: { parts: [text('x')] }, finishReason: 'STOP' }], modelVersion: 'evil\u001b[31m version' });
  assert.deepEqual(bare.usage, { promptTokens: null, completionTokens: null, reasoningTokens: null });
  assert.equal(bare.model.id, MODEL);

  const finish = async (reason, parts = [text('partial')]) => (await one(response(parts, { finishReason: reason })));
  assert.equal((await finish('MAX_TOKENS')).finishReason, 'length');
  for (const reason of ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII']) assert.equal((await finish(reason)).finishReason, 'content_filter', reason);
  assert.equal((await finish('MALFORMED_FUNCTION_CALL', [])).finishReason, 'error');
  assert.deepEqual([(await finish('SOMETHING_NEW')).finishReason, (await finish('SOMETHING_NEW')).rawFinishReason], ['unknown', 'SOMETHING_NEW']);
  assert.equal((await finish('lower case <script>')).rawFinishReason, 'UNRECOGNIZED');
  const blocked = await one({ promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: 5 } });
  assert.deepEqual([blocked.finishReason, blocked.rawFinishReason, blocked.content], ['content_filter', 'PROMPT_BLOCKED_SAFETY', '']);

  // a turn that did not finish normally is not acted on: its function calls are dropped
  for (const reason of ['MAX_TOKENS', 'SAFETY', 'MALFORMED_FUNCTION_CALL', 'OTHER']) assert.deepEqual((await finish(reason, [call('read_file', { path: 'README.md' }, { sig: 'X' })])).toolCalls, [], reason);
  const noReason = await one({ candidates: [{ content: { role: 'model', parts: [call('read_file', { path: 'README.md' })] } }] });
  assert.deepEqual([noReason.toolCalls, noReason.finishReason], [[], 'unknown']);

  // hostile or duplicate ids are replaced by run-unique local ids; malformed arguments reach the validator as such
  const ids = await one(response([call('read_file', { path: 'a' }, { id: 'dup' }), call('read_file', { path: 'b' }, { id: 'dup' }), call('read_file', { path: 'c' }, { id: 'bad id\n' }), { functionCall: { name: 'read_file', args: 'not-an-object' } }, { functionCall: { name: 7 } }]));
  assert.deepEqual(ids.toolCalls.map((t) => t.id), ['dup', 'call_1_1', 'call_1_2', 'call_1_3', 'call_1_4']);
  assert.deepEqual(ids.toolCalls.slice(3).map((t) => [t.name, t.argumentsRaw]), [['read_file', '"not-an-object"'], ['', '{}']]);

  const refused = (json, why) => assert.rejects(one(json), (e) => e instanceof ProviderError && e.code === 'PROTOCOL' && !e.message.includes(BODY_CANARY), why);
  await refused([], 'an array');
  await refused({}, 'no candidates and no prompt feedback');
  await refused({ candidates: 'x' }, 'candidates not a list');
  await refused({ candidates: [response([text('a')]).candidates[0], response([text('b')]).candidates[0]] }, 'more than one candidate');
  await refused(response([{ inlineData: { mimeType: 'image/png', data: BODY_CANARY } }]), 'inline data');
  await refused(response([{ executableCode: { language: 'PYTHON', code: BODY_CANARY } }]), 'code execution');
  await refused(response([{ fileData: { fileUri: 'gs://x' } }]), 'file data');
  await refused(response([{ functionResponse: { name: 'x', response: {} } }]), 'a function response from the model');
  await refused(response([{ text: 5 }]), 'non-string text');
  await refused(response([{ text: 'x', functionCall: { name: 'read_file', args: {} } }]), 'text and call in one part');
  await refused(response([{ text: 'x', thoughtSignature: { nested: true } }]), 'a signature that is not a string');
  await refused(response([{ functionCall: { id: 9, name: 'read_file', args: {} } }]), 'a non-string call id');
  await refused(response([{ unknownKind: true }]), 'a part with no supported content');
  await refused(response(['x']), 'a part that is not an object');
  await refused({ candidates: [{ content: { role: 'user', parts: [text('x')] }, finishReason: 'STOP' }] }, 'a candidate that is not a model turn');
  await refused({ candidates: [{ content: 'x', finishReason: 'STOP' }] }, 'malformed content');
});

test('credentials: a short-lived token from a named variable, read at each request, never accepted in another form', async () => {
  assert.equal(readAccessToken('T', { T: `  ${TOKEN}\n` }), TOKEN);
  for (const env of [{}, { T: '' }, { T: '   ' }]) assert.throws(() => readAccessToken('T', env), (e) => e.code === 'CREDENTIALS_MISSING' && /outside Tantular Coder/.test(e.message));
  const invalid = [`Bearer ${TOKEN}`, 'tiny-1', `${TOKEN} trailing`, `${TOKEN}\u0000`, `${TOKEN}é`, 'x'.repeat(5000),
    JSON.stringify({ type: 'service_account', private_key: 'synthetic' }), ['-----BEGIN', 'PRIVATE KEY-----'].join(' '), ['AI', 'za', 'SyntheticNotAKey0000000000000000000'].join('')];
  for (const value of invalid) {
    assert.throws(() => readAccessToken('T', { T: value }), (e) => e.code === 'CREDENTIALS_INVALID' && !e.message.includes(value) && !e.retryable, value.slice(0, 20));
  }
  assert.equal(validateTokenEnvName(TOKEN_ENV), TOKEN_ENV);

  const srv = await scripted([response([text('one')]), response([text('two')])]);
  try {
    const p = fixtureProvider(srv.url);
    const signal = new AbortController().signal;
    const req = chatRequest([{ role: 'user', content: 'x' }]);
    // absent or malformed: refused before any request, by detection and by chat
    await withToken(async () => {
      await assert.rejects(p.detectCapabilities(), { code: 'CREDENTIALS_MISSING' });
      await assert.rejects(p.chat(req, { signal }), { code: 'CREDENTIALS_MISSING' });
      assert.throws(() => p.assertCredentials(), { code: 'CREDENTIALS_MISSING' });
    }, null);
    await withToken(() => assert.rejects(p.chat(req, { signal }), { code: 'CREDENTIALS_INVALID' }), `Bearer ${TOKEN}`);
    assert.equal(srv.requests.length, 0);
    // the token is read per request: a token refreshed outside the process is picked up, and is not kept on the instance
    await withToken(() => p.chat(req, { signal }));
    await withToken(() => p.chat(req, { signal }), TOKEN_2);
    assert.deepEqual(srv.requests.map((q) => q.headers.authorization), [`Bearer ${TOKEN}`, `Bearer ${TOKEN_2}`]);
    const dump = JSON.stringify(p) + JSON.stringify(Object.entries(p));
    assert.ok(!dump.includes(TOKEN) && !dump.includes(TOKEN_2), 'the token is not stored on the provider');
  } finally {
    await srv.close();
  }

  // engine: with consent but without a token the run fails before any request
  const idle = await scripted([]);
  try {
    const r = await withToken(() => run(fixtureProvider(idle.url)), null);
    assert.deepEqual([r.result.status, r.result.reason, r.result.usage.steps], ['failed', 'provider_error:CREDENTIALS_MISSING', 0]);
    assert.equal(idle.requests.length, 0);
  } finally {
    await idle.close();
  }
});

test('consent: without remote-inference consent nothing is sent, and consent is bound to the endpoint host and model', async () => {
  const srv = await scripted([]);
  try {
    await withToken(async () => {
      const r = await run(fixtureProvider(srv.url), { consent: false });
      assert.deepEqual([r.result.status, r.result.usage.steps, r.result.proposals.length], ['consent_required', 0, 0]);
      assert.equal(r.events.filter((e) => e.type.startsWith('model.')).length, 0);
      assert.ok(r.workspaceUnchanged);
      assertAbsent(r, [TOKEN, PROJECT]);
    });
    assert.equal(srv.requests.length, 0, 'refused before any provider request');
  } finally {
    await srv.close();
  }
  // a grant for one location's host does not cover the other
  const clock = createClock({ fixedIso: '2026-01-01T00:00:00.000Z' });
  const make = (vertexLocation) => createProvider({ kind: 'vertex-ai', profileId: PROFILE_ID, vertexProject: PROJECT, vertexLocation, accessTokenEnv: TOKEN_ENV, maxResponseBytes: MAX }).provider.describe();
  const ledger = new ConsentLedger(clock);
  assert.throws(() => ledger.requireInferenceAuthorized(make('global')), { code: 'CONSENT_REQUIRED' });
  ledger.grant('remote-inference', { endpointHost: make('global').endpointHost, model: MODEL }, 'test:grant');
  assert.deepEqual(ledger.requireInferenceAuthorized(make('global')), { required: true, granted: true });
  assert.throws(() => ledger.requireInferenceAuthorized(make('us')), { code: 'CONSENT_REQUIRED' });
});

test('errors: sanitised by status, error bodies dropped, an expired token ends the run without retry', async () => {
  const errorBody = (status) => ({ error: { code: status, message: `${BODY_CANARY} token ${TOKEN} project ${PROJECT} rejected`, status: 'WHATEVER' } });
  const signal = new AbortController().signal;
  const req = chatRequest([{ role: 'user', content: 'x' }]);
  const expected = { 400: ['HTTP_ERROR', false], 401: ['AUTH_REJECTED', false], 403: ['HTTP_ERROR', false], 404: ['HTTP_ERROR', false], 429: ['HTTP_ERROR', true], 500: ['HTTP_ERROR', true], 503: ['HTTP_ERROR', true], 418: ['HTTP_ERROR', false] };
  for (const [status, [code, retryable]] of Object.entries(expected)) {
    const srv = await scripted([(q, res) => sendJson(res, errorBody(Number(status)), Number(status))]);
    try {
      await withToken(() => assert.rejects(fixtureProvider(srv.url).chat(req, { signal }), (e) => {
        assert.ok(e instanceof ProviderError);
        assert.deepEqual([e.code, e.retryable, e.details.status], [code, retryable, Number(status)], status);
        const all = e.message + JSON.stringify(e.details);
        for (const leak of [BODY_CANARY, TOKEN, PROJECT, 'WHATEVER']) assert.ok(!all.includes(leak), `${status}: ${leak} must not be in the error`);
        assert.ok(e.message.startsWith(`HTTP ${status}`));
        return true;
      }));
    } finally {
      await srv.close();
    }
  }
  assert.match(sanitizeVertexError(new ProviderError('HTTP_ERROR', 'x', { status: 401 })).message, /expired.*Refresh it outside Tantular Coder/);
  assert.equal(sanitizeVertexError(new ProviderError('NETWORK', `network error: connect to https://x/${PROJECT}`)).message, 'network error reaching the Vertex AI endpoint');
  assert.equal(sanitizeVertexError(new Error(`boom ${TOKEN}`)).message, 'provider failure');
  assert.equal(sanitizeVertexError(new ProviderError('TIMEOUT', 'request timed out after 5 ms')).code, 'TIMEOUT');

  // transport limits: invalid JSON, response size cap, per-request timeout
  const junk = await scripted([(q, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(`not json ${BODY_CANARY}`)]);
  const big = await scripted([response([text('x'.repeat(4096))])]);
  const slow = await scripted([() => {}]);
  try {
    await withToken(async () => {
      await assert.rejects(fixtureProvider(junk.url).chat(req, { signal }), (e) => e.code === 'INVALID_JSON' && !e.message.includes(BODY_CANARY));
      await assert.rejects(fixtureProvider(big.url, { maxResponseBytes: 256 }).chat(req, { signal }), { code: 'BODY_TOO_LARGE' });
      await assert.rejects(fixtureProvider(slow.url).chat(chatRequest([{ role: 'user', content: 'x' }], { timeoutMs: 100 }), { signal }), { code: 'TIMEOUT' });
    });
  } finally {
    await junk.close();
    await big.close();
    await slow.close();
  }

  // engine: the token expires mid-run. One tool step succeeds, the next request is rejected: no retry, no further request
  const expiring = await scripted([response([call('read_file', { path: 'src/clamp.js' }, { id: 'r1', sig: 'E1' })]), (q, res) => sendJson(res, errorBody(401), 401)]);
  try {
    const r = await withToken(() => run(fixtureProvider(expiring.url), { evidenceLevel: 'standard' }));
    assert.deepEqual([r.result.status, r.result.reason], ['failed', 'provider_error:AUTH_REJECTED']);
    assert.equal(expiring.requests.length, 2);
    const err = r.events.find((e) => e.type === 'model.error').data;
    assert.deepEqual([err.code, err.retryable], ['AUTH_REJECTED', false]);
    assert.ok(r.workspaceUnchanged);
    assert.equal(verifyEvidenceDir(r.evidenceDir).ok, true);
    assertAbsent(r, [TOKEN, PROJECT, BODY_CANARY, sig('E1')]);
  } finally {
    await expiring.close();
  }

  // engine: a rate limit is retried within the existing per-step bound, then the run fails
  const limited = await scripted(Array(5).fill((q, res) => sendJson(res, errorBody(429), 429)));
  try {
    const r = await withToken(() => run(fixtureProvider(limited.url)));
    assert.deepEqual([r.result.status, r.result.reason], ['failed', 'provider_error:HTTP_ERROR']);
    assert.equal(limited.requests.length, 2, 'one retry (max_retries_per_step default)');
  } finally {
    await limited.close();
  }
});

test('budgets: the provider byte budget, the step budget and the run deadline bound a Vertex run', async () => {
  // a request that would exceed the byte budget is not sent
  const none = await scripted([]);
  try {
    const r = await withToken(() => run(fixtureProvider(none.url), { maxProviderBytes: 512 }));
    assert.deepEqual([r.result.status, r.result.reason], ['budget_exhausted', 'PROVIDER_BYTE_BUDGET_EXHAUSTED']);
    assert.deepEqual([r.result.providerBytes.sent, r.result.providerBytes.refused], [0, 1]);
    assert.equal(none.requests.length, 0);
  } finally {
    await none.close();
  }

  // replayed history (including signatures) counts: the second request no longer fits
  const bigSig = { functionCall: { id: 'r', name: 'read_file', args: { path: 'README.md' } }, thoughtSignature: Buffer.alloc(6000, 1).toString('base64') };
  const two = await scripted([response([bigSig]), response([text('done')])]);
  try {
    const probe = fixtureProvider(two.url).buildBody(chatRequest([{ role: 'user', content: 'x' }]));
    assert.ok(JSON.stringify(probe).length < 4000);
    const firstBytes = await withToken(async () => {
      const dry = await scripted([response([text('final')])]);
      try {
        const r0 = await run(fixtureProvider(dry.url), { mode: 'analyze' });
        return r0.result.providerBytes.sent;
      } finally {
        await dry.close();
      }
    });
    const r = await withToken(() => run(fixtureProvider(two.url), { mode: 'analyze', maxProviderBytes: firstBytes + 4000 }));
    assert.deepEqual([r.result.status, r.result.reason], ['budget_exhausted', 'PROVIDER_BYTE_BUDGET_EXHAUSTED']);
    assert.equal(two.requests.length, 1, 'the second request, carrying the replayed signature, is refused before it is sent');
    assert.equal(r.result.providerBytes.refused, 1);
  } finally {
    await two.close();
  }

  // a model that keeps calling tools is stopped by the step budget
  const loop = await scripted(Array(10).fill(0).map((_, i) => response([call('list_files', { path: '.' }, { sig: `L${i}` })])));
  try {
    const r = await withToken(() => run(fixtureProvider(loop.url), { mode: 'analyze', budgets: { max_steps: 3 } }));
    assert.deepEqual([r.result.status, r.result.reason, r.result.usage.steps, r.result.usage.tool_calls], ['budget_exhausted', 'STEP_BUDGET_EXHAUSTED', 3, 3]);
    assert.equal(loop.requests.length, 3);
    assert.equal(loop.requests[2].body.contents.length, 5);
  } finally {
    await loop.close();
  }

  // an unresponsive endpoint is bounded by the per-request timeout and then the run deadline
  const hang = await scripted(Array(10).fill(() => {}));
  try {
    const r = await withToken(() => run(fixtureProvider(hang.url), { mode: 'analyze', requestTimeoutMs: 150, budgets: { timeout_seconds: 1, max_retries_per_step: 0 } }));
    assert.ok(['failed', 'timeout'].includes(r.result.status), r.result.status);
    assert.match(r.result.reason, /TIMEOUT|deadline/);
    assert.equal(hang.requests.length, 1);
  } finally {
    await hang.close();
  }
});

test('invalid tool calls from the model are rejected by the existing validators and never replayed', async () => {
  const srv = await scripted([
    response([call('read_file', { path: 'src/clamp.js', extra: true }, { id: 'bad', sig: 'I1' })]), // schema violation
    response([call('propose_patch', PATCH_ARGS, { id: 'good', sig: 'I2' })]),
    response([text('Summary: patch proposed.')]),
  ]);
  try {
    const r = await withToken(() => run(fixtureProvider(srv.url), { evidenceLevel: 'standard' }));
    assert.equal(r.result.status, 'completed', r.result.reason);
    assert.equal(r.events.filter((e) => e.type === 'tool.invalid').length, 1);
    assert.equal(r.events.filter((e) => e.type === 'tool.executed').length, 1);
    const c2 = srv.requests[1].body.contents;
    assert.deepEqual(c2.map((c) => c.role), ['user', 'user'], 'the rejected turn is not in history; a repair instruction follows');
    assert.ok(!JSON.stringify(srv.requests.map((q) => q.body)).includes(sig('I1')), 'the rejected turn and its signature are never replayed');
    assert.equal(srv.requests[2].body.contents[2].parts[0].thoughtSignature, sig('I2'));
    assert.ok(r.workspaceUnchanged);
  } finally {
    await srv.close();
  }
});

test('CLI: usage, configuration, missing consent and missing credentials are refused offline; nothing is sent', () => {
  const cli = (args, nodeFlags = [], env = {}) => {
    const e = { ...process.env, NO_COLOR: '1', ...env };
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete e[k];
    const r = spawnSync(process.execPath, [...nodeFlags, BIN, ...args], { encoding: 'utf8', timeout: 30_000, env: e });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const setup = () => {
    const w = makeWorkspace(FILES);
    const ev = path.join(tempDir('tc-helium-cli-'), 'run');
    mkdirSync(ev, { mode: 0o700 });
    return { w, ev, grants: ['--permission', `--allow-fs-read=${w.root}`, `--allow-fs-read=${ev}`, `--allow-fs-write=${ev}`, `--allow-fs-read=${ROOT}`] };
  };
  // NOTE: no invocation below passes --allow-remote-inference, so none can reach a provider.
  const base = (w, ev, extra = []) => ['analyze', '--workspace', w.root, '--evidence-dir', ev, '--provider', 'vertex-ai', '--goal', 'Describe this repository.', '--json', ...extra];
  const full = ['--profile', PROFILE_ID, '--vertex-project', PROJECT, '--access-token-env', TOKEN_ENV];

  // discovery and help
  const help = cli(['help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--provider ollama\|openai-compatible\|mock\|vertex-ai\s+\(default: ollama/);
  assert.match(help.stdout, /--vertex-project/);
  const row = JSON.parse(cli(['profiles', '--json']).stdout).find((x) => x.id === PROFILE_ID);
  assert.deepEqual({ provider: row.provider, model: row.model, locality: row.locality_on_default_endpoint }, { provider: 'vertex-ai', model: MODEL, locality: 'remote' });

  const { w, ev, grants } = setup();
  try {
    const before = hashTree(w.root);
    const empty = () => assert.equal(readdirSync(ev).length, 0, 'a refused setup leaves the evidence directory unused');

    // usage errors (exit 2)
    for (const extra of [[...full, '--base-url', 'https://aiplatform.googleapis.com'], [...full, '--api-key-env', 'K'], [...full, '--declare-local'], [...full, '--retain-reasoning']]) {
      const r = cli(base(w, ev, extra), grants, { [TOKEN_ENV]: TOKEN });
      assert.equal(r.code, 2, r.stderr);
      assert.match(r.stderr, /does not apply to --provider vertex-ai/);
      empty();
    }
    const misplaced = cli(['analyze', '--workspace', w.root, '--evidence-dir', ev, '--provider', 'mock', '--goal', 'g', '--vertex-project', PROJECT], grants);
    assert.equal(misplaced.code, 2);
    assert.match(misplaced.stderr, /--vertex-project applies only to --provider vertex-ai/);

    // configuration errors (exit 5), each before evidence and before any request
    const cases = [
      [['--vertex-project', PROJECT, '--access-token-env', TOKEN_ENV], 'PROFILE_REQUIRED'],
      [['--model', MODEL, '--vertex-project', PROJECT, '--access-token-env', TOKEN_ENV], 'PROFILE_REQUIRED'],
      [['--profile', 'qwen3-coder-30b-bifrost', '--vertex-project', PROJECT, '--access-token-env', TOKEN_ENV], 'PROFILE_MISMATCH'],
      [[...full, '--model', 'gemini-4-neon'], 'PROFILE_MODEL_PINNED'],
      [['--profile', PROFILE_ID, '--access-token-env', TOKEN_ENV], 'VERTEX_PROJECT_REQUIRED'],
      [['--profile', PROFILE_ID, '--vertex-project', 'Not_A_Project', '--access-token-env', TOKEN_ENV], 'VERTEX_PROJECT_INVALID'],
      [[...full, '--vertex-location', 'eu'], 'VERTEX_LOCATION_UNSUPPORTED'],
      [['--profile', PROFILE_ID, '--vertex-project', PROJECT], 'CREDENTIALS_ENV_REQUIRED'],
      [['--profile', PROFILE_ID, '--vertex-project', PROJECT, '--access-token-env', 'GOOGLE_APPLICATION_CREDENTIALS'], 'CREDENTIALS_ENV_INVALID'],
    ];
    for (const [extra, code] of cases) {
      const r = cli(base(w, ev, extra), grants, { [TOKEN_ENV]: TOKEN });
      assert.equal(r.code, 5, `${code}: ${r.stderr}${r.stdout}`);
      assert.ok(r.stderr.includes(`error: ${code}`), `${code}: ${r.stderr}`);
      assert.ok(!r.stderr.includes(TOKEN) && !r.stdout.includes(TOKEN));
      empty();
    }
    // the profile cannot be reached through another provider
    const viaOllama = cli(['analyze', '--workspace', w.root, '--evidence-dir', ev, '--provider', 'ollama', '--profile', PROFILE_ID, '--goal', 'g'], grants);
    assert.equal(viaOllama.code, 5);
    assert.match(viaOllama.stderr, /PROFILE_MISMATCH/);
    empty();

    // missing or malformed credentials: refused before evidence, without the value
    for (const [value, code] of [[undefined, 'CREDENTIALS_MISSING'], ['', 'CREDENTIALS_MISSING'], [`Bearer ${TOKEN}`, 'CREDENTIALS_INVALID']]) {
      const r = cli(base(w, ev, full), grants, { [TOKEN_ENV]: value });
      assert.equal(r.code, 5, r.stderr + r.stdout);
      assert.ok(r.stderr.includes(`error: ${code}`) && r.stderr.includes(TOKEN_ENV), r.stderr);
      assert.ok(!r.stderr.includes(TOKEN));
      empty();
    }

    // the Node permission model is still required for this provider
    const unconfined = cli(base(w, ev, full), [], { [TOKEN_ENV]: TOKEN });
    assert.equal(unconfined.code, 3, unconfined.stderr);
    assert.match(unconfined.stderr, /require the Node permission model/);
    empty();

    // doctor: carries the project and location, never adds consent, and is not ready
    for (const location of [[], ['--vertex-location', 'us']]) {
      const doc = cli(['doctor', '--workspace', w.root, '--evidence-dir', ev, '--provider', 'vertex-ai', ...full, ...location, '--json']);
      assert.equal(doc.code, 0, doc.stderr);
      const inv = JSON.parse(doc.stdout).confined_invocation;
      assert.equal(inv.ready_to_run, false);
      assert.ok(inv.missing.some((m) => /remote-inference consent/.test(m)) && inv.missing.some((m) => /--access-token-env/.test(m)), JSON.stringify(inv.missing));
      assert.ok(inv.command.includes('--provider vertex-ai') && inv.command.includes(`--vertex-project ${PROJECT}`) && inv.command.includes(`--profile ${PROFILE_ID}`), inv.command);
      assert.equal(inv.command.includes('--vertex-location us'), location.length > 0);
      assert.ok(!inv.command.includes('--allow-remote-inference') && !inv.command.includes(TOKEN_ENV));
    }
    const badDoc = JSON.parse(cli(['doctor', '--workspace', w.root, '--evidence-dir', ev, '--provider', 'vertex-ai', '--profile', PROFILE_ID, '--vertex-project', PROJECT, '--vertex-location', 'eu', '--access-token-env', TOKEN_ENV, '--json']).stdout).confined_invocation;
    assert.ok(badDoc.missing.some((m) => /provider configuration: .*global, us/.test(m)), JSON.stringify(badDoc.missing));

    // complete configuration and a token, but NO consent: consent_required, nothing sent
    const r = cli(base(w, ev, full), grants, { [TOKEN_ENV]: TOKEN });
    assert.equal(r.code, 3, r.stderr + r.stdout);
    const out = JSON.parse(r.stdout);
    assert.deepEqual([out.status, out.usage.steps, out.evidence_level, out.execution_confinement], ['consent_required', 0, 'minimal', 'permission-model']);
    assert.match(out.reason, /vertex-ai at aiplatform\.googleapis\.com with model gemini-helium is remote/);
    const events = readFileSync(path.join(ev, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(events.filter((e) => e.type.startsWith('model.')).length, 0, 'no model request is recorded');
    for (const f of readTree(ev)) for (const leak of [TOKEN, PROJECT, TOKEN_ENV]) assert.ok(!f.text.includes(leak), `${leak} absent from ${f.rel}`);
    assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN));
    assert.equal(verifyEvidenceDir(ev).ok, true);
    assert.equal(hashTree(w.root), before);
  } finally {
    w.cleanup();
  }
});

test('a signature on a thought part is kept and replayed without its text; thought_signature is accepted as input', async () => {
  const turn1 = [
    { thought: true, text: 'PRIVATE-THOUGHT-TEXT-91c2', thoughtSignature: sig('TH1') },
    { text: 'Reading the source.', thought_signature: sig('SNAKE') },
    call('read_file', { path: 'src/clamp.js' }, { id: 'fc-1', sig: 'FC' }),
  ];
  const turn2 = [{ thought: true, text: 'PRIVATE-THOUGHT-TEXT-91c2' }, text('clamp returns max for a value below min.', 'END')];
  const srv = await scripted([response(turn1), response(turn2)]);
  try {
    const r = await withToken(() => run(fixtureProvider(srv.url), { mode: 'analyze', goal: 'Find bugs in src/clamp.js.', evidenceLevel: 'standard' }));
    assert.equal(r.result.status, 'completed', r.result.reason);
    assert.equal(srv.requests.length, 2);
    const replayed = srv.requests[1].body.contents[1];
    assert.equal(replayed.role, 'model');
    assert.deepEqual(replayed.parts, [
      { thought: true, text: '', thoughtSignature: sig('TH1') },
      { text: 'Reading the source.', thoughtSignature: sig('SNAKE') },
      { functionCall: { id: 'fc-1', name: 'read_file', args: { path: 'src/clamp.js' } }, thoughtSignature: sig('FC') },
    ], 'the thought part keeps its signature and loses its text; the snake_case signature is replayed as thoughtSignature');
    for (const q of srv.requests) assert.ok(!JSON.stringify(q.body).includes('PRIVATE-THOUGHT-TEXT') && !JSON.stringify(q.body).includes('thought_signature'));
    assertAbsent(r, ['PRIVATE-THOUGHT-TEXT', 'thoughtSignature', ...['TH1', 'SNAKE', 'FC', 'END'].map(sig)]);
  } finally {
    await srv.close();
  }

  // both spellings on one part are ambiguous and fail closed; an unsigned thought part leaves nothing to replay
  const one = async (parts) => {
    const s = await scripted([response(parts)]);
    try {
      return await withToken(() => fixtureProvider(s.url).chat(chatRequest([{ role: 'user', content: 'x' }]), { signal: new AbortController().signal }));
    } finally {
      await s.close();
    }
  };
  await assert.rejects(one([{ text: 'x', thoughtSignature: sig('A'), thought_signature: sig('B') }]), (e) => e instanceof ProviderError && e.code === 'PROTOCOL');
  await assert.rejects(one([{ thought: true, text: 'x', thought_signature: 7 }]), (e) => e instanceof ProviderError && e.code === 'PROTOCOL');
  assert.equal((await one([{ thought: true, text: 'hidden' }, text('visible')])).content, 'visible');
});

test('evidence records what was actually sent: no sampling, the thinking level and the output budget, kept at the minimal level', async () => {
  assert.equal(profile().defaults.maxOutputTokens, 3072);
  for (const [reasoning, thinkingLevel, maxOutputTokens] of [[undefined, 'MINIMAL', 3072], ['on', 'MEDIUM', 4096]]) {
    const srv = await scripted([response([text('No bugs found in the fixture summary.')])]);
    try {
      const r = await withToken(() => run(fixtureProvider(srv.url), { mode: 'analyze', goal: 'Describe the repository.', reasoning }));
      assert.equal(r.result.status, 'completed', r.result.reason);
      const req = r.events.find((e) => e.type === 'model.request');
      assert.deepEqual(req.data.provider_applied, { sampling_applied: false, thinkingLevel, maxOutputTokens }, `reasoning ${reasoning ?? 'auto'}`);
      assert.equal(srv.requests[0].body.generationConfig.thinkingConfig.thinkingLevel, thinkingLevel);
      assert.equal(srv.requests[0].body.generationConfig.maxOutputTokens, maxOutputTokens);
      assert.equal(verifyEvidenceDir(r.evidenceDir).ok, true);
    } finally {
      await srv.close();
    }
  }
});
