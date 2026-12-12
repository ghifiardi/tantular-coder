// Security regressions: workspace escape, traversal, symlink and hard-link escapes, special files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { symlinkSync, linkSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, normalizeRelPath } from '../../src/workspace/containment.mjs';
import { makeWorkspace } from '../helpers/fs.mjs';

const deniedRule = (fn) => {
  try {
    fn();
  } catch (e) {
    return e.rule ?? e.code;
  }
  return null;
};

test('traversal and malformed paths are rejected before any filesystem access', () => {
  const cases = {
    '../outside.txt': 'path-traversal',
    'src/../../outside.txt': 'path-traversal',
    'src/..': 'path-traversal',
    '/etc/passwd': 'path-absolute',
    'C:/Windows/win.ini': 'path-absolute',
    '~/.ssh/id_rsa': 'path-home',
    '..\\outside.txt': 'path-backslash',
    'a\0b': 'path-nul',
    'a\nb': 'path-control-char',
    ['x'.repeat(1025)]: 'path-too-long',
  };
  for (const [input, rule] of Object.entries(cases)) assert.equal(deniedRule(() => normalizeRelPath(input)), rule, input);
  assert.equal(deniedRule(() => normalizeRelPath(42)), 'path-type');
  assert.equal(normalizeRelPath('./src//a.js'), 'src/a.js');
  assert.equal(normalizeRelPath('.'), '');
});

test('URL-encoded traversal is treated literally (no decoding), so it cannot escape', () => {
  const w = makeWorkspace({ 'a.txt': 'x' });
  try {
    const ws = Workspace.open(w.root);
    assert.equal(deniedRule(() => ws.resolve('%2e%2e/%2e%2e/etc/passwd')), 'path-not-found');
  } finally {
    w.cleanup();
  }
});

test('symlink escapes are refused (file, directory, chain, in-root target)', () => {
  const w = makeWorkspace({ 'src/a.js': 'ok', 'inside.txt': 'inside' });
  try {
    const outside = path.join(w.base, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'secret.txt'), 'outside-data');
    symlinkSync(path.join(outside, 'secret.txt'), path.join(w.root, 'link-file'));
    symlinkSync(outside, path.join(w.root, 'link-dir'));
    symlinkSync(path.join(w.root, 'link-dir'), path.join(w.root, 'src', 'chain'));
    symlinkSync('inside.txt', path.join(w.root, 'link-inside'));
    symlinkSync('/etc/passwd', path.join(w.root, 'abs-link'));
    const ws = Workspace.open(w.root);
    assert.equal(deniedRule(() => ws.readText('link-file', { limit: 100 })), 'symlink-denied');
    assert.equal(deniedRule(() => ws.readText('link-dir/secret.txt', { limit: 100 })), 'symlink-denied');
    assert.equal(deniedRule(() => ws.readText('src/chain/secret.txt', { limit: 100 })), 'symlink-denied');
    assert.equal(deniedRule(() => ws.readText('link-inside', { limit: 100 })), 'symlink-denied');
    assert.equal(deniedRule(() => ws.readText('abs-link', { limit: 100 })), 'symlink-denied');
    assert.equal(ws.readText('inside.txt', { limit: 100 }).text, 'inside');
  } finally {
    w.cleanup();
  }
});

test('a symlinked workspace root is resolved once; escapes from it are still refused', () => {
  const w = makeWorkspace({ 'a.txt': 'A' });
  try {
    const alias = path.join(w.base, 'alias');
    symlinkSync(w.root, alias);
    const ws = Workspace.open(alias);
    assert.equal(ws.root, w.root);
    assert.equal(ws.readText('a.txt', { limit: 10 }).text, 'A');
    assert.equal(deniedRule(() => ws.resolve('../ws/a.txt')), 'path-traversal');
  } finally {
    w.cleanup();
  }
});

test('hard-linked files are refused by default', () => {
  const w = makeWorkspace({ 'a.txt': 'x' });
  try {
    const outsideFile = path.join(w.base, 'outside.txt');
    writeFileSync(outsideFile, 'outside-data');
    linkSync(outsideFile, path.join(w.root, 'hard.txt'));
    const ws = Workspace.open(w.root);
    assert.equal(deniedRule(() => ws.readText('hard.txt', { limit: 100 })), 'hardlink-denied');
  } finally {
    w.cleanup();
  }
});

test('filesystem root and home directory are refused as workspaces', () => {
  assert.equal(deniedRule(() => Workspace.open('/')), 'workspace-too-broad');
  assert.equal(deniedRule(() => Workspace.open(os.homedir())), 'workspace-too-broad');
  assert.equal(deniedRule(() => Workspace.open(path.join(os.tmpdir(), 'definitely-missing-tc-ws'))), 'workspace-not-found');
});

test('binary files, directories-as-files and missing files are refused', () => {
  const w = makeWorkspace({ 'dir/a.txt': 'x' });
  try {
    writeFileSync(path.join(w.root, 'bin.dat'), Buffer.from([1, 2, 0, 3]));
    const ws = Workspace.open(w.root);
    assert.equal(deniedRule(() => ws.readText('bin.dat', { limit: 10 })), 'binary-file');
    assert.equal(deniedRule(() => ws.readText('dir', { limit: 10 })), 'not-a-file');
    assert.equal(deniedRule(() => ws.readText('nope.txt', { limit: 10 })), 'path-not-found');
  } finally {
    w.cleanup();
  }
});

test('read windows respect offset and limit', () => {
  const w = makeWorkspace({ 'a.txt': '0123456789' });
  try {
    const ws = Workspace.open(w.root);
    const r = ws.readText('a.txt', { offset: 2, limit: 3 });
    assert.equal(r.text, '234');
    assert.equal(r.truncated, true);
    assert.equal(r.totalBytes, 10);
  } finally {
    w.cleanup();
  }
});
