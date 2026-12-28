import test from 'node:test';
import assert from 'node:assert/strict';
import { nextRepair } from '../../src/agent/selective.mjs';
test('selective never replaces a passing answer and stops after four attempts', () => {
  for (const n of [1,2,3,4]) assert.equal(nextRepair(n,true,'selective'),null);
  assert.equal(nextRepair(2,false,'base'),null);
  assert.equal(nextRepair(1,false,'base'),nextRepair(1,false,'selective'));
  assert.match(nextRepair(3,false,'selective'),/boundary case/);
  for(const m of ['selective','base','plain','full']) assert.equal(nextRepair(4,false,m),null);
});
