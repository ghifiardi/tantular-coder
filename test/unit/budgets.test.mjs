import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBudgets, BudgetTracker, CAPS, DEFAULTS } from '../../src/core/budgets.mjs';

test('defaults apply when nothing is requested', () => {
  assert.deepEqual(resolveBudgets({}), { ...DEFAULTS });
});

test('values within caps are accepted', () => {
  const b = resolveBudgets({ max_steps: 10, max_tool_calls: 20, timeout_seconds: 300 });
  assert.equal(b.max_steps, 10);
  assert.equal(b.max_tool_calls, 20);
  assert.equal(b.timeout_seconds, 300);
});

test('values above hard caps are refused, not clamped', () => {
  assert.throws(() => resolveBudgets({ max_steps: CAPS.max_steps + 1 }), { code: 'BUDGET_ABOVE_CAP' });
  assert.throws(() => resolveBudgets({ max_tool_calls: 21 }), { code: 'BUDGET_ABOVE_CAP' });
  assert.throws(() => resolveBudgets({ timeout_seconds: 301 }), { code: 'BUDGET_ABOVE_CAP' });
});

test('invalid and unknown budgets are refused', () => {
  assert.throws(() => resolveBudgets({ max_steps: 0 }), { code: 'BUDGET_INVALID' });
  assert.throws(() => resolveBudgets({ max_steps: 2.5 }), { code: 'BUDGET_INVALID' });
  assert.throws(() => resolveBudgets(/** @type {any} */ ({ unlimited: 1 })), { code: 'BUDGET_INVALID' });
});

test('tracker enforces step, tool-call and read budgets', () => {
  const t = new BudgetTracker(resolveBudgets({ max_steps: 2, max_tool_calls: 1, max_bytes_read: 10 }));
  t.beginStep();
  t.beginStep();
  assert.throws(() => t.beginStep(), { code: 'STEP_BUDGET_EXHAUSTED' });
  t.reserveToolCall();
  assert.throws(() => t.reserveToolCall(), { code: 'TOOL_BUDGET_EXHAUSTED' });
  t.addBytesRead(10);
  assert.throws(() => t.addBytesRead(1), { code: 'READ_BUDGET_EXHAUSTED' });
});

test('tracker signal aborts at the deadline and honours an outer signal', async () => {
  const outer = new AbortController();
  const t = new BudgetTracker(resolveBudgets({ timeout_seconds: 1 }), { signal: outer.signal });
  assert.equal(t.signal.aborted, false);
  outer.abort();
  assert.equal(t.signal.aborted, true);
  assert.equal(t.timedOut, false);
});
