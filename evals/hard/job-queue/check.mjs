import test from 'node:test';
import assert from 'node:assert/strict';
import { load, touched } from './helpers.mjs';
const { Queue } = await load('src/queue.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const deferred = () => { const d = {}; d.promise = new Promise((a, b) => { d.resolve = a; d.reject = b; }); return d; };
const settled = async (p) => { let done = false; p.then(() => (done = true)); await wait(0); await wait(0); return done; };
const lost = []; process.on('unhandledRejection', (e) => lost.push(e));

test('never more than allowed, and the places are used', async () => {
  for (const concurrency of [1, 2, 3]) {
    const q = new Queue({ concurrency, retries: 1, delay: () => 1 });
    let n = 0; let most = 0; let k = 0;
    const job = async () => { n += 1; most = Math.max(most, n); const me = k++; await wait(me % 3); n -= 1; if (me % 4 === 0) throw new Error('x'); return me; };
    const all = Array.from({ length: 20 }, () => q.add(job).catch(() => null));
    q.pause(); q.resume(); q.resume();
    await Promise.all(all); await q.drain();
    assert.equal(most, concurrency);
  }
});
test('values and errors, plain and thrown', async () => {
  const q = new Queue();
  assert.equal(await q.add(() => 7), 7);
  await assert.rejects(q.add(() => { throw new Error('sync'); }), /sync/);
  await assert.rejects(q.add(async () => { throw new Error('async'); }), /async/);
  assert.equal(await Promise.race([q.add(async () => 8), wait(200).then(() => 'the queue has stopped')]), 8);
  let n = 0;
  await assert.rejects(new Queue({ retries: 2 }).add(() => { n += 1; throw new Error(`try ${n}`); }), /try 3/);
  assert.equal(n, 3);
});
test('order: priority, then first come, first served', async () => {
  const q = new Queue(); const order = []; const d = deferred();
  const first = q.add(() => d.promise); await wait(1);
  const rest = [['low', -1], ['a', 0], ['high', 5], ['b', 0], ['high2', 5], ['c', 0]].map(([name, priority]) => q.add(() => void order.push(name), { priority }));
  d.resolve(); await Promise.all([first, ...rest]);
  assert.deepEqual(order, ['high', 'high2', 'a', 'b', 'c', 'low']);
});
test('a retry waits without taking a place and joins the line behind its equals', async () => {
  const q = new Queue({ retries: 1, delay: (n) => 80 * n }); const order = []; let failed = false; const d = deferred();
  const f = q.add(() => { order.push('f'); if (!failed) { failed = true; throw new Error('once'); } return 'ok'; }, { priority: 1 });
  const block = q.add(() => { order.push('block'); return d.promise; }, { priority: 0 });
  await wait(5);
  assert.deepEqual(order, ['f', 'block'], 'the place is free during the delay');
  const more = [q.add(() => void order.push('a'), { priority: 1 }), q.add(() => void order.push('z'), { priority: 0 })];
  await wait(200);
  more.push(q.add(() => void order.push('late'), { priority: 1 }));
  d.resolve();
  assert.equal(await f, 'ok'); await Promise.all([block, ...more]);
  assert.deepEqual(order, ['f', 'block', 'a', 'f', 'late', 'z']);
});
test('delay gets the number of the retry', async () => {
  const seen = [];
  await new Queue({ retries: 3, delay: (n) => { seen.push(n); return 0; } }).add(() => { throw new Error('x'); }).catch(() => {});
  assert.deepEqual(seen, [1, 2, 3]);
});
test('pause', async () => {
  const q = new Queue({ concurrency: 2, retries: 1, delay: () => 80 }); let starts = 0; const d = deferred();
  const running = q.add(async () => { starts += 1; await d.promise; return 'went on'; });
  let bad = 0;
  const again = q.add(() => { bad += 1; if (bad === 1) throw new Error('x'); return 'later'; });
  await wait(1); q.pause();
  const waiting = q.add(() => { starts += 1; });
  d.resolve(); assert.equal(await running, 'went on');
  await wait(200);
  assert.deepEqual([starts, bad], [1, 1], 'nothing starts while paused, not even a retry');
  assert.equal(await settled(q.drain()), false);
  q.resume(); await waiting; assert.equal(await again, 'later');
  const p = new Queue(); const x = p.add(() => { starts = 99; }); p.pause(); await wait(5); p.resume(); await x;
  assert.equal(starts, 99);
});
test('drain', async () => {
  const q = new Queue({ retries: 1, delay: () => 120 });
  assert.equal(await settled(q.drain()), true);
  let n = 0;
  const p = q.add(() => { n += 1; if (n === 1) throw new Error('x'); return n; });
  await wait(2);
  const drained = q.drain(); const second = q.drain();
  assert.equal(await settled(drained), false, 'a job waits for its retry');
  await Promise.all([drained, second]);
  assert.deepEqual([n, await p], [2, 2]);
  let inner = false; const o = new Queue({ concurrency: 2 });
  o.add(async () => { await wait(1); o.add(async () => { await wait(3); inner = true; }); });
  o.add(() => wait(1)); await o.drain();
  assert.equal(inner, true, 'a job added by a job counts');
  o.add(() => Promise.reject(new Error('last'))).catch(() => {}); await o.drain();
  await wait(5);
  assert.deepEqual(lost, []);
  assert.deepEqual(touched(), ['src/queue.js']);
});
