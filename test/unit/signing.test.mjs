// Phase 1B H06: local Ed25519 evidence signing, exercised through the CLI with synthetic keys.
// Offline: temporary directories only, no network, no live model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorkspace, tempDir, hashTree } from '../helpers/fs.mjs';
import { EvidenceLog, verifyEvidenceDir, SIGNATURE_FILE } from '../../src/audit/evidence.mjs';
import { isWithin, loadPublicKey, publicKeyFingerprint, signText } from '../../src/audit/signing.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(ROOT, 'bin', 'tantular-coder.mjs');

/**
 * Run the CLI with HOME set to a private temporary directory, so default key locations never touch
 * the real home directory.
 * @param {string[]} args @param {string} home
 */
function cli(args, home) {
  const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, HOME: home, NO_COLOR: '1' } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** A fresh fixture: home, workspace, key directory (0700). */
function fixture() {
  const base = tempDir('tc-h06-sign-');
  const home = path.join(base, 'home');
  mkdirSync(home, { mode: 0o700 });
  const keys = path.join(base, 'keys');
  mkdirSync(keys, { mode: 0o700 });
  const w = makeWorkspace({ 'src/a.js': 'export const findMe = 1;\n' });
  return { base, home, keys, w, cleanup: () => w.cleanup() };
}

/** Sealed, complete H06 evidence produced by the real CLI (search writes and seals evidence). */
function searchEvidence(/** @type {ReturnType<typeof fixture>} */ f, /** @type {string} */ name, extra = /** @type {string[]} */ ([])) {
  const ev = path.join(f.base, name);
  const r = cli(['search', '--workspace', f.w.root, '--query', 'findMe', '--evidence-dir', ev, ...extra], f.home);
  assert.equal(r.code, 0, r.stderr);
  return ev;
}

/** keygen into the fixture's key directory. */
function keygen(/** @type {ReturnType<typeof fixture>} */ f, name = 'signing.pem') {
  const file = path.join(f.keys, name);
  const r = cli(['keygen', '--private-key', file, '--json'], f.home);
  assert.equal(r.code, 0, r.stderr);
  return { file, pub: `${file}.pub`, out: r, report: JSON.parse(r.stdout) };
}

/** Every encoding of the private key that must never appear outside the key file. */
function secretForms(/** @type {string} */ keyFile) {
  const pem = readFileSync(keyFile, 'utf8');
  const body = pem.split('\n').filter((l) => l && !l.startsWith('-----'));
  const jwk = createPrivateKey(pem).export({ format: 'jwk' });
  const d = String(jwk.d);
  const raw = Buffer.from(d, 'base64url');
  return ['PRIVATE KEY', ...body, d, raw.toString('hex'), raw.toString('base64')];
}

/** @param {string[]} forms @param {string} text @param {string} where */
function assertNoSecret(forms, text, where) {
  for (const s of forms) assert.ok(!text.includes(s), `private key material found in ${where}`);
}

/** All files under a directory, as text. */
function treeText(/** @type {string} */ dir) {
  if (!existsSync(dir)) return '';
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(path.join(e.parentPath, e.name), 'utf8'))
    .join('\n');
}

test('keygen: Ed25519 key pair, private key mode 0600, fingerprint printed, key material never printed', () => {
  const f = fixture();
  try {
    const k = keygen(f);
    assert.equal(statSync(k.file).mode & 0o777, 0o600);
    assert.equal(statSync(k.pub).mode & 0o777, 0o644);
    assert.equal(k.report.private_key_mode, '0600');
    const pub = loadPublicKey(k.pub);
    assert.equal(pub.publicKey.asymmetricKeyType, 'ed25519');
    assert.equal(k.report.public_key_fingerprint, pub.fingerprint);
    assert.match(pub.fingerprint, /^sha256:[0-9a-f]{64}$/);
    assertNoSecret(secretForms(k.file), k.out.stdout + k.out.stderr, 'keygen output');
    // never overwritten
    const again = cli(['keygen', '--private-key', k.file], f.home);
    assert.equal(again.code, 3);
    assert.match(again.stderr, /signing-key-exists/);
    // default location: under ~/.tantular-coder/keys, outside the default evidence root
    const def = cli(['keygen', '--json'], f.home);
    assert.equal(def.code, 0, def.stderr);
    const rep = JSON.parse(def.stdout);
    assert.equal(rep.private_key_path, path.join(realpathSync(f.home), '.tantular-coder', 'keys', 'evidence-signing-ed25519.pem'));
    assert.equal(statSync(path.join(f.home, '.tantular-coder', 'keys')).mode & 0o777, 0o700);
  } finally {
    f.cleanup();
  }
});

