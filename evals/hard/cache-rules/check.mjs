import test from 'node:test';
import assert from 'node:assert/strict';
import { load, changed } from './helpers.mjs';
const { Cache } = await load('src/cache.js');
const { createLookup } = await load('src/lookup.js');
const tick = () => new Promise((r) => setImmediate(r));
const setup = (o) => { const c = { t: 0 }; c.cache = new Cache({ now: () => c.t, ...o }); return c; };
const deferred = () => { const d = {}; d.promise = new Promise((a, b) => { d.resolve = a; d.reject = b; }); return d; };

test('fresh, stale and expired', () => {
  const s = setup({ ttl: 10, stale: 5 });
  s.cache.set('a', 1);
  s.t = 9;
  assert.deepEqual([s.cache.get('a'), s.cache.has('a'), s.cache.size], [1, true, 1]);
  s.t = 10;
  assert.deepEqual([s.cache.get('a'), s.cache.peek('a'), s.cache.has('a'), s.cache.size], [undefined, undefined, false, 1]);
  s.t = 15;
  assert.equal(s.cache.size, 0);
  s.cache.set('u', undefined);
  assert.equal(s.cache.has('u'), true);
});

test('least recently used goes first, expired entries before that', () => {
  const s = setup({ max: 2 });
  s.cache.set('a', 1); s.cache.set('b', 2); s.cache.get('a'); s.cache.peek('b'); s.cache.has('b'); s.cache.set('c', 3);
  assert.deepEqual([s.cache.has('a'), s.cache.has('b'), s.cache.has('c')], [true, false, true]);
  s.cache.set('a', 9); // replacing a key removes nothing and is a use
  assert.equal(s.cache.size, 2);
  s.cache.set('d', 4);
  assert.deepEqual([s.cache.peek('a'), s.cache.has('c'), s.cache.has('d')], [9, false, true]);
  const e = setup({ max: 2, ttl: 10 });
  e.cache.set('old', 1); e.t = 5; e.cache.set('new', 2); e.cache.get('old'); // old was used last, but expires first
  e.t = 12; e.cache.set('x', 3);
  assert.deepEqual([e.cache.has('new'), e.cache.has('x')], [true, true]);
});

test('fetch: one load at a time, stored values, undefined', async () => {
  const s = setup({ ttl: 10 });
  const d = deferred(); let n = 0;
  const l = (k) => { n += 1; assert.equal(k, 'k'); return d.promise; };
  const both = Promise.all([s.cache.fetch('k', l), s.cache.fetch('k', l)]);
  await tick(); s.t = 7; d.resolve('v');
  assert.deepEqual([await both, n], [['v', 'v'], 1]);
  s.t = 16; // stored at 7
  assert.equal(await s.cache.fetch('k', l), 'v');
  assert.equal(n, 1);
  let u = 0;
  await s.cache.fetch('u', () => { u += 1; }); await s.cache.fetch('u', () => { u += 1; });
  assert.equal(u, 1);
});

test('fetch: failures', async () => {
  const s = setup({});
  let n = 0;
  const bad = () => { n += 1; throw new Error(`no ${n}`); };
  const p = s.cache.fetch('k', bad);
  assert.ok(p instanceof Promise);
  await assert.rejects(p, /no 1/);
  await assert.rejects(s.cache.fetch('k', async () => bad()), /no 2/);
  assert.equal(s.cache.size, 0);
  assert.equal(await s.cache.fetch('k', () => 5), 5);
});

test('fetch: stale values are returned at once and refreshed once', async () => {
  const s = setup({ ttl: 10, stale: 100 });
  s.cache.set('k', 'old'); s.t = 20;
  const d = deferred(); let n = 0;
  const l = () => { n += 1; return d.promise; };
  assert.deepEqual([await s.cache.fetch('k', l), await s.cache.fetch('k', l), n], ['old', 'old', 1]);
  d.resolve('new'); await tick();
  assert.equal(s.cache.get('k'), 'new');
  s.t = 40;
  const lost = []; const on = (e) => lost.push(e);
  process.on('unhandledRejection', on);
  assert.equal(await s.cache.fetch('k', () => { throw new Error('sync'); }), 'new');
  await tick();
  assert.equal(await s.cache.fetch('k', async () => { throw new Error('async'); }), 'new');
  await tick(); await tick();
  process.off('unhandledRejection', on);
  assert.deepEqual(lost, []);
  assert.equal(await s.cache.fetch('k', () => 'again'), 'new');
  await tick();
  assert.equal(s.cache.get('k'), 'again');
});

test('set and delete win over a running load', async () => {
  const s = setup({});
  const a = deferred();
  const p = s.cache.fetch('k', () => a.promise); await tick();
  s.cache.set('k', 'mine'); a.resolve('loaded');
  assert.equal(await p, 'loaded');
  assert.equal(s.cache.get('k'), 'mine');
  const b = deferred();
  const q = s.cache.fetch('z', () => b.promise); await tick();
  s.cache.delete('z'); b.resolve('loaded');
  assert.equal(await q, 'loaded');
  assert.equal(s.cache.has('z'), false);
});

test('lookup still works, and only the cache changed', async () => {
  let n = 0;
  const l = createLookup(async (id) => { n += 1; return id * 2; });
  assert.deepEqual([await l.find(2), await l.find(2), n], [4, 4, 1]);
  l.forget(2);
  await l.find(2);
  assert.equal(n, 2);
  assert.deepEqual(changed(), ['src/cache.js']);
});
