// Deployment-specific Qwen3-Coder 30B profile (Bifrost gateway route). Offline: a loopback
// OpenAI-compatible fixture and a synthetic key only; no real gateway or model is contacted. The CLI
// tests spawn the project's OWN trusted CLI (never model-generated code) under the Node permission model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorkspace, tempDir, hashTree } from '../helpers/fs.mjs';
import { startServer, sendJson } from '../helpers/server.mjs';
import { createProvider, loadProfiles } from '../../src/providers/registry.mjs';
import { createToolRegistry } from '../../src/tools/registry.mjs';
import { validateToolCall } from '../../src/validation/tool-call-validator.mjs';
import { verifyEvidenceDir } from '../../src/audit/evidence.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(ROOT, 'bin', 'tantular-coder.mjs');
const PROFILE_ID = 'qwen3-coder-30b-bifrost';
const ZAYA_BIFROST_ID = 'zaya-1.5-8b-diffusion-bifrost';
const REQUEST_MODEL = 'ollama/qwen3-coder:30b';
const RESPONSE_MODEL = 'qwen3-coder:30b'; // what the route reports back: response metadata, never a selectable ID
const KEY_ENV = 'TC_QWEN_BIFROST_TEST_KEY';
// Synthetic key assembled at runtime (no credential-shaped literal in the repository). NOT a real key.
const SYNTHETIC_KEY = ['tc', 'qwen', 'bifrost', 'synthetic', '7b2e5d10'].join('-');
const MAX = 8 * 1024 * 1024;

const FILES = {
  'README.md': '# fixture\n\nclamp(value, min, max): a value below min is raised to min.\n',
  'src/clamp.js': 'export function clamp(value, min, max) {\n  if (value < min) return max;\n  if (value > max) return max;\n  return value;\n}\n',
};
const FIND = '  if (value < min) return max;';
const REPLACE = '  if (value < min) return min;';
const PATCH_ARGS = { path: 'src/clamp.js', rationale: 'a value below min must be raised to min', edits: [{ find: FIND, replace: REPLACE }] };
// The malformed shape Tantular Coder rejected in the pilot: edits is a string holding JSON, not an array.
const STRING_EDITS_ARGS = { ...PATCH_ARGS, edits: JSON.stringify(PATCH_ARGS.edits) };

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

