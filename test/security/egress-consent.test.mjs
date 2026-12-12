// Security regressions: remote provider authorization, cloud-backed models, network destinations.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyEndpoint, determineLocality, EgressGuard } from '../../src/security/egress.mjs';
import { ConsentLedger } from '../../src/security/consent.mjs';
import { createClock } from '../../src/core/clock.mjs';

const clock = createClock({ fixedIso: '2026-01-01T00:00:00.000Z' });

test('endpoint classification: loopback, private, remote; dangerous destinations refused', () => {
  assert.equal(classifyEndpoint('http://127.0.0.1:11434').scope, 'loopback');
  assert.equal(classifyEndpoint('http://localhost:11434').scope, 'loopback');
  assert.equal(classifyEndpoint('http://[::1]:8000').scope, 'loopback');
  assert.equal(classifyEndpoint('http://2130706433:11434').scope, 'loopback'); // decimal form normalised by URL
  assert.equal(classifyEndpoint('http://192.168.1.20:8000').scope, 'private');
  assert.equal(classifyEndpoint('http://gpu.internal:8000').scope, 'private');
  assert.equal(classifyEndpoint('https://api.example.com/v1').scope, 'remote');
  for (const [u, rule] of [
    ['http://169.254.169.254/latest/meta-data', 'endpoint-link-local'],
    ['http://0.0.0.0:11434', 'endpoint-unspecified'],
    ['file:///etc/passwd', 'endpoint-scheme'],
    ['http://user:pass@127.0.0.1:11434', 'endpoint-credentials'],
    ['not a url', 'endpoint-invalid'],
  ]) {
    assert.throws(() => classifyEndpoint(u), { rule }, u);
  }
});

test('glm-5.3:cloud and qwen3.5:cloud are remote even on a localhost Ollama endpoint', () => {
  for (const model of ['glm-5.3:cloud', 'qwen3.5:cloud']) {
    const l = determineLocality({ kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model });
    assert.equal(l.locality, 'remote', model);
    assert.match(l.reason, /cloud-backed/);
  }
});

test('capability-detected cloud backing makes a model remote', () => {
  const l = determineLocality({ kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'innocent-name:latest', capabilities: { cloudBacked: true } });
  assert.equal(l.locality, 'remote');
});

test('local Ollama models on loopback are local; non-loopback is remote', () => {
  assert.equal(determineLocality({ kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen3.5:9b' }).locality, 'local');
  assert.equal(determineLocality({ kind: 'ollama', baseUrl: 'http://10.0.0.5:11434', model: 'qwen3.5:9b' }).locality, 'remote');
});

test('OpenAI-compatible on loopback is unverified unless declared local by configuration', () => {
  assert.equal(determineLocality({ kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8000/v1', model: 'm' }).locality, 'unverified');
  assert.equal(determineLocality({ kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:8000/v1', model: 'm', declaredLocality: 'local' }).locality, 'local');
  assert.equal(determineLocality({ kind: 'openai-compatible', baseUrl: 'https://gpu.example.com/v1', model: 'm', declaredLocality: 'local' }).locality, 'remote');
});

test('non-local inference requires explicit consent scoped to endpoint and model', () => {
  const ledger = new ConsentLedger(clock);
  const d = { kind: 'ollama', model: 'glm-5.3:cloud', endpointHost: '127.0.0.1:11434', locality: 'remote', localityReason: 'cloud', profileId: 'x' };
  assert.throws(() => ledger.requireInferenceAuthorized(/** @type {any} */ (d)), { code: 'CONSENT_REQUIRED' });
  ledger.grant('remote-inference', { endpointHost: '127.0.0.1:11434', model: 'qwen3.5:cloud' }, 'cli:--allow-remote-inference');
  assert.throws(() => ledger.requireInferenceAuthorized(/** @type {any} */ (d)), { code: 'CONSENT_REQUIRED' }, 'consent for another model must not apply');
  ledger.grant('remote-inference', { endpointHost: '127.0.0.1:11434', model: 'glm-5.3:cloud' }, 'cli:--allow-remote-inference');
  assert.deepEqual(ledger.requireInferenceAuthorized(/** @type {any} */ (d)), { required: true, granted: true });
  assert.deepEqual(ledger.requireInferenceAuthorized(/** @type {any} */ ({ ...d, locality: 'local' })), { required: false });
});

test('consent cannot be granted from model or repository sources', () => {
  const ledger = new ConsentLedger(clock);
  assert.throws(() => ledger.grant('remote-inference', {}, 'model:assistant'), { code: 'CONSENT_REQUIRED' });
  assert.throws(() => ledger.grant('remote-inference', {}, 'repo:README.md'), { code: 'CONSENT_REQUIRED' });
});

test('egress guard only allows explicitly authorized origins', () => {
  const g = new EgressGuard(['http://127.0.0.1:11434']);
  g.check('http://127.0.0.1:11434/api/chat');
  assert.throws(() => g.check('http://127.0.0.1:11435/api/chat'), { code: 'EGRESS_DENIED' });
  assert.throws(() => g.check('https://ollama.com/api/chat'), { code: 'EGRESS_DENIED' });
  assert.throws(() => g.check('http://169.254.169.254/'), { code: 'EGRESS_DENIED' });
});
