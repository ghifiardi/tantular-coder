// Phase 1B H06: the separate local run ledger, exercised through the CLI with synthetic keys.
// Offline: temporary directories only, no network, no live model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorkspace, tempDir } from '../helpers/fs.mjs';
import { SIGNATURE_FILE, canonicalJson, sha256 } from '../../src/audit/evidence.mjs';
import { publicKeyFingerprint, signText } from '../../src/audit/signing.mjs';
import { LEDGER_SCHEMA, readLedger } from '../../src/audit/ledger.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(ROOT, 'bin', 'tantular-coder.mjs');

/** @param {string[]} args @param {string} home */
function cli(args, home) {
  const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, HOME: home, NO_COLOR: '1' } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** @param {string[]} args @param {string} home @returns {Promise<{ code: number|null, stdout: string, stderr: string }>} */
function cliAsync(args, home) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, HOME: home, NO_COLOR: '1' } });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (d) => (stdout += d));
    c.stderr.on('data', (d) => (stderr += d));
    c.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function fixture() {
  const base = tempDir('tc-h06-ledger-');
  const home = path.join(base, 'home');
  mkdirSync(home, { mode: 0o700 });
  const keys = path.join(base, 'keys');
  mkdirSync(keys, { mode: 0o700 });
  const w = makeWorkspace({ 'src/a.js': 'export const findMe = 1;\n' });
  const key = path.join(keys, 'signing.pem');
  const kg = cli(['keygen', '--private-key', key], home);
  assert.equal(kg.code, 0, kg.stderr);
  const ledger = path.join(base, 'ledger', 'runs.jsonl');
  /** @param {string} name */
  const run = (name) => {
    const ev = path.join(base, 'runs', name);
    mkdirSync(path.dirname(ev), { recursive: true, mode: 0o700 });
    const r = cli(['search', '--workspace', w.root, '--query', 'findMe', '--evidence-dir', ev], home);
    assert.equal(r.code, 0, r.stderr);
    return ev;
  };
  /** @param {string} ev */
  const sign = (ev) => cli(['sign-evidence', ev, '--private-key', key, '--ledger', ledger, '--json'], home);
  /** @param {string[]} [extra] */
  const verifyAll = (extra = []) => {
    const r = cli(['verify-evidence', '--ledger', ledger, '--public-key', `${key}.pub`, '--json', ...extra], home);
    return { ...r, report: JSON.parse(r.stdout) };
  };
  /** @param {string} ev @param {string[]} [extra] */
  const verifyOne = (ev, extra = []) => {
    const r = cli(['verify-evidence', ev, '--ledger', ledger, '--public-key', `${key}.pub`, '--json', ...extra], home);
    return { ...r, report: JSON.parse(r.stdout) };
  };
  const lines = () => readFileSync(ledger, 'utf8').trim().split('\n');
  return { base, home, key, ledger, run, sign, verifyAll, verifyOne, lines, cleanup: () => w.cleanup() };
}

test('ledger: signed, hash-chained entries bind run ID, chain head and manifest digest; kept outside evidence (mode 0600)', () => {
  const f = fixture();
  try {
    const runs = ['a', 'b', 'c'].map(f.run);
    const heads = [];
    for (const ev of runs) {
      const r = f.sign(ev);
      assert.equal(r.code, 0, r.stderr);
      const rep = JSON.parse(r.stdout);
      assert.deepEqual([rep.status, rep.ledgered, rep.appended], ['signed', true, true]);
      heads.push(rep.ledger_head);
    }
    assert.equal(statSync(f.ledger).mode & 0o777, 0o600);
    assert.equal(statSync(path.dirname(f.ledger)).mode & 0o777, 0o700);
    assert.ok(!existsSync(`${f.ledger}.lock`), 'the lock is released');
    const { entries } = readLedger(f.ledger);
    assert.equal(entries.length, 3);
    entries.forEach((e, i) => {
      assert.equal(e.schema, LEDGER_SCHEMA);
      assert.equal(e.seq, i + 1);
      assert.equal(e.prev, i === 0 ? '0'.repeat(64) : entries[i - 1].hash);
      assert.equal(e.hash, heads[i]);
      const ev = JSON.parse(readFileSync(path.join(runs[i], SIGNATURE_FILE), 'utf8'));
      assert.deepEqual([e.run_id, e.chain_head, e.manifest_sha256], [ev.run_id, ev.chain_head, ev.manifest_sha256]);
    });
    const all = f.verifyAll();
    assert.equal(all.code, 0, all.stdout);
    assert.deepEqual([all.report.ok, all.report.ledger_entries, all.report.missing_runs, all.report.mismatched_runs], [true, 3, [], []]);
    const one = f.verifyOne(runs[1]);
    assert.equal(one.code, 0, one.stdout);
    assert.equal(one.report.ledger.run, 'matches its ledger entry');
    // re-signing a ledgered run is idempotent: nothing appended
    const again = f.sign(runs[0]);
    assert.equal(again.code, 0);
    assert.deepEqual([JSON.parse(again.stdout).appended, f.lines().length], [false, 3]);
    // the ledger cannot live inside an evidence directory
    const inside = cli(['sign-evidence', runs[0], '--private-key', f.key, '--ledger', path.join(runs[0], 'ledger.jsonl')], f.home);
    assert.equal(inside.code, 3);
    assert.match(inside.stderr, /ledger-location/);
  } finally {
    f.cleanup();
  }
});

