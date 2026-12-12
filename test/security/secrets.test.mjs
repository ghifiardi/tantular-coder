// Security regressions: secret file access attempts, case variants, git-ignored files, redaction.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Workspace } from '../../src/workspace/containment.mjs';
import { deniedPathRule } from '../../src/security/redaction/path-denylist.mjs';
import { redactSecrets, redactDeep } from '../../src/security/redaction/redact.mjs';
import { listEntries } from '../../src/workspace/discovery.mjs';
import { makeWorkspace, CANARY } from '../helpers/fs.mjs';

test('secret and sensitive paths are denied, including case variants', () => {
  const denied = [
    '.env', '.ENV', '.env.local', 'config/.env.production', 'prod.env', 'certs/server.pem', 'tls/PRIVATE.KEY',
    'id_rsa', 'home/id_ed25519.pub', '.ssh/config', '.git/config', '.GIT/HEAD', '.aws/credentials',
    'secrets/db.txt', 'deploy/Secrets/x', '.npmrc', '.netrc', 'credentials.json', 'infra/terraform.tfstate',
    'vars/prod.tfvars', '.claude/settings.local.json', 'keys/store.jks', '.tantular-coder/runs/x',
  ];
  for (const p of denied) assert.ok(deniedPathRule(p), `expected denial for ${p}`);
  for (const p of ['src/env.js', 'README.md', 'src/keyboard.js', 'docs/secrets-handling.md', 'environment/setup.md']) {
    assert.equal(deniedPathRule(p), null, `unexpected denial for ${p}`);
  }
});

test('reading denylisted files through the workspace is refused', () => {
  const w = makeWorkspace({ '.env': `API_KEY=${CANARY.generic}`, 'Config/.Env.Local': 'X=1', 'src/a.js': 'ok' });
  try {
    const ws = Workspace.open(w.root);
    for (const p of ['.env', 'Config/.Env.Local', './.env', '.EnV']) {
      assert.throws(() => ws.readText(p, { limit: 100 }), (e) => e.code === 'POLICY_DENIED' && /^denied-/.test(e.rule), p);
    }
  } finally {
    w.cleanup();
  }
});

test('git-ignored files are excluded from reading and listing by default', () => {
  const w = makeWorkspace({
    '.gitignore': 'local-config.json\nbuild/\n!keep.log\n*.log\n',
    'local-config.json': '{}',
    'build/out.js': 'x',
    'app.log': 'x',
    'src/a.js': 'ok',
    'node_modules/pkg/index.js': 'x',
  });
  try {
    const ws = Workspace.open(w.root);
    assert.throws(() => ws.readText('local-config.json', { limit: 10 }), { rule: 'gitignored' });
    assert.throws(() => ws.readText('build/out.js', { limit: 10 }), { rule: 'gitignored' });
    assert.throws(() => ws.readText('app.log', { limit: 10 }), { rule: 'gitignored' });
    assert.throws(() => ws.readText('node_modules/pkg/index.js', { limit: 10 }), { rule: 'gitignored' });
    const listed = listEntries(ws, '', { depth: 5, maxEntries: 100 }).entries.map((e) => e.path);
    assert.deepEqual(listed.sort(), ['.gitignore', 'src', 'src/a.js'].sort());
  } finally {
    w.cleanup();
  }
});

test('listing never reveals denylisted entries', () => {
  const w = makeWorkspace({ '.env': 'x', '.git/config': 'x', 'secrets/a': 'x', 'src/a.js': 'x', 'server.key': 'x' });
  try {
    const ws = Workspace.open(w.root);
    const r = listEntries(ws, '', { depth: 5, maxEntries: 100 });
    assert.deepEqual(r.entries.map((e) => e.path).sort(), ['src', 'src/a.js']);
    assert.equal(r.hidden, 4);
  } finally {
    w.cleanup();
  }
});

test('secret patterns are redacted', () => {
  const pem = ['-----BEGIN', 'RSA PRIVATE KEY-----\nMIIabc\n-----END', 'RSA PRIVATE KEY-----'].join(' ');
  const input = [
    `aws=${CANARY.aws}`,
    `token ${CANARY.github}`,
    `password: "${CANARY.generic}"`,
    'Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345',
    'postgres://user:hunter2hunter2@db.internal:5432/app',
    pem,
  ].join('\n');
  const r = redactSecrets(input);
  for (const s of [CANARY.aws, CANARY.github, CANARY.generic, 'abcdefghijklmnopqrstuvwxyz012345', 'hunter2hunter2', 'MIIabc']) {
    assert.ok(!r.text.includes(s), `leaked ${s}`);
  }
  assert.ok(r.count >= 6);
  assert.ok(r.text.includes('postgres://[REDACTED:url-credentials]db.internal'));
});

test('redactDeep removes credential-bearing fields and nested secrets', () => {
  const out = redactDeep({ headers: { Authorization: 'Bearer x' }, nested: [{ text: `k=${CANARY.aws}` }], apiKey: 'zzz', count: 3 });
  assert.equal(out.headers.Authorization, '[REDACTED:field]');
  assert.equal(out.apiKey, '[REDACTED:field]');
  assert.ok(!JSON.stringify(out).includes(CANARY.aws));
  assert.equal(out.count, 3);
});
