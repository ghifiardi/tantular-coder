// Gemini 4 Carbon on the vertex-ai provider. OFFLINE: request bodies only, nothing is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createProvider } from '../../src/providers/registry.mjs';
import { vertexEndpoint } from '../../src/providers/vertex-ai.mjs';

test('the Carbon profile never sends MINIMAL, which the model refuses', () => {
  const { provider } = createProvider({ kind: 'vertex-ai', profileId: 'gemini-4-carbon', maxResponseBytes: 1e6, vertexProject: 'tc-synthetic-project', accessTokenEnv: 'TC_CARBON_TEST_TOKEN' });
  const level = (mode) => /** @type {any} */ (provider).buildBody({ system: 's', messages: [{ role: 'user', content: 'x' }], reasoning: { mode }, limits: { maxOutputTokens: 1024 } }).generationConfig.thinkingConfig.thinkingLevel;
  assert.equal(level('off'), 'LOW');
  assert.equal(level('on'), 'MEDIUM');
  assert.equal(provider.describe().locality, 'remote');
  assert.match(vertexEndpoint({ project: 'tc-synthetic-project', location: 'global', model: 'gemini-4-carbon' }).path, /models\/gemini-4-carbon:generateContent$/);
});