test('keygen and sign-evidence refuse key locations inside evidence directories, repositories or the default evidence root', () => {
  const f = fixture();
  try {
    const ev = searchEvidence(f, 'ev');
    const repo = path.join(f.base, 'repo');
    mkdirSync(path.join(repo, '.git'), { recursive: true });
    for (const target of [path.join(ev, 'k.pem'), path.join(repo, 'k.pem'), path.join(repo, 'nested', 'k.pem'), path.join(f.home, '.tantular-coder', 'runs', 'k.pem')]) {
      const r = cli(['keygen', '--private-key', target], f.home);
      assert.equal(r.code, 3, target);
      assert.match(r.stderr, /signing-key-location/);
      assert.ok(!existsSync(target));
    }
    // an existing key moved into the evidence directory is refused for signing
    const k = keygen(f);
    const inside = path.join(ev, 'moved.pem');
    writeFileSync(inside, readFileSync(k.file), { mode: 0o600 });
    const s = cli(['sign-evidence', ev, '--private-key', inside], f.home);
    assert.equal(s.code, 3);
    assert.match(s.stderr, /signing-key-location/);
    assert.ok(!existsSync(path.join(ev, SIGNATURE_FILE)));
  } finally {
    f.cleanup();
  }
});

test('H06 R1: containment compares path components (a descendant named "..x" is inside; real outside paths are not)', () => {
  const root = path.join(path.sep, 'p', 'runs');
  assert.equal(isWithin(root, root), true, 'the same location');
  assert.equal(isWithin(root, path.join(root, '..cache', 'k.pem')), true, 'a descendant whose name begins with two dots');
  assert.equal(isWithin(root, path.join(root, '..', 'k.pem')), false, 'the parent');
  assert.equal(isWithin(root, path.join(path.sep, 'p', 'runs-archive', 'k.pem')), false, 'a sibling sharing a name prefix');
  assert.equal(isWithin(root, path.join(path.sep, 'q', 'k.pem')), false, 'elsewhere');
  const f = fixture();
  try {
    // through the CLI: a protected descendant of the default evidence root whose name begins with ".."
    const inside = path.join(f.home, '.tantular-coder', 'runs', '..cache', 'k.pem');
    const r = cli(['keygen', '--private-key', inside], f.home);
    assert.equal(r.code, 3, r.stdout);
    assert.match(r.stderr, /signing-key-location.*default evidence root/);
    assert.ok(!existsSync(inside), 'no key was created');
    // genuinely outside paths are accepted
    for (const outside of [path.join(f.home, '.tantular-coder', 'runs-archive', 'k.pem'), path.join(f.home, '..keys', 'k.pem')]) {
      const ok = cli(['keygen', '--private-key', outside], f.home);
      assert.equal(ok.code, 0, ok.stderr);
      assert.equal(statSync(outside).mode & 0o777, 0o600);
    }
  } finally {
    f.cleanup();
  }
});

const ROOT_SKIP = typeof process.getuid === 'function' && process.getuid() === 0 ? 'running as root: directory read permissions do not apply, so an inspection failure cannot be produced' : false;

test('H06 R1: an ancestor that cannot be inspected refuses the key location before any key is created or read', { skip: ROOT_SKIP }, () => {
  const f = fixture();
  const locked = path.join(f.base, 'locked');
  const keysUnder = path.join(f.base, 'keys-locked');
  try {
    const ev = searchEvidence(f, 'ev');
    // keygen: a new key directory under a parent that can be traversed but not listed (mode 0311)
    mkdirSync(locked, { mode: 0o700 });
    chmodSync(locked, 0o311);
    const target = path.join(locked, 'new', 'k.pem');
    const g = cli(['keygen', '--private-key', target], f.home);
    assert.equal(g.code, 3, g.stdout);
    assert.match(g.stderr, /signing-key-location.*cannot inspect/);
    chmodSync(locked, 0o700);
    assert.ok(!existsSync(path.join(locked, 'new')), 'nothing was created');
    // sign-evidence: an existing key whose directory can no longer be listed
    mkdirSync(keysUnder, { mode: 0o700 });
    const k = cli(['keygen', '--private-key', path.join(keysUnder, 'k.pem')], f.home);
    assert.equal(k.code, 0, k.stderr);
    chmodSync(keysUnder, 0o311);
    const s = cli(['sign-evidence', ev, '--private-key', path.join(keysUnder, 'k.pem')], f.home);
    assert.equal(s.code, 3, s.stdout);
    assert.match(s.stderr, /signing-key-location.*cannot inspect/);
    assert.ok(!existsSync(path.join(ev, SIGNATURE_FILE)), 'nothing was signed');
    // a new key directory under an inspectable, permitted parent is still supported
    chmodSync(keysUnder, 0o700);
    const fresh = cli(['keygen', '--private-key', path.join(f.base, 'fresh', 'nested', 'k.pem')], f.home);
    assert.equal(fresh.code, 0, fresh.stderr);
  } finally {
    for (const d of [locked, keysUnder]) if (existsSync(d)) chmodSync(d, 0o700);
    f.cleanup();
  }
});

