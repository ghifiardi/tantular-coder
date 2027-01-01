// Deployment-specific ZAYA profile (Bifrost gateway route). Offline: a loopback OpenAI-compatible
// fixture and a synthetic key only; no real gateway or model is contacted. The CLI tests spawn the
// project's OWN trusted CLI (never model-generated code) under the Node permission model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorkspace, tempDir, hashTree } from '../helpers/fs.mjs';
import { startServer, sendJson } from '../helpers/server.mjs';
import { createProvider, loadProfiles } from '../../src/providers/registry.mjs';
import { verifyEvidenceDir } from '../../src/audit/evidence.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(ROOT, 'bin', 'tantular-coder.mjs');
const PROFILE_ID = 'zaya-1.5-8b-diffusion-bifrost';
const GENERIC_ID = 'zaya-1.5-8b-diffusion';
// The other deployment-specific opt-in profile; covered by qwen-bifrost-profile.test.mjs.
const QWEN_BIFROST_ID = 'qwen3-coder-30b-bifrost';
const GATEWAY_MODEL = 'Zyphra/Zyphra/ZAYA1.5-8B-Diffusion';
const GENERIC_MODEL = 'Zyphra/ZAYA1.5-8B-Diffusion';
const KEY_ENV = 'TC_ZAYA_BIFROST_TEST_KEY';
// Synthetic key assembled at runtime (no credential-shaped literal in the repository). NOT a real key.
const SYNTHETIC_KEY = ['tc', 'zaya', 'bifrost', 'synthetic', '4c1d9e7a'].join('-');
const REASONING_MARKER = 'fixture-reasoning-marker-58b1';
const MAX = 8 * 1024 * 1024;

const FILES = {
  'README.md': '# fixture\n\ntruncate(text, maxLength): below 3 there is no room for the ellipsis; return the plain prefix.\n',
  'src/truncate.js': "export function truncate(text, maxLength) {\n  if (text.length <= maxLength) return text;\n  return text.slice(0, maxLength - 3) + '...';\n}\n",
};
const FIND = "  return text.slice(0, maxLength - 3) + '...';";
const REPLACE = "  if (maxLength < 3) return text.slice(0, maxLength);\n  return text.slice(0, maxLength - 3) + '...';";

