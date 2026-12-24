import test from 'node:test';
import assert from 'node:assert/strict';
import { load, changed } from './helpers.mjs';
const { nextRun, nextRuns } = await load('src/schedule.js');
const rule = (weekday, time, zone) => ({ weekday, time, zone });
const runs = (after, r, n) => nextRuns(new Date(after), r, n).map((d) => d.toISOString());
const one = (after, r) => nextRun(new Date(after), r).toISOString();
const NY = 'America/New_York';

test('places without daylight saving time', () => {
  const j = rule(1, '08:00', 'Asia/Jakarta');
  assert.deepEqual(runs('2026-01-05T00:00:00Z', j, 2), ['2026-01-05T01:00:00.000Z', '2026-01-12T01:00:00.000Z']);
  assert.equal(one('2026-01-05T01:00:00Z', j), '2026-01-12T01:00:00.000Z', 'strictly after');
  assert.equal(one('2026-01-05T00:59:59.999Z', j), '2026-01-05T01:00:00.000Z');
  assert.equal(one('2026-01-05T09:00:00Z', j), '2026-01-12T01:00:00.000Z', 'later on the same day');
  assert.equal(one('2025-12-31T23:00:00Z', rule(4, '05:15', 'Asia/Kathmandu')), '2025-12-31T23:30:00.000Z');
  assert.equal(one('2025-12-31T10:30:00Z', rule(4, '00:30', 'Pacific/Kiritimati')), '2026-01-07T10:30:00.000Z');
});
test('the clock time stays the same across a change', () => {
  assert.deepEqual(runs('2026-03-01T00:00:00Z', rule(1, '08:00', NY), 3), ['2026-03-02T13:00:00.000Z', '2026-03-09T12:00:00.000Z', '2026-03-16T12:00:00.000Z']);
  assert.deepEqual(runs('2026-10-26T00:00:00Z', rule(1, '08:00', NY), 2), ['2026-10-26T12:00:00.000Z', '2026-11-02T13:00:00.000Z']);
  assert.equal(one('2026-03-08T05:30:00Z', rule(0, '08:00', NY)), '2026-03-08T12:00:00.000Z', 'asked before the change, on the day itself');
  assert.equal(one('2026-11-01T04:30:00Z', rule(0, '23:30', NY)), '2026-11-02T04:30:00.000Z');
});
test('a time that does not exist', () => {
  assert.deepEqual(runs('2026-03-02T00:00:00Z', rule(0, '02:30', NY), 2), ['2026-03-08T07:30:00.000Z', '2026-03-15T06:30:00.000Z']);
  assert.equal(one('2026-03-08T07:15:00Z', rule(0, '02:30', NY)), '2026-03-08T07:30:00.000Z');
  assert.equal(one('2026-03-08T07:30:00Z', rule(0, '02:30', NY)), '2026-03-15T06:30:00.000Z');
  assert.equal(one('2026-10-01T00:00:00Z', rule(0, '02:15', 'Australia/Lord_Howe')), '2026-10-03T15:45:00.000Z', 'half an hour');
  assert.equal(one('2026-03-23T00:00:00Z', rule(0, '02:00', 'Europe/Berlin')), '2026-03-29T01:00:00.000Z');
});
test('a time that exists twice', () => {
  assert.deepEqual(runs('2026-10-26T00:00:00Z', rule(0, '01:30', NY), 2), ['2026-11-01T05:30:00.000Z', '2026-11-08T06:30:00.000Z']);
  assert.equal(one('2026-11-01T05:30:00Z', rule(0, '01:30', NY)), '2026-11-08T06:30:00.000Z', 'not the second one');
  assert.equal(one('2026-11-01T06:00:00Z', rule(0, '01:30', NY)), '2026-11-08T06:30:00.000Z', 'not the second one, asked in between');
  assert.equal(one('2026-04-01T00:00:00Z', rule(0, '01:45', 'Australia/Lord_Howe')), '2026-04-04T14:45:00.000Z');
});
test('only the schedule changed', () => assert.deepEqual(changed(), ['src/schedule.js']));