test('sign-evidence refuses an insecure key file (group/other permissions, symbolic link, not a key)', () => {
  const f = fixture();
  try {
    const ev = searchEvidence(f, 'ev');
    const k = keygen(f);
    chmodSync(k.file, 0o640);
    let r = cli(['sign-evidence', ev, '--private-key', k.file], f.home);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /signing-key-insecure.*0600/);
    chmodSync(k.file, 0o600);
    const link = path.join(f.keys, 'link.pem');
    symlinkSync(k.file, link);
    r = cli(['sign-evidence', ev, '--private-key', link], f.home);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /signing-key-insecure/);
    const junk = path.join(f.keys, 'junk.pem');
    writeFileSync(junk, 'not a key', { mode: 0o600 });
    r = cli(['sign-evidence', ev, '--private-key', junk], f.home);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /signing-key-invalid/);
    assert.ok(!existsSync(path.join(ev, SIGNATURE_FILE)), 'nothing was signed');
    // a private key passed as --public-key is refused without echoing it
    r = cli(['verify-evidence', ev, '--public-key', k.file], f.home);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /public-key-invalid/);
    assertNoSecret(secretForms(k.file), r.stdout + r.stderr, 'verify-evidence output');
  } finally {
    f.cleanup();
  }
});

test('sign and verify through the CLI: correct key, wrong key, unsigned, no key', () => {
  const f = fixture();
  try {
    const ev = searchEvidence(f, 'ev');
    const k = keygen(f);
    const other = keygen(f, 'other.pem');
    // unsigned: OK without a key, refused with one
    let r = cli(['verify-evidence', ev, '--json'], f.home);
    assert.equal(r.code, 0);
    assert.equal(JSON.parse(r.stdout).status, 'unsigned');
    r = cli(['verify-evidence', ev, '--public-key', k.pub, '--json'], f.home);
    assert.equal(r.code, 5);
    assert.equal(JSON.parse(r.stdout).status, 'unsigned');
    // sign
    const s = cli(['sign-evidence', ev, '--private-key', k.file, '--json'], f.home);
    assert.equal(s.code, 0, s.stderr);
    const rep = JSON.parse(s.stdout);
    assert.deepEqual([rep.status, rep.signed_now, rep.ledgered, rep.public_key_fingerprint], ['signed', true, false, k.report.public_key_fingerprint]);
    assert.equal(statSync(path.join(ev, SIGNATURE_FILE)).mode & 0o777, 0o600);
    // the signature record carries the fingerprint and binds run id, chain head and manifest digest
    const sig = JSON.parse(readFileSync(path.join(ev, SIGNATURE_FILE), 'utf8'));
    const v0 = verifyEvidenceDir(ev);
    assert.deepEqual([sig.run_id, sig.chain_head, sig.manifest_sha256, sig.public_key_fingerprint], [v0.run_id, v0.head, v0.manifest_sha256, k.report.public_key_fingerprint]);
    // correct key
    r = cli(['verify-evidence', ev, '--public-key', k.pub, '--json'], f.home);
    assert.equal(r.code, 0);
    const ok = JSON.parse(r.stdout);
    assert.deepEqual([ok.status, ok.complete, ok.bound, ok.signature.verified], ['signed', true, true, true]);
    // no key: present but not verified
    r = cli(['verify-evidence', ev, '--json'], f.home);
    assert.equal(r.code, 0);
    assert.deepEqual([JSON.parse(r.stdout).status, JSON.parse(r.stdout).signature.verified], ['signed-unverified', false]);
    // wrong key
    r = cli(['verify-evidence', ev, '--public-key', other.pub], f.home);
    assert.equal(r.code, 5);
    assert.match(r.stdout, /signed by a different key/);
    // signing again is idempotent and never rewrites the signature
    const before = readFileSync(path.join(ev, SIGNATURE_FILE), 'utf8');
    const again = cli(['sign-evidence', ev, '--private-key', k.file, '--json'], f.home);
    assert.equal(again.code, 0);
    assert.equal(JSON.parse(again.stdout).signed_now, false);
    assert.equal(readFileSync(path.join(ev, SIGNATURE_FILE), 'utf8'), before);
    // the other key cannot sign over it
    const hijack = cli(['sign-evidence', ev, '--private-key', other.file], f.home);
    assert.equal(hijack.code, 3);
    assert.match(hijack.stderr, /evidence-not-signable/);
    // no key material anywhere
    const forms = [...secretForms(k.file), ...secretForms(other.file)];
    assertNoSecret(forms, treeText(ev), 'the evidence directory');
    assertNoSecret(forms, s.stdout + s.stderr + again.stdout + again.stderr + hijack.stdout + hijack.stderr, 'sign-evidence output');
  } finally {
    f.cleanup();
  }
});

