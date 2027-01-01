import test from 'node:test';
import assert from 'node:assert/strict';
import { Deadline } from '../../src/core/deadline.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('the signal aborts with a TimeoutError once the time is spent', async () => {
  const d = new Deadline(30);
  await sleep(80);
  assert.equal(d.signal.aborted, true);
  assert.equal(d.signal.reason.name, 'TimeoutError');
  assert.ok(d.remainingMs() <= 0);
});

test('waiting for the operator costs no time, and the timer goes on with what was left', async () => {
  const d = new Deadline(400);
  for (let i = 0; i < 3; i += 1) assert.equal(await d.whileWaiting(async () => { await sleep(200); return 'yes'; }), 'yes');
  assert.equal(d.signal.aborted, false, '600 ms of waiting did not spend 400 ms');
  assert.ok(d.remainingMs() > 200);
  await sleep(600);
  assert.equal(d.signal.aborted, true, 'the run itself is still limited');
});

test('one question waits no longer than the limit, and a late answer ends the run', async () => {
  const d = new Deadline(50);
  await d.whileWaiting(() => new Promise((resolve, reject) => {
    const tooLong = setTimeout(() => reject(new Error('the question was never given up')), 5000);
    d.signal.addEventListener('abort', () => { clearTimeout(tooLong); resolve(undefined); });
  }));
  assert.equal(d.signal.aborted, true);
});

test('by the clock alone: a late answer counts in full, and a failed question is still accounted for', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const d = new Deadline(1000);
  now += 300;
  await d.whileWaiting(async () => { now += 999; });
  assert.equal(d.remainingMs(), 700);
  await assert.rejects(d.whileWaiting(async () => { now += 500; throw new Error('closed'); }), /closed/);
  assert.equal(d.remainingMs(), 700);
  await d.whileWaiting(async () => { now += 1000; });
  assert.equal(d.remainingMs(), -300);
});
