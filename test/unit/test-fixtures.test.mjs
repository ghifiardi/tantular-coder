// Test-fixture base selection (Phase 1B H02 follow-up): the offline suite must run on a standard
// Linux setup where TMPDIR, RUNNER_TEMP and XDG_RUNTIME_DIR are unset and only /tmp (1777) exists.
// The selection keeps its candidate order, adds a per-user fallback validated against the strict
// H02 ancestry rule before use, and fails with a diagnostic when nothing qualifies.
// Temporary fixtures only: every "home" here is a fixture directory, never the real home.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, chmodSync, existsSync, lstatSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir, selectSecureTempBase, FALLBACK_SEGMENTS } from '../helpers/fs.mjs';

const HELPER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'helpers', 'fs.mjs');

/** A fixture with a secure fake home and a shared-/tmp-like (1777) directory. */
function fixture() {
  const root = tempDir('tc-fixture-base-');
  const home = path.join(root, 'home');
  mkdirSync(home, { mode: 0o700 });
  const sharedTmp = path.join(root, 'shared-tmp');
  mkdirSync(sharedTmp);
  chmodSync(sharedTmp, 0o1777);
  const fallback = path.join(home, ...FALLBACK_SEGMENTS);
  return { root, home, sharedTmp, fallback, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('fixture base: the candidate order is preserved and the fallback is not created when an earlier candidate qualifies', () => {
  const f = fixture();
  try {
    const secure = path.join(f.root, 'secure');
    mkdirSync(secure, { mode: 0o700 });
    assert.deepEqual(selectSecureTempBase({ tmpdir: secure, env: { RUNNER_TEMP: f.home, XDG_RUNTIME_DIR: f.home }, home: f.home }), { base: secure, source: 'TMPDIR' });
    assert.equal(selectSecureTempBase({ tmpdir: f.sharedTmp, env: { RUNNER_TEMP: secure, XDG_RUNTIME_DIR: f.home }, home: f.home }).source, 'RUNNER_TEMP');
    assert.equal(selectSecureTempBase({ tmpdir: f.sharedTmp, env: { XDG_RUNTIME_DIR: secure }, home: f.home }).source, 'XDG_RUNTIME_DIR');
    assert.equal(existsSync(path.join(f.home, FALLBACK_SEGMENTS[0])), false, 'the fallback is only created when needed');
  } finally {
    f.cleanup();
  }
});

test('fixture base: with only a shared 1777 temporary directory, the per-user fallback is created (0700) and validated', () => {
  const f = fixture();
  try {
    const r = selectSecureTempBase({ tmpdir: f.sharedTmp, env: {}, home: f.home });
    assert.deepEqual(r, { base: f.fallback, source: 'per-user fallback' });
    for (let p = path.join(f.home, FALLBACK_SEGMENTS[0]); ; p = path.join(p, FALLBACK_SEGMENTS[1])) {
      const st = lstatSync(p);
      assert.equal(st.isDirectory() && !st.isSymbolicLink(), true);
      assert.equal((st.mode & 0o777).toString(8), '700', `${path.basename(p)} is private`);
      if (p === f.fallback) break;
    }
    // idempotent: an existing valid fallback is reused
    assert.deepEqual(selectSecureTempBase({ tmpdir: f.sharedTmp, env: {}, home: f.home }), r);
  } finally {
    f.cleanup();
  }
});

test('fixture base: an unsafe fallback is refused before use, nothing is created below it, and the diagnostic names every candidate', () => {
  const f = fixture();
  try {
    const expectRefusal = (home, why) => {
      assert.throws(
        () => selectSecureTempBase({ tmpdir: f.sharedTmp, env: {}, home }),
        (e) => {
          assert.match(e.message, /no temporary directory with a secure ancestry/);
          assert.match(e.message, /TMPDIR \(.*\): an ancestor is group- or world-writable/);
          assert.match(e.message, /RUNNER_TEMP: not set/);
          assert.match(e.message, /XDG_RUNTIME_DIR: not set/);
          assert.match(e.message, why);
          assert.match(e.message, /Set TMPDIR to such a directory/);
          return true;
        },
      );
    };
    // a symbolic link in the fallback path, pointing at a world-writable directory
    const linkHome = path.join(f.root, 'link-home');
    mkdirSync(linkHome, { mode: 0o700 });
    const target = path.join(f.root, 'open-target');
    mkdirSync(target);
    chmodSync(target, 0o777);
    symlinkSync(target, path.join(linkHome, FALLBACK_SEGMENTS[0]));
    expectRefusal(linkHome, /per-user fallback .*\.cache: is a symbolic link/);
    assert.deepEqual(readdirSync(target), [], 'nothing was created through the link');
    // a group- or world-writable component
    const looseHome = path.join(f.root, 'loose-home');
    mkdirSync(path.join(looseHome, FALLBACK_SEGMENTS[0]), { recursive: true, mode: 0o700 });
    chmodSync(path.join(looseHome, FALLBACK_SEGMENTS[0]), 0o777);
    expectRefusal(looseHome, /\.cache: is group- or world-writable/);
    assert.deepEqual(readdirSync(path.join(looseHome, FALLBACK_SEGMENTS[0])), [], 'nothing created below it');
    // an insecure home directory: refused before anything is created
    const openHome = path.join(f.root, 'open-home');
    mkdirSync(openHome);
    chmodSync(openHome, 0o777);
    expectRefusal(openHome, /home directory: an ancestor is group- or world-writable/);
    assert.deepEqual(readdirSync(openHome), [], 'nothing created in an insecure home');
  } finally {
    f.cleanup();
  }
});

test('fixture base: with TMPDIR, RUNNER_TEMP and XDG_RUNTIME_DIR unset in a real process, tempDir() uses a secure base', (t) => {
  const f = fixture();
  try {
    const env = { ...process.env, HOME: f.home };
    delete env.TMPDIR;
    delete env.RUNNER_TEMP;
    delete env.XDG_RUNTIME_DIR;
    const probe = `
      import { tempDir, selectSecureTempBase } from ${JSON.stringify(new URL(`file://${HELPER}`).href)};
      const { source, base } = selectSecureTempBase();
      const d = tempDir('tc-probe-');
      process.stdout.write(JSON.stringify({ source, base, d }));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.ok(out.d.startsWith(out.base + path.sep), 'fixtures are created under the selected base');
    if (out.source === 'per-user fallback') {
      assert.equal(out.base, f.fallback, 'the fallback is below HOME');
    } else {
      // the OS default temporary directory of this platform qualified on its own
      t.diagnostic(`OS default temporary directory qualified (${out.source}); the fallback was not needed`);
      assert.equal(out.source, 'TMPDIR');
    }
  } finally {
    f.cleanup();
  }
});