test('ledger: a deleted run is reported missing', () => {
  const f = fixture();
  try {
    const runs = ['a', 'b', 'c'].map(f.run);
    for (const ev of runs) assert.equal(f.sign(ev).code, 0);
    rmSync(runs[1], { recursive: true });
    const r = f.verifyAll();
    assert.equal(r.code, 5);
    assert.equal(r.report.ok, false);
    const runId = readLedger(f.ledger).entries[1].run_id;
    assert.deepEqual(r.report.missing_runs, [runId]);
    assert.match(r.stdout, /missing_runs/);
  } finally {
    f.cleanup();
  }
});

test('ledger: substitution with another legitimately signed run is detected (whole ledger and per directory)', () => {
  const f = fixture();
  try {
    const [a, b] = ['a', 'b'].map(f.run);
    for (const ev of [a, b]) assert.equal(f.sign(ev).code, 0);
    // replace a's directory with a copy of b (b is genuinely signed and ledgered)
    rmSync(a, { recursive: true });
    cpSync(b, a, { recursive: true });
    const plain = cli(['verify-evidence', a, '--public-key', `${f.key}.pub`, '--json'], f.home);
    assert.equal(plain.code, 0, 'without the ledger the substitute verifies as signed: signing alone does not detect substitution');
    const one = f.verifyOne(a);
    assert.equal(one.code, 5);
    assert.match(one.report.ledger.run, /different evidence directory/);
    const all = f.verifyAll();
    assert.equal(all.code, 5);
    const aId = readLedger(f.ledger).entries[0].run_id;
    assert.deepEqual(all.report.mismatched_runs.map((/** @type {any} */ m) => m.run_id), [aId]);
    assert.match(all.report.mismatched_runs[0].problem, /different evidence/);
    // signing the substitute into the ledger again is refused
    const re = f.sign(a);
    assert.equal(re.code, 3);
    assert.match(re.stderr, /ledger-conflict/);
  } finally {
    f.cleanup();
  }
});

