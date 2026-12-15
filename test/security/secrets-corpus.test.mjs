// Phase 1B H04: expanded secret protection, measured on a deterministic synthetic corpus.
// No real credential is used: every credential-shaped value is generated at test time
// (test/helpers/secrets-corpus.mjs). Thresholds below are PROPOSED and pending owner ratification.
import test from 'node:test';
import assert from 'node:assert/strict';
import { redactSecrets, redactDeep, shannonEntropy } from '../../src/security/redaction/redact.mjs';
import { SECRET_PATTERNS, ENCODED_PATTERNS } from '../../src/security/redaction/patterns.mjs';
import { deniedPathRule } from '../../src/security/redaction/path-denylist.mjs';
import { buildCorpus, makeCorpus, baselineRedact, baselineComparisonCases } from '../helpers/secrets-corpus.mjs';
import { CANARY } from '../helpers/fs.mjs';

/** Samples per category. */
const N = 40;
/** PROPOSED: recall on every covered known-format category (plan: 100 %). */
const REQUIRED_RECALL = 1;
/** PROPOSED: false positives on the benign corpus with default options. */
const MAX_DEFAULT_FALSE_POSITIVES = 0;
/** PROPOSED: time bound for redacting one 1 MiB input (realistic or adversarial), in ms. */
const MAX_MS_PER_MIB = 2000;
/** Opt-in entropy rule: minimum recall on its own categories (a sanity floor, not a guarantee). */
const MIN_ENTROPY_RECALL = 0.9;
/** Benign categories the opt-in entropy rule is KNOWN to flag (base64 data and public keys). */
const ENTROPY_KNOWN_FALSE_POSITIVE_CATEGORIES = ['base64-benign-text', 'base64-random-bytes', 'stripe-publishable-key'];

const corpus = buildCorpus(N);

/** @param {{ text: string, secrets: string[] }[]} samples @param {{ entropy?: boolean }} [opts] */
function recall(samples, opts) {
  const missed = samples.filter((x) => {
    const out = redactSecrets(x.text, opts).text;
    return x.secrets.some((s) => out.includes(s));
  });
  return { detected: samples.length - missed.length, total: samples.length, missed };
}

test('H04 corpus: generation is deterministic and holds no fixed credential literal', () => {
  assert.deepEqual(buildCorpus(5), buildCorpus(5));
  assert.notDeepEqual(buildCorpus(5, 1), buildCorpus(5, 2));
  const c = makeCorpus();
  assert.ok(Object.keys(c.positive).length >= 30);
  assert.ok(Object.keys(c.negative).length >= 20);
});

test('H04 recall: every covered known-format category meets the proposed threshold (default options)', (t) => {
  const rows = [];
  for (const [cat, samples] of Object.entries(corpus.positive)) {
    const r = recall(samples);
    rows.push(`${cat} ${r.detected}/${r.total}`);
    assert.ok(r.detected / r.total >= REQUIRED_RECALL, `${cat}: recall ${r.detected}/${r.total}; first miss: ${JSON.stringify(r.missed[0]?.text.slice(0, 120))}`);
  }
  t.diagnostic(`recall by category: ${rows.join('; ')}`);
});

test('H04 false positives: the benign corpus is returned unchanged with default options', (t) => {
  let total = 0;
  let fp = 0;
  for (const [cat, samples] of Object.entries(corpus.negative)) {
    const flagged = samples.filter((s) => redactSecrets(s).text !== s);
    total += samples.length;
    fp += flagged.length;
    assert.ok(flagged.length <= MAX_DEFAULT_FALSE_POSITIVES, `${cat}: ${flagged.length}/${samples.length}: ${JSON.stringify(redactSecrets(flagged[0] ?? '').text.slice(0, 120))}`);
  }
  t.diagnostic(`default false positives: ${fp}/${total}`);
});

