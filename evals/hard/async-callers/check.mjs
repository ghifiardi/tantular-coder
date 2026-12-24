import test from 'node:test';
import assert from 'node:assert/strict';
import { load, now, orig } from './helpers.mjs';
const { store } = await load('src/store.js');
const users = await load('src/users.js');
const tasks = await load('src/tasks.js');
const points = await load('src/points.js');
const mail = await load('src/mail.js');
const { handle } = await load('src/api.js');
const lost = [];
process.on('unhandledRejection', (e) => lost.push(e));
const U = (id, name, team, active = true) => users.saveUser({ id, name, team, active, mail: `${id}@x` });
await U('a', 'Zul', 'red'); await U('b', 'Ani', 'blue'); await U('c', 'Citra', 'red', false);
for (const [id, title, owner, done] of [['1', 'Write', 'a', false], ['2', 'Test', 'b', false], ['3', 'Check', 'a', true], ['4', 'Plan', 'c', false], ['5', 'Old', 'gone', false], ['6', 'Build', 'a', false]]) await store.put(`task:${id}`, { id, title, owner, done });
const titles = (l) => l.map((t) => t.title);

test('users', async () => {
  assert.deepEqual([await users.displayName('a'), await users.displayName('nobody'), await users.isActive('c'), await users.isActive('nobody')], ['Zul', 'unknown', false, false]);
  await store.put('user:nobody', { id: 'nobody', name: 'Now', team: 'blue', active: true, mail: 'n@x' });
  assert.equal(await users.displayName('nobody'), 'Now', 'a failed lookup must not be remembered');
  await users.saveUser({ id: 'nobody', name: 'New', team: 'blue', active: false, mail: 'n@x' });
  assert.equal(await users.displayName('nobody'), 'New', 'saved means visible');
});
test('tasks', async () => {
  assert.deepEqual(titles(await tasks.openTasks()), ['Write', 'Test', 'Build']);
  assert.deepEqual(titles(await tasks.tasksByOwner()), ['Test', 'Plan', 'Old', 'Build', 'Check', 'Write']);
  assert.deepEqual([await tasks.finish('6'), await tasks.finish('6')], [true, false]);
  assert.equal((await store.get('task:6')).done, true);
});
test('points add up, also for the same user twice', async () => {
  await points.givePoints([{ user: 'a', points: 2 }, { user: 'b', points: 1 }, { user: 'a', points: 3 }]);
  assert.equal((await store.get('user:a')).points, 5);
  assert.deepEqual(await points.teamPoints(), { red: 5, blue: 1 });
  await assert.rejects(async () => points.givePoints([{ user: 'missing', points: 1 }]), /no user:missing/);
});
test('mail', async () => {
  assert.deepEqual(await mail.reminders(), ['a@x', 'b@x']);
  assert.deepEqual([await mail.firstActive(['c', 'missing', 'b', 'a']), await mail.firstActive(['c'])], ['b', null]);
  assert.deepEqual([await mail.everyoneActive(['a', 'b']), await mail.everyoneActive(['a', 'c'])], [true, false]);
  const asked = []; const get = store.get;
  store.get = (k) => { asked.push(k); return get(k); };
  await mail.firstActive(['b', 'never']);
  store.get = get;
  assert.ok(!asked.includes('user:never'), 'users after the first active one are not looked up');
});
test('api', async () => {
  const r = await handle('GET', '/report');
  assert.deepEqual([r.status, r.body.split('\n')], [200, ['2 open', '[ ] Test (Ani)', '[ ] Plan (Citra)', '[ ] Old (unknown)', '[x] Build (Zul)', '[x] Check (Zul)', '[ ] Write (Zul)', 'red: 5', 'blue: 1']]);
  assert.deepEqual(await handle('POST', '/tasks/1/finish'), { status: 200, body: 'finished' });
  assert.deepEqual(await handle('POST', '/tasks/1/finish'), { status: 409, body: 'already finished' });
  assert.deepEqual(await handle('POST', '/tasks/99/finish'), { status: 500, body: 'no task:99' });
  assert.equal((await handle('GET', '/x')).status, 404);
  await new Promise((r2) => setTimeout(r2, 20));
  assert.deepEqual(lost, [], 'a promise was rejected and nobody handled it');
  assert.equal(now('src/store.js'), orig('src/store.js'));
});