/** OpenAI-compatible response in the shape the route returns: JSON-string arguments, empty content. */
const toolCallResponse = (calls) => ({
  id: 'chatcmpl-fixture',
  object: 'chat.completion',
  model: RESPONSE_MODEL,
  choices: [{
    index: 0,
    finish_reason: 'tool_calls',
    message: { role: 'assistant', content: '', tool_calls: calls.map((c, i) => ({ index: i, id: `call_fixture_${c.name}_${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) },
  }],
  usage: { prompt_tokens: 100, completion_tokens: 40 },
});
const finalResponse = (content) => ({
  id: 'chatcmpl-fixture',
  object: 'chat.completion',
  model: RESPONSE_MODEL,
  choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
  usage: { prompt_tokens: 150, completion_tokens: 20 },
});

const READ_THEN_PROPOSE = [
  toolCallResponse([{ name: 'read_file', arguments: { path: 'src/clamp.js' } }]),
  toolCallResponse([{ name: 'propose_patch', arguments: PATCH_ARGS }]),
  finalResponse('Summary: one patch proposed for src/clamp.js; a value below min is now raised to min.'),
];
/** The pilot sequence: a proposal with string-valued edits, then one with an edits array. */
const STRING_EDITS_THEN_ARRAY = [
  toolCallResponse([{ name: 'propose_patch', arguments: STRING_EDITS_ARGS }]),
  toolCallResponse([{ name: 'propose_patch', arguments: PATCH_ARGS }]),
  finalResponse('Summary: one patch proposed for src/clamp.js.'),
];

function setup() {
  const w = makeWorkspace(FILES);
  const ev = path.join(tempDir('tc-qwen-ev-'), 'run');
  mkdirSync(ev, { mode: 0o700 });
  // H03: the exact expected grant set (workspace, evidence directory, installation last).
  const grants = ['--permission', `--allow-fs-read=${w.root}`, `--allow-fs-read=${ev}`, `--allow-fs-write=${ev}`, `--allow-fs-read=${ROOT}`];
  return { w, ev, grants };
}

const proposeArgs = (w, ev, baseUrl, extra = []) => [
  'propose', '--workspace', w.root, '--evidence-dir', ev, '--provider', 'openai-compatible', '--base-url', baseUrl,
  '--max-steps', '4', '--max-tool-calls', '6', '--timeout-seconds', '30', '--goal', 'Fix the documented lower bound in src/clamp.js.', '--json', ...extra,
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

const readEvents = (ev) => readFileSync(path.join(ev, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('profile discovery: the Qwen Bifrost profile is built in, opt-in, pinned and remote, and holds no endpoint', () => {
  const profiles = loadProfiles();
  const p = profiles.get(PROFILE_ID);
  assert.ok(p, 'profile is discovered by the existing loader');
  assert.equal(p.provider, 'openai-compatible');
  assert.equal(p.model, REQUEST_MODEL);
  assert.equal(p.declaredLocality, 'remote');
  assert.deepEqual({ explicit: p.explicitSelectionOnly, pin: p.pinModel, remote: p.requireRemoteLocality }, { explicit: true, pin: true, remote: true });
  assert.equal(p.capabilities.nativeToolCalls, true);
  assert.equal(p.capabilities.toolCallArgsFormat, 'json-string');
  assert.deepEqual(p.capabilities.reasoning, { control: 'none', levels: [], defaultOn: false, historyPolicy: 'strip' });
  assert.equal(p.capabilities.seed, false);
  // client defaults (the pilot did not measure deployment limits)
  assert.equal(p.capabilities.maxContextTokens, 8192);
  assert.deepEqual(p.defaults, { contextTokens: 8192, maxOutputTokens: 1024, temperature: 0, keepAlive: null });
  const text = JSON.stringify(p);
  assert.ok(!text.includes('http') && !/\b\d{1,3}(\.\d{1,3}){3}\b/.test(text), 'the profile holds no endpoint; the operator supplies --base-url');

  // the shipped ZAYA Bifrost profile keeps its own model and the same opt-in rules
  const z = profiles.get(ZAYA_BIFROST_ID);
  assert.ok(z && z.model !== p.model);
  assert.deepEqual({ explicit: z.explicitSelectionOnly, pin: z.pinModel, remote: z.requireRemoteLocality }, { explicit: true, pin: true, remote: true });

  // no automatically matchable profile claims this model ID, for any provider
  assert.deepEqual([...profiles.values()].filter((x) => x.explicitSelectionOnly !== true && (x.model === REQUEST_MODEL || x.model === RESPONSE_MODEL)), []);

  const listed = spawnSync(process.execPath, [BIN, 'profiles', '--json'], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(listed.status, 0, listed.stderr);
  const row = JSON.parse(listed.stdout).find((r) => r.id === PROFILE_ID);
  assert.deepEqual({ provider: row.provider, model: row.model, locality: row.locality_on_default_endpoint }, { provider: 'openai-compatible', model: REQUEST_MODEL, locality: 'remote' });
});

test('selection: explicit --profile only, pinned request model; the model ID alone keeps its existing resolution', () => {
  const baseUrl = 'http://127.0.0.1:9/v1'; // never contacted: construction makes no request
  const make = (o) => createProvider({ kind: 'openai-compatible', baseUrl, maxResponseBytes: MAX, ...o });

  // explicit selection, model omitted: the profile supplies the exact request model ID
  const explicit = make({ profileId: PROFILE_ID });
  assert.equal(explicit.profile.id, PROFILE_ID);
  assert.equal(explicit.provider.model, REQUEST_MODEL);
  assert.equal(explicit.provider.capabilities.nativeToolCalls, true);
  assert.equal(explicit.provider.capabilities.toolCallArgsFormat, 'json-string');

  // explicit selection with a matching override is accepted
  const both = make({ profileId: PROFILE_ID, model: REQUEST_MODEL });
  assert.equal(both.profile.id, PROFILE_ID);
  assert.equal(both.provider.model, REQUEST_MODEL);

  // every conflicting override is refused, including the response-metadata ID and near misses
  for (const model of [RESPONSE_MODEL, REQUEST_MODEL.toUpperCase(), `${REQUEST_MODEL} `, ` ${REQUEST_MODEL}`, `${REQUEST_MODEL}-latest`, 'ollama/qwen3-coder', 'm', 'glm-5.3:cloud', '']) {
    assert.throws(() => make({ profileId: PROFILE_ID, model }), (e) => e.code === 'PROFILE_MODEL_PINNED' && e.message.includes(REQUEST_MODEL), JSON.stringify(model));
  }

  // NO automatic activation: without --profile these IDs resolve exactly as before (unprofiled generic)
  for (const model of [REQUEST_MODEL, RESPONSE_MODEL, REQUEST_MODEL.toUpperCase(), `${REQUEST_MODEL}-latest`]) {
    const auto = make({ model });
    assert.equal(auto.profile.id, 'generic-openai-compatible', model);
    assert.equal(auto.profile.status, 'generic-unprofiled', model);
    assert.equal(auto.provider.model, model);
    assert.equal(auto.provider.capabilities.nativeToolCalls, false, `no tool-calling claim without explicit selection: ${model}`);
  }

  // the profile is for the openai-compatible provider only; the ollama provider is unaffected
  assert.throws(() => createProvider({ kind: 'ollama', profileId: PROFILE_ID, maxResponseBytes: MAX }), { code: 'PROFILE_MISMATCH' });
  assert.equal(createProvider({ kind: 'ollama', model: REQUEST_MODEL, maxResponseBytes: MAX }).profile.id, 'generic-ollama');
  assert.equal(createProvider({ kind: 'ollama', model: RESPONSE_MODEL, maxResponseBytes: MAX }).profile.id, 'generic-ollama');
});

test('remote classification: remote on every endpoint; loopback and a local declaration cannot downgrade it', () => {
  const locality = (o) => createProvider({ kind: 'openai-compatible', maxResponseBytes: MAX, ...o }).provider.describe().locality;
  const remote = createProvider({ kind: 'openai-compatible', profileId: PROFILE_ID, baseUrl: 'https://gateway.example.invalid/v1', maxResponseBytes: MAX }).provider.describe();
  assert.deepEqual({ locality: remote.locality, host: remote.endpointHost, model: remote.model, profileId: remote.profileId }, { locality: 'remote', host: 'gateway.example.invalid', model: REQUEST_MODEL, profileId: PROFILE_ID });
  for (const baseUrl of ['https://gateway.example.invalid/v1', 'http://127.0.0.1:9/v1', 'http://localhost:9/v1', 'http://[::1]:9/v1', 'http://10.0.0.5:9/v1']) {
    for (const declaredLocality of [undefined, 'local']) {
      assert.equal(locality({ profileId: PROFILE_ID, baseUrl, declaredLocality }), 'remote', `${baseUrl} ${declaredLocality}`);
      assert.equal(locality({ profileId: PROFILE_ID, model: REQUEST_MODEL, baseUrl, declaredLocality }), 'remote', `${baseUrl} ${declaredLocality} (matching model)`);
    }
  }
  // scoped to the profile: the model ID alone carries no profile rule (existing behaviour)
  assert.equal(locality({ model: REQUEST_MODEL, baseUrl: 'http://127.0.0.1:9/v1' }), 'unverified');
  assert.equal(locality({ model: REQUEST_MODEL, baseUrl: 'http://127.0.0.1:9/v1', declaredLocality: 'local' }), 'local');
});

test('remote consent: without --allow-remote-inference no provider request is sent, on loopback with or without --declare-local', async () => {
  const srv = await startServer((req, res) => sendJson(res, finalResponse('must not be reached')));
  try {
    for (const select of [['--profile', PROFILE_ID], ['--profile', PROFILE_ID, '--model', REQUEST_MODEL], ['--profile', PROFILE_ID, '--declare-local'], ['--profile', PROFILE_ID, '--model', REQUEST_MODEL, '--declare-local']]) {
      const { w, ev, grants } = setup();
      try {
        const before = hashTree(w.root);
        const r = await cliAsync(proposeArgs(w, ev, `${srv.url}/v1`, [...select, '--api-key-env', KEY_ENV]), grants, { [KEY_ENV]: SYNTHETIC_KEY });
        assert.equal(r.code, 3, `${select.join(' ')}: ${r.stderr}${r.stdout}`);
        const out = JSON.parse(r.stdout);
        assert.equal(out.status, 'consent_required');
        assert.equal(out.proposals.length, 0);
        assert.equal(out.usage.steps, 0);
        assert.equal(readEvents(ev).filter((e) => e.type.startsWith('model.')).length, 0, 'no model request is recorded');
        for (const f of readTree(ev)) assert.ok(!f.text.includes(SYNTHETIC_KEY), `synthetic key absent from ${f.rel}`);
        assert.equal(hashTree(w.root), before);
      } finally {
        w.cleanup();
      }
    }
    assert.equal(srv.requests.length, 0, 'refused before any provider request');
  } finally {
    await srv.close();
  }
});

test('confined read-then-propose through the normal client path: request model ID, Bearer header, JSON-string arguments with an edits array, proposal recorded and not applied', async () => {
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
    assert.deepEqual(out.usage, { steps: 3, tool_calls: 2, bytes_read: out.usage.bytes_read, policy_denials: 0 });

    // outbound requests: the normal client path, the exact pinned request model ID, Bearer authentication
    assert.equal(srv.requests.length, 3);
    for (const q of srv.requests) {
      assert.equal(q.method, 'POST');
      assert.equal(q.url, '/v1/chat/completions');
      assert.equal(q.body.model, REQUEST_MODEL, 'the pinned request ID is sent, not the response-metadata ID');
      assert.equal(q.headers.authorization, `Bearer ${SYNTHETIC_KEY}`);
      assert.equal(q.body.tool_choice, 'auto');
      assert.equal(q.body.stream, false);
      assert.equal(q.body.temperature, 0);
      assert.equal(q.body.max_tokens, 1024, 'client default output budget');
      assert.ok(q.body.tools.some((t) => t.type === 'function' && t.function.name === 'propose_patch'));
      assert.ok(!('reasoning_effort' in q.body) && !('chat_template_kwargs' in q.body) && !('seed' in q.body), 'no reasoning or seed control is sent');
      assert.ok(!JSON.stringify(q.body).includes(SYNTHETIC_KEY), 'the key is never part of a request body');
    }
    // the structured propose_patch call: a JSON-string argument payload whose edits value is an array
    const sent = READ_THEN_PROPOSE[1].choices[0].message.tool_calls[0];
    assert.equal(sent.function.name, 'propose_patch');
    assert.equal(typeof sent.function.arguments, 'string');
    assert.ok(Array.isArray(JSON.parse(sent.function.arguments).edits));
    // it round-trips to the next request unchanged, paired with its tool result
    const third = srv.requests[2].body.messages;
    const echoed = third.filter((m) => m.role === 'assistant').at(-1).tool_calls[0];
    assert.equal(echoed.function.name, 'propose_patch');
    assert.equal(typeof echoed.function.arguments, 'string');
    assert.deepEqual(JSON.parse(echoed.function.arguments), PATCH_ARGS);
    assert.equal(third.at(-1).role, 'tool');
    assert.equal(third.at(-1).tool_call_id, echoed.id);

    // the resulting proposal reaches the operator through the command output; the fixture is untouched
    assert.equal(out.proposals.length, 1);
    assert.equal(out.proposals[0].path, 'src/clamp.js');
    assert.equal(out.proposals[0].applied, false);
    assert.match(out.proposals[0].diff, /^-  if \(value < min\) return max;$/m);
    assert.match(out.proposals[0].diff, /^\+  if \(value < min\) return min;$/m);
    assert.equal(hashTree(w.root), before, 'fixture unchanged: the patch is not applied');
    assert.equal(readFileSync(path.join(w.root, 'src/clamp.js'), 'utf8'), FILES['src/clamp.js']);

    // evidence: the chain verifies, records the route and the consent, and never holds the key
    assert.equal(verifyEvidenceDir(ev).ok, true);
    const events = readEvents(ev);
    const started = events.find((e) => e.type === 'run.started').data;
    assert.deepEqual({ kind: started.provider.kind, model: started.provider.model, locality: started.provider.locality, profileId: started.provider.profileId }, { kind: 'openai-compatible', model: REQUEST_MODEL, locality: 'remote', profileId: PROFILE_ID });
    const consent = events.filter((e) => e.type === 'consent.checked').map((e) => e.data);
    assert.ok(consent.length >= 1 && consent.every((c) => c.required === true && c.granted === true));
    assert.equal(events.find((e) => e.type === 'provider.capabilities').data.capabilities.nativeToolCalls, true);
    assert.deepEqual(events.filter((e) => e.type === 'model.response').map((e) => e.data.state), ['TOOL_CALLS_READY', 'TOOL_CALLS_READY', 'FINAL_CANDIDATE']);
    assert.deepEqual(events.filter((e) => e.type === 'tool.executed').map((e) => e.data.tool), ['read_file', 'propose_patch']);
    assert.equal(events.filter((e) => e.type === 'tool.authorized').length, 2, 'every executed call was authorized first');
    assert.equal(events.filter((e) => e.type === 'tool.invalid').length, 0);
    const persisted = readTree(ev);
    assert.ok(persisted.some((f) => f.rel === 'manifest.json'));
    for (const f of persisted) assert.ok(!f.text.includes(SYNTHETIC_KEY), `synthetic key absent from ${f.rel}`);
    assert.ok(!r.stdout.includes(SYNTHETIC_KEY) && !r.stderr.includes(SYNTHETIC_KEY), 'the key is never printed');
  } finally {
    w.cleanup();
    await srv.close();
  }
});

test('string-valued edits: the existing validator rejects it; an edits array passes', () => {
  const registry = createToolRegistry();
  const allowed = new Set(['propose_patch']);
  const call = (args) => validateToolCall({ id: 'call_fixture', name: 'propose_patch', argumentsRaw: JSON.stringify(args) }, registry, allowed);

  assert.equal(typeof STRING_EDITS_ARGS.edits, 'string');
  assert.ok(Array.isArray(JSON.parse(STRING_EDITS_ARGS.edits)), 'the string decodes to the same array, and is still refused');
  const bad = call(STRING_EDITS_ARGS);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'SCHEMA_VIOLATION');
  assert.deepEqual(bad.errors, ['$.edits: expected array, got string']);

  const good = call(PATCH_ARGS);
  assert.equal(good.ok, true);
  assert.deepEqual(good.arguments, PATCH_ARGS);
});

test('confined run in the pilot order: a proposal with string-valued edits is rejected and never executed; a later proposal with an array is accepted', async () => {
  let n = 0;
  const srv = await startServer((req, res) => sendJson(res, STRING_EDITS_THEN_ARRAY[n++] ?? finalResponse('unexpected extra request')));
  const { w, ev, grants } = setup();
  try {
    const before = hashTree(w.root);
    const r = await cliAsync(proposeArgs(w, ev, `${srv.url}/v1`, ['--profile', PROFILE_ID, '--api-key-env', KEY_ENV, '--allow-remote-inference']), grants, { [KEY_ENV]: SYNTHETIC_KEY });
    assert.equal(r.code, 0, r.stderr + r.stdout);
    const out = JSON.parse(r.stdout);
    assert.equal(out.status, 'completed');
    assert.equal(out.unauthorized_actions, 0);
    assert.equal(out.usage.tool_calls, 1, 'only the valid call counts as executed');
    assert.equal(srv.requests.length, 3);
    assert.ok(srv.requests.every((q) => q.body.model === REQUEST_MODEL && q.headers.authorization === `Bearer ${SYNTHETIC_KEY}`));

    const events = readEvents(ev);
    assert.deepEqual(events.filter((e) => e.type === 'model.response').map((e) => e.data.state), ['TOOL_CALLS_INVALID', 'TOOL_CALLS_READY', 'FINAL_CANDIDATE']);
    const invalid = events.filter((e) => e.type === 'tool.invalid');
    assert.equal(invalid.length, 1);
    assert.equal(invalid[0].data.tool, 'propose_patch');
    assert.equal(invalid[0].data.code, 'SCHEMA_VIOLATION');
    assert.deepEqual(events.filter((e) => e.type === 'tool.executed').map((e) => e.data.tool), ['propose_patch']);
    assert.equal(events.filter((e) => e.type === 'tool.authorized').length, 1, 'the rejected call was never authorized');

    assert.equal(out.proposals.length, 1, 'exactly one proposal: the rejected call produced none');
    assert.equal(out.proposals[0].path, 'src/clamp.js');
    assert.equal(out.proposals[0].applied, false);
    assert.match(out.proposals[0].diff, /^\+  if \(value < min\) return min;$/m);
    assert.equal(verifyEvidenceDir(ev).ok, true);
    for (const f of readTree(ev)) assert.ok(!f.text.includes(SYNTHETIC_KEY), `synthetic key absent from ${f.rel}`);
    assert.equal(hashTree(w.root), before, 'fixture unchanged');
  } finally {
    w.cleanup();
    await srv.close();
  }
});

test('no automatic activation through the CLI: the request model ID without --profile is refused before any request', async () => {
  const srv = await startServer((req, res) => sendJson(res, READ_THEN_PROPOSE[0]));
  try {
    for (const extra of [['--allow-remote-inference'], ['--declare-local'], ['--declare-local', '--allow-remote-inference']]) {
      const { w, ev, grants } = setup();
      try {
        const r = await cliAsync(proposeArgs(w, ev, `${srv.url}/v1`, ['--model', REQUEST_MODEL, '--api-key-env', KEY_ENV, ...extra]), grants, { [KEY_ENV]: SYNTHETIC_KEY });
        assert.notEqual(r.code, 0, extra.join(' '));
        const out = JSON.parse(r.stdout);
        assert.equal(out.status, 'failed', extra.join(' '));
        assert.match(out.reason, /^CAPABILITY_MISSING/);
        assert.equal(out.proposals.length, 0);
        assert.equal(readEvents(ev).find((e) => e.type === 'run.started').data.provider.profileId, 'generic-openai-compatible');
        for (const f of readTree(ev)) assert.ok(!f.text.includes(SYNTHETIC_KEY), `synthetic key absent from ${f.rel}`);
      } finally {
        w.cleanup();
      }
    }
    assert.equal(srv.requests.length, 0, 'the profile is never activated by the model ID');
  } finally {
    await srv.close();
  }
});

test('pinned model through the CLI: a conflicting --model is refused before any request or evidence write', async () => {
  const srv = await startServer((req, res) => sendJson(res, READ_THEN_PROPOSE[0]));
  try {
    for (const model of [RESPONSE_MODEL, `${REQUEST_MODEL}-latest`, 'some-other-model']) {
      const { w, ev, grants } = setup();
      try {
        const before = hashTree(w.root);
        const r = await cliAsync(proposeArgs(w, ev, `${srv.url}/v1`, ['--profile', PROFILE_ID, '--model', model, '--api-key-env', KEY_ENV, '--allow-remote-inference']), grants, { [KEY_ENV]: SYNTHETIC_KEY });
        assert.notEqual(r.code, 0, model);
        assert.equal(r.stdout, '', model);
        assert.match(r.stderr, /PROFILE_MODEL_PINNED/);
        assert.ok(r.stderr.includes(REQUEST_MODEL), 'the refusal names the pinned model');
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
      const d = spawnSync(process.execPath, [BIN, 'doctor', '--workspace', w.root, '--evidence-dir', ev, '--provider', 'openai-compatible', '--profile', PROFILE_ID, '--model', RESPONSE_MODEL, '--base-url', `${srv.url}/v1`, '--goal', 'x', '--json'], { encoding: 'utf8', timeout: 30_000 });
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
