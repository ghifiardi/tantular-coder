import test from 'node:test';
import assert from 'node:assert/strict';
import { load, now, changed } from './helpers.mjs';
test('renamed everywhere', async () => {
  assert.equal((await load('report.js')).report([1, 2]), 'user-1, user-2');
  assert.equal((await load('admin/label.js')).label(3), 'admin: user-3');
  const users = await load('users.js');
  assert.deepEqual(Object.keys(users), ['findUser']);
  for (const f of ['users.js', 'report.js', 'admin/label.js']) assert.ok(!/getUser/.test(now(f)), f);
  assert.deepEqual(changed(), ['admin/label.js', 'report.js', 'users.js']);
});