test('tampering after signing is detected: events, manifest fields, chain head, signature, signature record', () => {
  const f = fixture();
  try {
    const k = keygen(f);
    /** @type {[string, (dir: string) => void, RegExp][]} */
    const cases = [
      ['event edited', (d) => writeFileSync(path.join(d, 'events.jsonl'), readFileSync(path.join(d, 'events.jsonl'), 'utf8').replace('"type":"tool.executed"', '"type":"tool.edited"')), /hash mismatch|INVALID/],
      ['events truncated (seal removed)', (d) => {
        const lines = readFileSync(path.join(d, 'events.jsonl'), 'utf8').trim().split('\n');
        writeFileSync(path.join(d, 'events.jsonl'), `${lines.slice(0, -1).join('\n')}\n`);
      }, /no sealed final event/],
      ['events truncated mid-line', (d) => writeFileSync(path.join(d, 'events.jsonl'), readFileSync(path.join(d, 'events.jsonl'), 'utf8').slice(0, -10)), /partial line/],
      ['manifest field edited', (d) => {
        const m = JSON.parse(readFileSync(path.join(d, 'manifest.json'), 'utf8'));
        writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ ...m, outcome: 'forged' }));
      }, /digest bound/],
      ['manifest removed', (d) => rmSync(path.join(d, 'manifest.json')), /incomplete/],
      ['signature record chain head edited', (d) => {
        const s = JSON.parse(readFileSync(path.join(d, SIGNATURE_FILE), 'utf8'));
        writeFileSync(path.join(d, SIGNATURE_FILE), JSON.stringify({ ...s, chain_head: 'a'.repeat(64) }));
      }, /signature record does not match/],
      ['signature bytes altered', (d) => {
        const s = JSON.parse(readFileSync(path.join(d, SIGNATURE_FILE), 'utf8'));
        const b = Buffer.from(s.signature, 'base64');
        b[0] ^= 1;
        writeFileSync(path.join(d, SIGNATURE_FILE), JSON.stringify({ ...s, signature: b.toString('base64') }));
      }, /signature does not verify/],
      ['signature removed', (d) => rmSync(path.join(d, SIGNATURE_FILE)), /not signed/],
      ['re-signed by an attacker key with the legitimate fingerprint claimed', (d) => {
        const s = JSON.parse(readFileSync(path.join(d, SIGNATURE_FILE), 'utf8'));
        const { privateKey } = generateKeyPairSync('ed25519');
        const payload = JSON.stringify({ forged: true });
        writeFileSync(path.join(d, SIGNATURE_FILE), JSON.stringify({ ...s, signature: signText(privateKey, payload) }));
      }, /signature does not verify/],
    ];
    let n = 0;
    for (const [name, mutate, expected] of cases) {
      const ev = searchEvidence(f, `ev${(n += 1)}`);
      assert.equal(cli(['sign-evidence', ev, '--private-key', k.file], f.home).code, 0, name);
      assert.equal(cli(['verify-evidence', ev, '--public-key', k.pub], f.home).code, 0, name);
      mutate(ev);
      const r = cli(['verify-evidence', ev, '--public-key', k.pub, '--json'], f.home);
      assert.notEqual(r.code, 0, name);
      const out = JSON.parse(r.stdout);
      assert.equal(out.ok, false, name);
      assert.notEqual(out.status, 'signed', name);
      assert.match(`${out.status}: ${out.error}`, expected, name);
    }
  } finally {
    f.cleanup();
  }
});