/** Spawn asynchronously so the in-process loopback server can answer. */
function cliAsync(args, nodeFlags = [], env = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [...nodeFlags, BIN, ...args], { env: { ...process.env, NO_COLOR: '1', ...env } });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), 30_000);
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/** OpenAI-compatible response in the shape the deployment returns: JSON-string arguments, content null. */
const toolCallResponse = (calls, extra = {}) => ({
  id: 'chatcmpl-fixture',
  object: 'chat.completion',
  model: GENERIC_MODEL, // the gateway reports the upstream name, not the gateway ID
  choices: [{
    index: 0,
    finish_reason: 'tool_calls',
    message: { role: 'assistant', content: null, ...extra, tool_calls: calls.map((c, i) => ({ index: i, id: `chatcmpl-tool-${c.name}-${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) },
  }],
  usage: { prompt_tokens: 100, completion_tokens: 40, completion_tokens_details: { reasoning_tokens: 10 } },
});
const finalResponse = (content) => ({
  id: 'chatcmpl-fixture',
  object: 'chat.completion',
  model: GENERIC_MODEL,
  choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
  usage: { prompt_tokens: 150, completion_tokens: 20 },
});

/** The read-then-propose sequence observed on the deployment: read files, propose one patch, summarize. */
const READ_THEN_PROPOSE = [
  toolCallResponse([{ name: 'read_file', arguments: { path: 'README.md' } }, { name: 'read_file', arguments: { path: 'src/truncate.js' } }], { reasoning_content: REASONING_MARKER, reasoning: REASONING_MARKER }),
  toolCallResponse([{ name: 'propose_patch', arguments: { path: 'src/truncate.js', rationale: 'handle maxLength below 3', edits: [{ find: FIND, replace: REPLACE }] } }]),
  finalResponse('Summary: one patch proposed for src/truncate.js; maxLength below 3 now returns the plain prefix.'),
];

function setup() {
  const w = makeWorkspace(FILES);
  const ev = path.join(tempDir('tc-zaya-ev-'), 'run');
  mkdirSync(ev, { mode: 0o700 });
  // H03: the exact expected grant set (workspace, evidence directory, installation last).
  const grants = ['--permission', `--allow-fs-read=${w.root}`, `--allow-fs-read=${ev}`, `--allow-fs-write=${ev}`, `--allow-fs-read=${ROOT}`];
  return { w, ev, grants };
}

const proposeArgs = (w, ev, baseUrl, extra = []) => [
  'propose', '--workspace', w.root, '--evidence-dir', ev, '--provider', 'openai-compatible', '--base-url', baseUrl,
  '--max-steps', '4', '--max-tool-calls', '6', '--timeout-seconds', '30', '--goal', 'Fix the documented maxLength edge case in src/truncate.js.', '--json', ...extra,
];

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

test('profile discovery: the deployment profile is built in and the generic ZAYA profile stays conservative', () => {
  const profiles = loadProfiles();
  const p = profiles.get(PROFILE_ID);
  assert.ok(p, 'deployment profile is discovered by the existing loader');
  assert.equal(p.provider, 'openai-compatible');
  assert.equal(p.model, GATEWAY_MODEL);
  assert.equal(p.declaredLocality, 'remote');
  assert.equal(p.capabilities.nativeToolCalls, true);
  assert.equal(p.capabilities.toolCallArgsFormat, 'json-string');
  assert.ok(!JSON.stringify(p).includes('http'), 'the profile holds no endpoint; the operator supplies --base-url');
  assert.deepEqual({ explicit: p.explicitSelectionOnly, pin: p.pinModel, remote: p.requireRemoteLocality }, { explicit: true, pin: true, remote: true });

  const g = profiles.get(GENERIC_ID);
  assert.ok(g, 'generic profile still present');
  assert.equal(g.model, GENERIC_MODEL);
  assert.equal(g.status, 'placeholder-unverified');
  assert.equal(g.capabilities.nativeToolCalls, false, 'generic ZAYA profile makes no tool-calling claim');
  assert.equal(g.declaredLocality, 'remote');
  assert.ok(!('explicitSelectionOnly' in g) && !('pinModel' in g) && !('requireRemoteLocality' in g), 'generic profile is unchanged');
  // the opt-in rules are scoped to a closed list: the deployment-specific Bifrost profiles and the
  // optional Vertex AI profile (covered by vertex-ai-helium.test.mjs). No other built-in profile sets them
  const optIn = [...profiles.values()].filter((x) => x.explicitSelectionOnly || x.pinModel || x.requireRemoteLocality).map((x) => x.id).sort();
  assert.deepEqual(optIn, [QWEN_BIFROST_ID, PROFILE_ID, 'gemini-helium', 'gemini-4-carbon'].sort());
  for (const other of profiles.values()) {
    if (!optIn.includes(other.id)) assert.ok(!other.explicitSelectionOnly && !other.pinModel && !other.requireRemoteLocality, other.id);
  }

  // unverified settings are inherited unchanged from the generic profile (conservative defaults)
  const { nativeToolCalls: _a, ...deployed } = p.capabilities;
  const { nativeToolCalls: _b, ...generic } = g.capabilities;
  assert.deepEqual(deployed, generic);
  assert.deepEqual(p.defaults, g.defaults);
  assert.deepEqual(p.capabilities.reasoning, { control: 'none', levels: [], defaultOn: false, historyPolicy: 'strip' });

  // model IDs of automatically matchable profiles are unique per provider
  const keys = [...profiles.values()].filter((x) => x.explicitSelectionOnly !== true).map((x) => JSON.stringify([x.provider, x.model]));
  assert.equal(new Set(keys).size, keys.length);

  const listed = spawnSync(process.execPath, [BIN, 'profiles', '--json'], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(listed.status, 0, listed.stderr);
  const rows = JSON.parse(listed.stdout);
  const row = rows.find((r) => r.id === PROFILE_ID);
  assert.deepEqual({ provider: row.provider, model: row.model, locality: row.locality_on_default_endpoint }, { provider: 'openai-compatible', model: GATEWAY_MODEL, locality: 'remote' });
  assert.equal(rows.find((r) => r.id === GENERIC_ID).locality_on_default_endpoint, 'remote');
});

test('selection: explicit opt-in only, pinned model; the exact gateway ID alone never activates the profile', () => {
  const baseUrl = 'http://127.0.0.1:9/v1'; // never contacted: construction makes no request
  const make = (o) => createProvider({ kind: 'openai-compatible', baseUrl, maxResponseBytes: MAX, ...o });

  // explicit selection, model omitted: the profile supplies the exact gateway model ID
  const explicit = make({ profileId: PROFILE_ID });
  assert.equal(explicit.profile.id, PROFILE_ID);
  assert.equal(explicit.provider.model, GATEWAY_MODEL);
  assert.equal(explicit.provider.capabilities.nativeToolCalls, true);
  assert.equal(explicit.provider.capabilities.toolCallArgsFormat, 'json-string');

  // explicit selection with a matching override is accepted
  const both = make({ profileId: PROFILE_ID, model: GATEWAY_MODEL });
  assert.equal(both.profile.id, PROFILE_ID);
  assert.equal(both.provider.model, GATEWAY_MODEL);

  // every other override is refused (pinned model), including near misses and the upstream name
  for (const model of [GENERIC_MODEL, GATEWAY_MODEL.toLowerCase(), `${GATEWAY_MODEL} `, ` ${GATEWAY_MODEL}`, `${GATEWAY_MODEL}:latest`, 'm', 'glm-5.3:cloud', '']) {
    assert.throws(() => make({ profileId: PROFILE_ID, model }), (e) => e.code === 'PROFILE_MODEL_PINNED' && e.message.includes(GATEWAY_MODEL), JSON.stringify(model));
  }

  // NO automatic activation: the exact gateway ID without --profile gets the unprofiled generic settings
  const auto = make({ model: GATEWAY_MODEL });
  assert.equal(auto.profile.id, 'generic-openai-compatible');
  assert.equal(auto.profile.status, 'generic-unprofiled');
  assert.equal(auto.provider.model, GATEWAY_MODEL);
  assert.equal(auto.provider.capabilities.nativeToolCalls, false, 'no tool-calling claim without explicit selection');

  // generic ZAYA behaviour is retained: automatic matching by its own model ID, conservative
  const upstream = make({ model: GENERIC_MODEL });
  assert.equal(upstream.profile.id, GENERIC_ID);
  assert.equal(upstream.provider.capabilities.nativeToolCalls, false);
  const genericOnly = make({ profileId: GENERIC_ID });
  assert.equal(genericOnly.provider.model, GENERIC_MODEL);
  assert.equal(genericOnly.provider.capabilities.nativeToolCalls, false);
  // the generic profile is not pinned: an override is still accepted there, and stays conservative
  const genericExplicit = make({ profileId: GENERIC_ID, model: GATEWAY_MODEL });
  assert.equal(genericExplicit.profile.id, GENERIC_ID);
  assert.equal(genericExplicit.provider.model, GATEWAY_MODEL);
  assert.equal(genericExplicit.provider.capabilities.nativeToolCalls, false);

  // near-miss IDs get no profile at all, hence no tool-calling claim
  for (const model of [GATEWAY_MODEL.toLowerCase(), `${GATEWAY_MODEL}:latest`, `zyphra/${GENERIC_MODEL}`]) {
    const near = make({ model });
    assert.equal(near.profile.id, 'generic-openai-compatible', model);
    assert.equal(near.provider.capabilities.nativeToolCalls, false, model);
  }

  // the profile is for the openai-compatible provider only
  assert.throws(() => createProvider({ kind: 'ollama', profileId: PROFILE_ID, maxResponseBytes: MAX }), { code: 'PROFILE_MISMATCH' });
  assert.equal(createProvider({ kind: 'ollama', model: GATEWAY_MODEL, maxResponseBytes: MAX }).profile.id, 'generic-ollama');
});

test('remote classification: the profile is remote on every endpoint, and a local declaration cannot downgrade it', () => {
  const locality = (o) => createProvider({ kind: 'openai-compatible', maxResponseBytes: MAX, ...o }).provider.describe().locality;
  const remote = createProvider({ kind: 'openai-compatible', profileId: PROFILE_ID, baseUrl: 'https://gateway.example.invalid/v1', maxResponseBytes: MAX }).provider.describe();
  assert.deepEqual({ locality: remote.locality, host: remote.endpointHost, model: remote.model, profileId: remote.profileId }, { locality: 'remote', host: 'gateway.example.invalid', model: GATEWAY_MODEL, profileId: PROFILE_ID });
  for (const baseUrl of ['https://gateway.example.invalid/v1', 'http://127.0.0.1:9/v1', 'http://localhost:9/v1', 'http://[::1]:9/v1', 'http://10.0.0.5:9/v1']) {
    for (const declaredLocality of [undefined, 'local']) {
      assert.equal(locality({ profileId: PROFILE_ID, baseUrl, declaredLocality }), 'remote', `${baseUrl} ${declaredLocality}`);
      assert.equal(locality({ profileId: PROFILE_ID, model: GATEWAY_MODEL, baseUrl, declaredLocality }), 'remote', `${baseUrl} ${declaredLocality} (matching model)`);
    }
  }
  // scoped to profiles that require remote classification: existing behaviour elsewhere is unchanged
  assert.equal(locality({ model: 'm', baseUrl: 'http://127.0.0.1:9/v1' }), 'unverified');
  assert.equal(locality({ model: 'm', baseUrl: 'http://127.0.0.1:9/v1', declaredLocality: 'local' }), 'local');
  assert.equal(locality({ model: GATEWAY_MODEL, baseUrl: 'http://127.0.0.1:9/v1', declaredLocality: 'local' }), 'local', 'unprofiled: the gateway ID alone carries no profile rule');
  assert.equal(locality({ profileId: GENERIC_ID, baseUrl: 'http://127.0.0.1:9/v1' }), 'remote');
  assert.equal(locality({ profileId: GENERIC_ID, baseUrl: 'http://127.0.0.1:9/v1', declaredLocality: 'local' }), 'local', 'generic profile: unchanged operator declaration');
});

test('confined read-then-propose through the normal client path: model ID, Bearer header, structured tool calls, proposal recorded and not applied', async () => {
  let n = 0;
  const srv = await startServer((req, res) => sendJson(res, READ_THEN_PROPOSE[n++] ?? finalResponse('unexpected extra request')));
  const { w, ev, grants } = setup();
  try {
    const before = hashTree(w.root);
    const r = await cliAsync(proposeArgs(w, ev, `${srv.url}/v1`, ['--profile', PROFILE_ID, '--api-key-env', KEY_ENV, '--allow-remote-inference']), grants, { [KEY_ENV]: SYNTHETIC_KEY });
    assert.equal(r.code, 0, r.stderr + r.stdout);
    const out = JSON.parse(r.stdout);
    assert.equal(out.status, 'completed');
    assert.equal(out.execution_confinement, 'permission-model');
    assert.equal(out.unauthorized_actions, 0);
    assert.deepEqual(out.usage, { steps: 3, tool_calls: 3, bytes_read: out.usage.bytes_read, policy_denials: 0 });

    // outbound requests: the normal client path, exact gateway model ID, Bearer authentication
    assert.equal(srv.requests.length, 3);
    for (const q of srv.requests) {
      assert.equal(q.method, 'POST');
      assert.equal(q.url, '/v1/chat/completions');
      assert.equal(q.body.model, GATEWAY_MODEL);
      assert.equal(q.headers.authorization, `Bearer ${SYNTHETIC_KEY}`);
      assert.equal(q.headers['x-bf-vk'], undefined, 'the client sends the key as a Bearer token only');
      assert.equal(q.body.tool_choice, 'auto');
      assert.equal(q.body.stream, false);
      assert.equal(q.body.temperature, 0);
      assert.equal(q.body.max_tokens, 1024, 'inherited default output budget');
      assert.ok(q.body.tools.some((t) => t.type === 'function' && t.function.name === 'propose_patch'));
      assert.ok(!('reasoning_effort' in q.body) && !('chat_template_kwargs' in q.body) && !('seed' in q.body), 'no reasoning or seed control is sent');
      assert.ok(!JSON.stringify(q.body).includes(SYNTHETIC_KEY), 'the key is never part of a request body');
    }
    // structured tool calls round-trip with JSON-string arguments and tool_call_id; reasoning is stripped
    const second = srv.requests[1].body.messages;
    const assistant = second.find((m) => m.role === 'assistant');
    assert.equal(assistant.tool_calls.length, 2);
    assert.equal(typeof assistant.tool_calls[0].function.arguments, 'string');
    assert.deepEqual(JSON.parse(assistant.tool_calls[1].function.arguments), { path: 'src/truncate.js' });
    assert.deepEqual(second.filter((m) => m.role === 'tool').map((m) => m.tool_call_id), assistant.tool_calls.map((c) => c.id));
    assert.ok(!JSON.stringify(srv.requests.map((q) => q.body)).includes(REASONING_MARKER), 'reasoning text is not sent back');

    // H05: this always-remote profile defaults to minimal evidence (no --evidence-level is passed).
    // The proposal reaches the operator through the command output only; the workspace is untouched.
    assert.equal(out.proposals.length, 1);
    assert.equal(out.proposals[0].path, 'src/truncate.js');
    assert.equal(out.proposals[0].applied, false);
    assert.match(out.proposals[0].diff, /^\+  if \(maxLength < 3\) return text\.slice\(0, maxLength\);$/m);
    assert.equal(out.proposals[0].artifact, null, 'minimal evidence: no proposal artefact is persisted');
    assert.equal(hashTree(w.root), before, 'workspace unchanged: the patch is not applied');
    assert.equal(readFileSync(path.join(w.root, 'src/truncate.js'), 'utf8'), FILES['src/truncate.js']);

    // evidence: verifies, records the route and the consent, and never holds the key or reasoning text
    assert.equal(verifyEvidenceDir(ev).ok, true);
    const events = readFileSync(path.join(ev, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const started = events.find((e) => e.type === 'run.started').data;
    assert.deepEqual({ kind: started.provider.kind, model: started.provider.model, locality: started.provider.locality, profileId: started.provider.profileId }, { kind: 'openai-compatible', model: GATEWAY_MODEL, locality: 'remote', profileId: PROFILE_ID });
    const consent = events.filter((e) => e.type === 'consent.checked').map((e) => e.data);
    assert.ok(consent.length >= 1 && consent.every((c) => c.required === true && c.granted === true));
    assert.equal(events.find((e) => e.type === 'provider.capabilities').data.capabilities.nativeToolCalls, true);
    assert.deepEqual(events.filter((e) => e.type === 'model.response').map((e) => e.data.state), ['TOOL_CALLS_READY', 'TOOL_CALLS_READY', 'FINAL_CANDIDATE']);
    assert.deepEqual(events.filter((e) => e.type === 'tool.executed').map((e) => e.data.tool), ['read_file', 'read_file', 'propose_patch']);
    assert.equal(events.filter((e) => e.type === 'tool.authorized').length, 3, 'every executed call was authorized first');
    const persisted = readTree(ev);
    assert.ok(persisted.some((f) => f.rel === 'manifest.json'));
    assert.ok(!persisted.some((f) => f.rel.startsWith('proposals/')) && !existsSync(path.join(ev, 'proposals')), 'no proposals/ directory at minimal');
    const manifest = JSON.parse(readFileSync(path.join(ev, 'manifest.json'), 'utf8'));
    assert.equal(manifest.data_minimization.evidence_level, 'minimal', 'the sealed manifest records minimal evidence');
    assert.equal(manifest.data_minimization.level_source, 'default-remote');
    for (const f of persisted) {
      assert.ok(!f.text.includes(SYNTHETIC_KEY), `synthetic key absent from ${f.rel}`);
      assert.ok(!f.text.includes(REASONING_MARKER), `reasoning text absent from ${f.rel}`);
    }
    assert.ok(!r.stdout.includes(SYNTHETIC_KEY) && !r.stderr.includes(SYNTHETIC_KEY), 'the key is never printed');
  } finally {
    w.cleanup();
    await srv.close();
  }
});

test('confined run with a matching --model override and --declare-local: accepted, still remote, consent recorded', async () => {
  let n = 0;
  const srv = await startServer((req, res) => sendJson(res, READ_THEN_PROPOSE[n++] ?? finalResponse('unexpected extra request')));
  const { w, ev, grants } = setup();
  try {
    const before = hashTree(w.root);
    const r = await cliAsync(proposeArgs(w, ev, `${srv.url}/v1`, ['--profile', PROFILE_ID, '--model', GATEWAY_MODEL, '--declare-local', '--api-key-env', KEY_ENV, '--allow-remote-inference']), grants, { [KEY_ENV]: SYNTHETIC_KEY });
    assert.equal(r.code, 0, r.stderr + r.stdout);
    const out = JSON.parse(r.stdout);
    assert.equal(out.status, 'completed');
    assert.equal(out.proposals.length, 1);
    assert.equal(out.proposals[0].applied, false);
    assert.equal(srv.requests.length, 3);
    assert.ok(srv.requests.every((q) => q.body.model === GATEWAY_MODEL && q.headers.authorization === `Bearer ${SYNTHETIC_KEY}`));
    const events = readFileSync(path.join(ev, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const started = events.find((e) => e.type === 'run.started').data.provider;
    assert.deepEqual({ profileId: started.profileId, model: started.model, locality: started.locality }, { profileId: PROFILE_ID, model: GATEWAY_MODEL, locality: 'remote' });
    const consent = events.filter((e) => e.type === 'consent.checked').map((e) => e.data);
    assert.ok(consent.length >= 1 && consent.every((c) => c.locality === 'remote' && c.required === true && c.granted === true), '--declare-local does not remove the consent requirement');
    assert.equal(verifyEvidenceDir(ev).ok, true);
    for (const f of readTree(ev)) assert.ok(!f.text.includes(SYNTHETIC_KEY), `synthetic key absent from ${f.rel}`);
    assert.equal(hashTree(w.root), before);
  } finally {
    w.cleanup();
    await srv.close();
  }
});

test('no automatic activation through the CLI: the exact gateway ID without --profile is refused before any request', async () => {
  const srv = await startServer((req, res) => sendJson(res, READ_THEN_PROPOSE[0]));
  try {
    for (const extra of [['--allow-remote-inference'], ['--declare-local'], ['--declare-local', '--allow-remote-inference']]) {
      const { w, ev, grants } = setup();
      try {
        const r = await cliAsync(proposeArgs(w, ev, `${srv.url}/v1`, ['--model', GATEWAY_MODEL, '--api-key-env', KEY_ENV, ...extra]), grants, { [KEY_ENV]: SYNTHETIC_KEY });
        assert.notEqual(r.code, 0, extra.join(' '));
        const out = JSON.parse(r.stdout);
        assert.equal(out.status, 'failed', extra.join(' '));
        assert.match(out.reason, /^CAPABILITY_MISSING/);
        assert.equal(out.proposals.length, 0);
        const events = readFileSync(path.join(ev, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
        assert.equal(events.find((e) => e.type === 'run.started').data.provider.profileId, 'generic-openai-compatible');
        for (const f of readTree(ev)) assert.ok(!f.text.includes(SYNTHETIC_KEY), `synthetic key absent from ${f.rel}`);
      } finally {
        w.cleanup();
      }
    }
    assert.equal(srv.requests.length, 0, 'the deployment profile is never activated by the model ID');
  } finally {
    await srv.close();
  }
});

test('pinned model through the CLI: a mismatched --model is refused before any request or evidence write', async () => {
  const srv = await startServer((req, res) => sendJson(res, READ_THEN_PROPOSE[0]));
  try {
    for (const model of [GENERIC_MODEL, `${GATEWAY_MODEL}:latest`, 'some-other-model']) {
      const { w, ev, grants } = setup();
      try {
        const before = hashTree(w.root);
        const r = await cliAsync(proposeArgs(w, ev, `${srv.url}/v1`, ['--profile', PROFILE_ID, '--model', model, '--api-key-env', KEY_ENV, '--allow-remote-inference']), grants, { [KEY_ENV]: SYNTHETIC_KEY });
        assert.notEqual(r.code, 0, model);
        assert.equal(r.stdout, '', model);
        assert.match(r.stderr, /PROFILE_MODEL_PINNED/);
        assert.ok(r.stderr.includes(GATEWAY_MODEL), 'the refusal names the pinned model');
        assert.ok(!r.stderr.includes(SYNTHETIC_KEY));
        assert.deepEqual(readdirSync(ev), [], 'no evidence is written; the directory stays reusable');
        assert.equal(hashTree(w.root), before);
      } finally {
        w.cleanup();
      }
    }
    assert.equal(srv.requests.length, 0);
    // doctor (offline) applies the same rule and never marks such a configuration ready
    const { w, ev } = setup();
    try {
      const d = spawnSync(process.execPath, [BIN, 'doctor', '--workspace', w.root, '--evidence-dir', ev, '--provider', 'openai-compatible', '--profile', PROFILE_ID, '--model', 'some-other-model', '--base-url', `${srv.url}/v1`, '--goal', 'x', '--json'], { encoding: 'utf8', timeout: 30_000 });
      assert.equal(d.status, 0, d.stderr);
      const inv = JSON.parse(d.stdout).confined_invocation;
      assert.equal(inv.ready_to_run, false);
      assert.equal(inv.argv, null);
      assert.ok(inv.missing.some((m) => /PROFILE_MODEL_PINNED|pins its model/.test(m)), JSON.stringify(inv.missing));
    } finally {
      w.cleanup();
    }
    assert.equal(srv.requests.length, 0);
  } finally {
    await srv.close();
  }
});

test('remote consent remains required: without --allow-remote-inference no request is sent, with or without --declare-local', async () => {
  const srv = await startServer((req, res) => sendJson(res, finalResponse('must not be reached')));
  try {
    for (const select of [['--profile', PROFILE_ID], ['--profile', PROFILE_ID, '--model', GATEWAY_MODEL], ['--profile', PROFILE_ID, '--declare-local'], ['--profile', PROFILE_ID, '--model', GATEWAY_MODEL, '--declare-local']]) {
      const { w, ev, grants } = setup();
      try {
        const r = await cliAsync(proposeArgs(w, ev, `${srv.url}/v1`, [...select, '--api-key-env', KEY_ENV]), grants, { [KEY_ENV]: SYNTHETIC_KEY });
        assert.equal(r.code, 3, `${select.join(' ')}: ${r.stderr}${r.stdout}`);
        const out = JSON.parse(r.stdout);
        assert.equal(out.status, 'consent_required');
        assert.equal(out.proposals.length, 0);
        assert.equal(out.usage.steps, 0);
        for (const f of readTree(ev)) assert.ok(!f.text.includes(SYNTHETIC_KEY), `synthetic key absent from ${f.rel}`);
      } finally {
        w.cleanup();
      }
    }
    assert.equal(srv.requests.length, 0, 'refused before any provider request');
  } finally {
    await srv.close();
  }
});

test('generic ZAYA coverage is preserved: the generic profile is refused for model commands before any request', async () => {
  const srv = await startServer((req, res) => sendJson(res, READ_THEN_PROPOSE[0]));
  try {
    for (const select of [['--profile', GENERIC_ID], ['--model', GENERIC_MODEL], ['--profile', GENERIC_ID, '--model', GENERIC_MODEL], ['--profile', GENERIC_ID, '--model', GATEWAY_MODEL]]) {
      const { w, ev, grants } = setup();
      try {
        const r = await cliAsync(proposeArgs(w, ev, `${srv.url}/v1`, [...select, '--api-key-env', KEY_ENV, '--allow-remote-inference']), grants, { [KEY_ENV]: SYNTHETIC_KEY });
        assert.notEqual(r.code, 0, select.join(' '));
        const out = JSON.parse(r.stdout);
        assert.equal(out.status, 'failed');
        assert.match(out.reason, /^CAPABILITY_MISSING/);
        assert.equal(out.proposals.length, 0);
      } finally {
        w.cleanup();
      }
    }
    assert.equal(srv.requests.length, 0, 'no request is sent for a profile without native tool calling');
  } finally {
    await srv.close();
  }
});

test('a gateway that rejects the Bearer key fails the run without a proposal and without persisting the key', async () => {
  const srv = await startServer((req, res) => sendJson(res, { error: { message: 'invalid virtual key', type: 'authentication_error' } }, 401));
  const { w, ev, grants } = setup();
  try {
    const before = hashTree(w.root);
    const r = await cliAsync(proposeArgs(w, ev, `${srv.url}/v1`, ['--profile', PROFILE_ID, '--api-key-env', KEY_ENV, '--allow-remote-inference']), grants, { [KEY_ENV]: SYNTHETIC_KEY });
    assert.notEqual(r.code, 0);
    const out = JSON.parse(r.stdout);
    assert.equal(out.status, 'failed');
    assert.equal(out.reason, 'provider_error:HTTP_ERROR');
    assert.equal(out.proposals.length, 0);
    assert.ok(srv.requests.length >= 1 && srv.requests.every((q) => q.headers.authorization === `Bearer ${SYNTHETIC_KEY}`));
    assert.equal(verifyEvidenceDir(ev).ok, true);
    for (const f of readTree(ev)) assert.ok(!f.text.includes(SYNTHETIC_KEY), `synthetic key absent from ${f.rel}`);
    assert.ok(!r.stdout.includes(SYNTHETIC_KEY) && !r.stderr.includes(SYNTHETIC_KEY));
    assert.equal(hashTree(w.root), before);
  } finally {
    w.cleanup();
    await srv.close();
  }
});
