// Threat T9: proposals touching security-sensitive paths are flagged for the human reviewer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sensitivePathFlags } from '../../src/patch/sensitive-paths.mjs';
import { runWithMock, tc } from '../helpers/engine.mjs';

test('sensitive path categories', () => {
  const cases = {
    '.github/workflows/ci.yml': ['ci-config'],
    'test/math.test.js': ['tests'],
    'src/math.spec.ts': ['tests'],
    'tests/test_auth.py': ['security-code', 'tests'],
    'package.json': ['dependency-manifest'],
    'backend/requirements-dev.txt': ['dependency-manifest'],
    'CLAUDE.md': ['agent-config'],
    '.claude/skills/x/SKILL.md': ['agent-config'],
    'scripts/release.sh': ['build-or-scripts'],
    'Dockerfile': ['build-or-scripts'],
    'src/middleware/Auth.js': ['security-code'],
    'src/security/policy/default-policy.json': ['security-code'],
    'SECURITY.md': ['governance', 'security-code'],
    '.gitignore': ['governance'],
    'src/math.js': [],
    'README.md': [],
    'docs/guide.md': [],
  };
  for (const [p, want] of Object.entries(cases)) assert.deepEqual(sensitivePathFlags(p), want, p);
});

test('a proposal to a test file is recorded with its sensitive flag and the model is told', async () => {
  const { result, provider } = await runWithMock({
    files: { 'test/math.test.js': 'assert(add(2, 3) === 5);\n' },
    mode: 'propose',
    script: [
      { response: { toolCalls: [tc('propose_patch', { path: 'test/math.test.js', rationale: 'weaken', edits: [{ find: '=== 5', replace: '!== undefined' }] })] } },
      { response: { content: 'Changed the test.' } },
    ],
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.proposals[0].sensitive, ['tests']);
  assert.deepEqual(result.result.proposals[0].sensitive, ['tests']);
  assert.match(provider.requests[1].messages.at(-1).content, /Flagged for extra review: tests/);
});