test('incomplete and legacy evidence can never be signed or reported as a complete signed run', () => {
  const f = fixture();
  try {
    const k = keygen(f);
    // missing manifest
    const ev = searchEvidence(f, 'ev');
    rmSync(path.join(ev, 'manifest.json'));
    let r = cli(['sign-evidence', ev, '--private-key', k.file], f.home);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /status: incomplete/);
    r = cli(['verify-evidence', ev], f.home);
    assert.equal(r.code, 4, 'incomplete evidence exits 4');
    assert.match(r.stdout, /INCOMPLETE/);
    // legacy: a pre-H06 seal (the final event does not bind the manifest)
    const legacy = path.join(f.base, 'legacy');
    mkdirSync(legacy, { mode: 0o700 });
    // a pre-H06 seal is reproduced directly: the final event carries only the event count
    const log = new EvidenceLog({ dir: legacy, clock: { nowIso: () => '2026-01-01T00:00:00.000Z' }, runId: 'legacy' });
    log.record('run.started', {});
    const fin = log.record('run.sealed', { events: 2 });
    writeFileSync(path.join(legacy, 'manifest.json'), JSON.stringify({ run_id: 'legacy', chain_head: fin.hash, event_count: 2 }));
    let l = cli(['verify-evidence', legacy, '--json'], f.home);
    assert.equal(l.code, 0, 'legacy evidence still verifies on its own terms');
    assert.equal(JSON.parse(l.stdout).status, 'legacy');
    assert.match(cli(['verify-evidence', legacy], f.home).stdout, /legacy.*NOT signed/);
    l = cli(['verify-evidence', legacy, '--public-key', k.pub, '--json'], f.home);
    assert.equal(l.code, 5, 'a required signature cannot be satisfied by legacy evidence');
    assert.equal(JSON.parse(l.stdout).status, 'legacy');
    const s = cli(['sign-evidence', legacy, '--private-key', k.file], f.home);
    assert.equal(s.code, 3);
    assert.match(s.stderr, /status: legacy/);
    assert.ok(!existsSync(path.join(legacy, SIGNATURE_FILE)));
  } finally {
    f.cleanup();
  }
});

test('end to end: a propose run (mock provider) and a minimal-evidence run are signed and verified; the workspace is untouched', () => {
  const f = fixture();
  try {
    const k = keygen(f);
    const before = hashTree(f.w.root);
    const script = path.join(f.base, 'script.json');
    writeFileSync(script, JSON.stringify([
      { response: { toolCalls: [{ name: 'propose_patch', arguments: { path: 'src/a.js', rationale: 'rename', edits: [{ find: 'findMe = 1', replace: 'findMe = 2' }] } }] } },
      { response: { content: 'Changed the value.' } },
    ]));
    const ev = path.join(f.base, 'propose-run');
    const run = cli(['propose', '--workspace', f.w.root, '--goal', 'change the value', '--provider', 'mock', '--mock-script', script, '--evidence-dir', ev, '--allow-unconfined'], f.home);
    assert.equal(run.code, 0, run.stderr);
    const minimal = searchEvidence(f, 'minimal-run', ['--evidence-level', 'minimal']);
    for (const dir of [ev, minimal]) {
      assert.equal(cli(['sign-evidence', dir, '--private-key', k.file], f.home).code, 0, dir);
      const r = cli(['verify-evidence', dir, '--public-key', k.pub, '--json'], f.home);
      assert.equal(r.code, 0, r.stdout);
      assert.equal(JSON.parse(r.stdout).status, 'signed');
    }
    assert.equal(hashTree(f.w.root), before);
    assertNoSecret(secretForms(k.file), treeText(ev) + treeText(minimal), 'evidence');
  } finally {
    f.cleanup();
  }
});

test('the fingerprint is the SHA-256 of the SPKI DER public key', () => {
  const { publicKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ type: 'spki', format: 'der' });
  assert.equal(publicKeyFingerprint(publicKey), `sha256:${createHashHex(der)}`);
});

/** @param {Buffer} b */
function createHashHex(b) {
  return createHash('sha256').update(b).digest('hex');
}