test('ledger: gaps, edits, reordering and forged entries are detected', () => {
  const f = fixture();
  try {
    for (const name of ['a', 'b', 'c']) assert.equal(f.sign(f.run(name)).code, 0);
    const original = f.lines();
    /** @type {[string, string[], RegExp][]} */
    const cases = [
      ['middle entry removed', [original[0], original[2]], /sequence gap|broken link/],
      ['entries reordered', [original[1], original[0], original[2]], /sequence gap|broken link/],
      ['entry field edited', [original[0], original[1].replace(/"recorded_at":"[^"]+"/, '"recorded_at":"2000-01-01T00:00:00.000Z"'), original[2]], /hash mismatch/],
      ['entry duplicated', [original[0], original[1], original[1]], /sequence gap|broken link|twice/],
    ];
    // a forged entry, correctly chained and hashed but signed by another key
    const last = JSON.parse(original[2]);
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const body = { schema: LEDGER_SCHEMA, seq: 4, prev: last.hash, run_id: 'forged', chain_head: 'a'.repeat(64), manifest_sha256: 'b'.repeat(64), evidence_dir: '/nowhere', public_key_fingerprint: publicKeyFingerprint(publicKey), recorded_at: last.recorded_at };
    const bytes = canonicalJson(body);
    cases.push(['forged entry signed by another key', [...original, JSON.stringify({ ...body, hash: sha256(bytes), signature: signText(privateKey, bytes) })], /signed by a different key/]);
    // Rewrites by the KEY HOLDER: correctly hashed and signed with the real key, each isolating one check.
    const realKey = createPrivateKey(readFileSync(f.key));
    /** @param {Record<string, unknown>} b */
    const resigned = (b) => {
      const { hash: _h, signature: _s, ...rest } = /** @type {any} */ (b);
      const by = canonicalJson(rest);
      return JSON.stringify({ ...rest, hash: sha256(by), signature: signText(realKey, by) });
    };
    const second = JSON.parse(original[1]);
    const third = JSON.parse(original[2]);
    cases.push(['entry 2 removed; entry 3 renumbered and re-signed (link still points at the removed entry)', [original[0], resigned({ ...third, seq: 2 })], /broken link/]);
    cases.push(['entry 3 renumbered and re-signed (link intact)', [original[0], original[1], resigned({ ...third, seq: 7 })], /sequence gap/]);
    const sigBytes = Buffer.from(second.signature, 'base64');
    sigBytes[5] ^= 1;
    cases.push(['entry signature altered (legitimate fingerprint claimed, hash intact)', [original[0], JSON.stringify({ ...second, signature: sigBytes.toString('base64') }), original[2]], /signature does not verify/]);
    for (const [name, content, expected] of cases) {
      writeFileSync(f.ledger, `${content.join('\n')}\n`);
      const r = f.verifyAll();
      assert.equal(r.code, 5, name);
      assert.ok(r.report.errors.some((/** @type {string} */ e) => expected.test(e)), `${name}: ${r.report.errors.join('; ')}`);
    }
  } finally {
    f.cleanup();
  }
});

test('ledger: truncation is detected against a retained expected head, and only then', () => {
  const f = fixture();
  try {
    const heads = ['a', 'b', 'c'].map((n) => JSON.parse(f.sign(f.run(n)).stdout).ledger_head);
    const retained = heads[2];
    assert.equal(f.verifyAll(['--expected-ledger-head', retained]).code, 0);
    // drop the last entry: the remaining prefix is internally consistent...
    writeFileSync(f.ledger, `${f.lines().slice(0, 2).join('\n')}\n`);
    // ...so WITHOUT a retained head the truncation is not detectable: the dropped run is simply no
    // longer covered (documented limitation)
    const without = f.verifyAll();
    assert.equal(without.code, 0, without.stdout);
    assert.equal(without.report.ledger_entries, 2);
    // ...and is detected against the retained head
    const r = f.verifyAll(['--expected-ledger-head', retained]);
    assert.equal(r.code, 5);
    assert.equal(r.report.expected_head_found, false);
    assert.match(r.report.errors.join('; '), /truncated or rewritten/);
    // an older retained head is still found (the ledger may have grown since)
    assert.equal(f.verifyAll(['--expected-ledger-head', heads[0]]).report.expected_head_found, true);
  } finally {
    f.cleanup();
  }
});

test('H06 PR review: a JSON null ledger entry is reported as an invalid ledger (exit 5, parseable JSON naming the entry) with a retained non-genesis head, never an uncaught exception', () => {
  const f = fixture();
  try {
    const a = f.run('a');
    const heads = [a, f.run('b')].map((ev) => JSON.parse(f.sign(ev).stdout).ledger_head);
    const original = f.lines();
    const absent = 'f'.repeat(64);
    /** @param {{ code: number|null, stdout: string, stderr: string }} r @param {string} name */
    const parsed = (r, name) => {
      assert.equal(r.code, 5, `${name}: exit code (stderr: ${r.stderr})`);
      assert.ok(!/TypeError|Cannot read properties|\n\s+at .+:\d+:\d+/.test(r.stderr + r.stdout), `${name}: no uncaught exception or stack trace: ${r.stderr}`);
      return JSON.parse(r.stdout);
    };
    /** @type {[string, string[], number][]} */
    const ledgers = [
      ['null after the valid entries', [original[0], original[1], 'null'], 3],
      ['null between the valid entries', [original[0], 'null', original[1]], 2],
      ['null before the valid entries', ['null', original[0], original[1]], 1],
    ];
    for (const [name, content, at] of ledgers) {
      writeFileSync(f.ledger, `${content.join('\n')}\n`);
      const diagnostic = new RegExp(`^ledger entry ${at} has an unknown format$`);
      // the whole ledger: a retained head that is present, an older one, and one that is absent
      for (const [head, found] of /** @type {[string, boolean][]} */ ([[heads[1], true], [heads[0], true], [absent, false]])) {
        const label = `${name}, whole ledger, retained head ${found ? 'present' : 'absent'}`;
        const report = parsed(cli(['verify-evidence', '--ledger', f.ledger, '--public-key', `${f.key}.pub`, '--json', '--expected-ledger-head', head], f.home), label);
        assert.equal(report.ok, false, label);
        assert.equal(report.ledger_entries, 3, label);
        assert.ok(report.errors.some((/** @type {string} */ e) => diagnostic.test(e)), `${label}: ${report.errors.join('; ')}`);
        assert.equal(report.expected_head_found, found, label);
        assert.equal(report.errors.some((/** @type {string} */ e) => /truncated or rewritten/.test(e)), !found, `${label}: truncation diagnostic`);
      }
      // one directory checked against the same ledger
      const label = `${name}, one directory`;
      const one = parsed(cli(['verify-evidence', a, '--ledger', f.ledger, '--public-key', `${f.key}.pub`, '--json', '--expected-ledger-head', heads[1]], f.home), label);
      assert.equal(one.ok, false, label);
      assert.equal(one.status, 'signed', label);
      assert.equal(one.ledger.ok, false, label);
      assert.ok(one.ledger.errors.some((/** @type {string} */ e) => diagnostic.test(e)), `${label}: ${one.ledger.errors.join('; ')}`);
      assert.equal(one.ledger.expected_head_found, true, label);
      assert.equal(one.ledger.run, 'matches its ledger entry', label);
      // the text report carries the same diagnostic
      const text = cli(['verify-evidence', '--ledger', f.ledger, '--public-key', `${f.key}.pub`, '--expected-ledger-head', heads[1]], f.home);
      assert.equal(text.code, 5, label);
      assert.match(text.stdout + text.stderr, new RegExp(`ledger entry ${at} has an unknown format`));
      assert.ok(!/TypeError|Cannot read properties/.test(text.stdout + text.stderr), label);
    }
    // control: the intact ledger still verifies, and its retained heads are still found
    writeFileSync(f.ledger, `${original.join('\n')}\n`);
    for (const head of heads) {
      const ok = f.verifyAll(['--expected-ledger-head', head]);
      assert.deepEqual([ok.code, ok.report.ok, ok.report.expected_head_found], [0, true, true]);
    }
    const gone = f.verifyAll(['--expected-ledger-head', absent]);
    assert.deepEqual([gone.code, gone.report.expected_head_found], [5, false]);
  } finally {
    f.cleanup();
  }
});

test('ledger: an interrupted write (torn final entry) is reported, and nothing is signed or appended until it is repaired', () => {
  const f = fixture();
  try {
    assert.equal(f.sign(f.run('a')).code, 0);
    const good = readFileSync(f.ledger, 'utf8');
    appendFileSync(f.ledger, '{"schema":"tantular-coder.ledger-entry/1","seq":2,"prev":"');
    const r = f.verifyAll();
    assert.equal(r.code, 5);
    assert.match(r.report.errors.join('; '), /partial entry/);
    const b = f.run('b');
    const s = f.sign(b);
    assert.equal(s.code, 3);
    assert.match(s.stderr, /ledger-invalid/);
    assert.ok(!existsSync(path.join(b, SIGNATURE_FILE)), 'the run was not signed');
    assert.ok(!/was signed, but/.test(s.stderr) && s.stdout === '', 'never reported as signed or ledgered');
    // repaired (torn fragment removed): signing proceeds
    writeFileSync(f.ledger, good);
    assert.equal(f.sign(b).code, 0);
    assert.equal(f.verifyAll().code, 0);
  } finally {
    f.cleanup();
  }
});

test('ledger: a stale lock stops signing before anything is written', () => {
  const f = fixture();
  try {
    assert.equal(f.sign(f.run('a')).code, 0);
    // stale lock from an interrupted process
    writeFileSync(`${f.ledger}.lock`, '99999\n', { mode: 0o600 });
    const b = f.run('b');
    const s = f.sign(b);
    assert.equal(s.code, 3);
    assert.match(s.stderr, /ledger-busy/);
    assert.ok(!existsSync(path.join(b, SIGNATURE_FILE)), 'nothing was signed while the ledger was locked');
    assert.equal(f.lines().length, 1, 'nothing was appended while the ledger was locked');
    // the lock removed: signing proceeds
    rmSync(`${f.ledger}.lock`);
    assert.equal(f.sign(b).code, 0);
    assert.equal(f.verifyAll().code, 0);
  } finally {
    f.cleanup();
  }
});

test('ledger: a failed append after signing is reported as NOT ledgered and can be completed', { skip: typeof process.getuid === 'function' && process.getuid() === 0 ? 'running as root: file modes do not stop root from appending, so a failed append cannot be produced with a read-only ledger' : false }, () => {
  const f = fixture();
  try {
    assert.equal(f.sign(f.run('a')).code, 0);
    const b = f.run('b');
    // the append itself fails (read-only ledger) after the evidence was signed
    chmodSync(f.ledger, 0o400);
    let s = f.sign(b);
    assert.notEqual(s.code, 0);
    assert.match(s.stderr, /was signed, but the run was NOT recorded in the ledger/);
    assert.ok(!s.stdout.includes('"ledgered": true'));
    assert.equal(f.lines().length, 1);
    // the run is signed but missing from the ledger
    const one = f.verifyOne(b);
    assert.equal(one.code, 5);
    assert.equal(one.report.status, 'signed');
    assert.match(one.report.ledger.run, /not in the ledger/);
    // recovery: rerun with the same ledger
    chmodSync(f.ledger, 0o600);
    s = f.sign(b);
    assert.equal(s.code, 0, s.stderr);
    assert.deepEqual([JSON.parse(s.stdout).signed_now, JSON.parse(s.stdout).appended], [false, true]);
    assert.equal(f.verifyAll().code, 0);
  } finally {
    f.cleanup();
  }
});

test('ledger: concurrent appends from separate processes are serialized; every run is ledgered exactly once', async () => {
  const f = fixture();
  try {
    const runs = ['a', 'b', 'c', 'd', 'e'].map(f.run);
    const results = await Promise.all(runs.map((ev) => cliAsync(['sign-evidence', ev, '--private-key', f.key, '--ledger', f.ledger, '--json'], f.home)));
    for (const r of results) assert.equal(r.code, 0, r.stderr);
    const all = f.verifyAll();
    assert.equal(all.code, 0, all.stdout);
    assert.equal(all.report.ledger_entries, 5);
    assert.equal(new Set(readLedger(f.ledger).entries.map((e) => e.run_id)).size, 5);
    assert.ok(!existsSync(`${f.ledger}.lock`));
  } finally {
    f.cleanup();
  }
});

test('H06 R1: a ledger location whose ancestor cannot be inspected is refused before anything is signed or written', { skip: typeof process.getuid === 'function' && process.getuid() === 0 ? 'running as root: directory read permissions do not apply, so an inspection failure cannot be produced' : false }, () => {
  const f = fixture();
  const locked = path.join(f.base, 'ledger-locked');
  try {
    const ev = f.run('a');
    mkdirSync(locked, { mode: 0o700 });
    chmodSync(locked, 0o311);
    const ledger = path.join(locked, 'ledger', 'runs.jsonl');
    const r = cli(['sign-evidence', ev, '--private-key', f.key, '--ledger', ledger], f.home);
    assert.equal(r.code, 3, r.stdout);
    assert.match(r.stderr, /ledger-location.*cannot inspect/);
    assert.ok(!/was signed, but/.test(r.stderr));
    chmodSync(locked, 0o700);
    assert.ok(!existsSync(path.join(locked, 'ledger')), 'no ledger directory or file was created');
    assert.ok(!existsSync(path.join(ev, SIGNATURE_FILE)), 'nothing was signed');
    // ancestors in an existing ledger path: the same refusal for appends to an existing ledger
    assert.equal(f.sign(ev).code, 0);
    const parent = path.dirname(f.ledger);
    chmodSync(parent, 0o311);
    const b = f.run('b');
    const again = cli(['sign-evidence', b, '--private-key', f.key, '--ledger', f.ledger], f.home);
    chmodSync(parent, 0o700);
    assert.equal(again.code, 3, again.stdout);
    assert.match(again.stderr, /ledger-location.*cannot inspect/);
    assert.ok(!existsSync(path.join(b, SIGNATURE_FILE)), 'nothing was signed');
    assert.equal(f.lines().length, 1, 'nothing was appended');
  } finally {
    if (existsSync(locked)) chmodSync(locked, 0o700);
    f.cleanup();
  }
});

test('ledger: a symbolic-link ledger is refused; --ledger requires --public-key; a moved run is reported', () => {
  const f = fixture();
  try {
    const a = f.run('a');
    assert.equal(f.sign(a).code, 0);
    const link = path.join(f.base, 'link.jsonl');
    symlinkSync(f.ledger, link);
    const r = cli(['sign-evidence', f.run('b'), '--private-key', f.key, '--ledger', link], f.home);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /ledger/);
    assert.equal(cli(['verify-evidence', '--ledger', f.ledger], f.home).code, 2);
    // moving a run's directory breaks its binding to the recorded location
    const moved = path.join(f.base, 'runs', 'moved');
    renameSync(a, moved);
    const all = f.verifyAll();
    assert.equal(all.code, 5);
    assert.equal(all.report.missing_runs.length, 1);
    assert.match(f.verifyOne(moved).report.ledger.run, /different evidence directory/);
  } finally {
    f.cleanup();
  }
});