test('H04 entropy: off by default; opt-in detection is limited to assignments and its benign effect is measured', (t) => {
  // off by default: neutral-key high-entropy values pass unchanged
  for (const [cat, samples] of Object.entries(corpus.entropyOnly)) {
    assert.equal(recall(samples).detected, 0, `${cat}: the entropy rule must be opt-in`);
  }
  const rows = [];
  for (const [cat, samples] of Object.entries(corpus.entropyOnly)) {
    const r = recall(samples, { entropy: true });
    rows.push(`${cat} ${r.detected}/${r.total}`);
    assert.ok(r.detected / r.total >= MIN_ENTROPY_RECALL, `${cat}: ${r.detected}/${r.total}`);
  }
  const fpRows = [];
  for (const [cat, samples] of Object.entries(corpus.negative)) {
    const flagged = samples.filter((s) => redactSecrets(s, { entropy: true }).text !== s).length;
    if (flagged) fpRows.push(`${cat} ${flagged}/${samples.length}`);
    if (!ENTROPY_KNOWN_FALSE_POSITIVE_CATEGORIES.includes(cat)) assert.equal(flagged, 0, `${cat}: unexpected entropy false positive`);
  }
  t.diagnostic(`entropy recall: ${rows.join('; ')}; entropy false positives: ${fpRows.join('; ') || 'none'}`);
  // assignment contexts only: the same high-entropy value outside an assignment is not redacted
  const v = corpus.entropyOnly['high-entropy-assignment'][0].secrets[0];
  assert.equal(redactSecrets(`the value ${v} appears in prose`, { entropy: true }).text, `the value ${v} appears in prose`);
  // hashes and paths under assignment keys are not secrets
  for (const s of [`digest = ${'ab12'.repeat(16)}`, 'integrity: "sha512-Zm9vYmFyYmF6cXV4cXV1eGNvcmdlZ3JhdWx0Z2FycGx5d2FsZG8"', 'path=/usr/local/lib/node_modules/pkg9/dist/index.js']) {
    assert.equal(redactSecrets(s, { entropy: true }).text, s, s);
  }
  assert.ok(shannonEntropy('aaaa') === 0 && Math.abs(shannonEntropy('abcd') - 2) < 1e-9);
  // redactDeep passes the option through
  assert.match(JSON.stringify(redactDeep({ a: [`signingMaterial=${v}`] }, { entropy: true })), /entropy-assignment/);
});

test('H04 encoded copies: base64 and hex copies of known formats are redacted; benign encodings are not', () => {
  const k = ['AK', 'IA'].join('') + 'Q'.repeat(4) + '7'.repeat(12);
  for (const enc of [Buffer.from(k).toString('base64'), Buffer.from(`id ${k}`).toString('base64url'), Buffer.from(k).toString('hex'), Buffer.from(k).toString('hex').toUpperCase()]) {
    const r = redactSecrets(`blob: ${enc} end`);
    assert.ok(!r.text.includes(enc), enc);
    assert.match(r.text, /\[REDACTED:encoded-(base64|hex)\]/);
  }
  for (const benign of [Buffer.from('a harmless configuration note, nothing else').toString('base64'), 'f'.repeat(64), Buffer.from('plain text only').toString('hex')]) {
    assert.equal(redactSecrets(`x ${benign} y`).text, `x ${benign} y`);
  }
  assert.deepEqual(ENCODED_PATTERNS.map((p) => p.id), ['encoded-base64', 'encoded-hex']);
});

test('H04 regression: existing canaries and redaction behaviour are preserved', () => {
  const input = [`aws=${CANARY.aws}`, `token ${CANARY.github}`, `password: "${CANARY.generic}"`, `{"api_key": "${CANARY.generic}"}`].join('\n');
  const r = redactSecrets(input);
  for (const s of Object.values(CANARY)) assert.ok(!r.text.includes(s), s);
  assert.equal(redactSecrets('postgres://user:hunter2hunter2@db:5432/a').text, 'postgres://[REDACTED:url-credentials]db:5432/a');
  // outputs below are identical to the accepted (pre-H04) redaction
  assert.equal(redactSecrets('Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345').text, 'Authorization: [REDACTED:generic-assignment]');
  // a dotted or hyphenated key run still matches from its start, as before
  assert.equal(redactSecrets('db.password = hunter2hunter2').text, 'db.password = [REDACTED:generic-assignment]');
  assert.equal(redactSecrets('-https://u:p4ssw0rd@h').text, '-https://[REDACTED:url-credentials]h');
  assert.equal(redactSecrets('x-eyJabcdefghij.eyJabcdefghij.abcdefghijkl').text, 'x-[REDACTED:jwt]');
  // the redaction marker itself is never re-redacted
  const once = redactSecrets(input).text;
  assert.equal(redactSecrets(once).text, once);
});

test('H04 baseline comparison: every secret the accepted (pre-H04) rules removed is still removed', (t) => {
  const cases = baselineComparisonCases();
  const byName = {};
  for (const c of cases) {
    // each generated case must be one the accepted rules covered; otherwise it proves nothing
    assert.ok(!baselineRedact(c.text).includes(c.secret), `${c.name}: not covered by the accepted rules`);
    const out = redactSecrets(c.text).text;
    assert.ok(!out.includes(c.secret), `${c.name}: H04 left a secret the accepted rules removed: ${JSON.stringify(c.text.slice(0, 160))}`);
    byName[c.name] = (byName[c.name] ?? 0) + 1;
  }
  t.diagnostic(`baseline comparison: ${Object.entries(byName).map(([k, v]) => `${k} ${v}/${v}`).join('; ')}`);
  // the positive corpus too: nothing the accepted rules removed survives H04
  for (const [cat, samples] of Object.entries(corpus.positive)) {
    for (const x of samples) {
      const base = baselineRedact(x.text);
      const out = redactSecrets(x.text).text;
      for (const s of x.secrets) assert.ok(base.includes(s) || !out.includes(s), `${cat}: regression on ${JSON.stringify(x.text.slice(0, 120))}`);
    }
  }
});

test('H04 performance: redacting 1 MiB stays within the proposed bound, for realistic and adversarial inputs', (t) => {
  const MIB = 1 << 20;
  const fill = (/** @type {string} */ unit) => unit.repeat(Math.ceil(MIB / unit.length)).slice(0, MIB);
  const realistic = fill(
    [...Object.values(corpus.positive).flat().map((x) => x.text), ...Object.values(corpus.negative).flat()].join('\n') + '\n',
  );
  const inputs = {
    realistic,
    'key-run-dashes': fill('a-'),
    'key-run-dots': fill('a.'),
    'jwt-starts': fill('-eyJ'),
    'pem-begin-without-end': fill(['-----BEGIN', 'RSA PRIVATE KEY-----\n'].join(' ')),
    'keyword-runs': fill('password-'),
    'pgpass-like': fill('a:1:b:c:'),
    'hex-run': fill('0123456789abcdef'),
    'base64-run': fill('QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo'),
    'base64-short-runs': fill('QUJDREVGR0hJSktMTU5PUFFS '),
    'scheme-runs': fill('a.b'),
    'url-starts': fill('a.b://u:'),
    'url-user-runs': fill('https://' + 'u'.repeat(64) + ':'),
    'key-then-whitespace': fill('password' + ' '.repeat(60)),
    'jwt-many-eyj-in-run': fill('-eyJ'.repeat(4000) + 'abcdefgh.eyJabcdefgh.abcdefgh '),
    prose: fill('The quick brown fox jumps over the lazy dog. '),
  };
  const rows = [];
  for (const [name, text] of Object.entries(inputs)) {
    for (const opts of [{}, { entropy: true }]) {
      const t0 = performance.now();
      redactSecrets(text, opts);
      const ms = performance.now() - t0;
      rows.push(`${name}${opts.entropy ? '+entropy' : ''} ${ms.toFixed(0)}ms`);
      assert.ok(ms < MAX_MS_PER_MIB, `${name}${opts.entropy ? ' (entropy)' : ''}: ${ms.toFixed(0)} ms for 1 MiB`);
    }
  }
  t.diagnostic(`1 MiB redaction: ${rows.join('; ')}`);
});

test('H04 patterns: every rule has a unique, stable id and every pre-H04 rule is kept', () => {
  const ids = SECRET_PATTERNS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ['private-key-block', 'aws-access-key-id', 'github-token', 'slack-token', 'anthropic-key', 'openai-style-key', 'google-api-key', 'jwt', 'bearer-token', 'url-credentials', 'generic-assignment']) {
    assert.ok(ids.includes(id), `pre-H04 rule kept: ${id}`);
  }
  for (const p of SECRET_PATTERNS) assert.ok(p.re.global, p.id);
});

test('H04 path denial: credential files are denied; look-alike source files are not', () => {
  const denied = [
    '.pgpass', 'db/pgpass.conf', '.my.cnf', '.s3cfg', '.boto', '.dockercfg', '.vault-token', '.terraformrc',
    'terraform.rc', 'home/.terraform.d/credentials.tfrc.json', 'application_default_credentials.json',
    'config/credentials.yml.enc', 'wallet.dat', 'kubeconfig', 'prod.kubeconfig', 'id_ed25519_sk', 'id_ecdsa_sk.pub',
    'service-account.json', 'deploy/service_account_prod.json', 'Login.Keychain-DB', 'x.keychain',
    // pre-H04 entries still denied
    '.env', '.npmrc', '.git-credentials', 'id_rsa', 'certs/server.pem', 'credentials.json',
  ];
  for (const p of denied) assert.ok(deniedPathRule(p), `expected denial for ${p}`);
  for (const p of ['src/pgpass.js', 'src/serviceAccount.ts', 'docs/kubeconfig-guide.md', 'src/keychain.ts', 'src/env.js', 'docs/secrets-handling.md', 'README.md']) {
    assert.equal(deniedPathRule(p), null, `unexpected denial for ${p}`);
  }
});
