import test from 'node:test';
import assert from 'node:assert/strict';
import { py } from './helpers.mjs';
const run = (cells, ...names) => py(`
import json, sys
from sheet import Sheet
cells, names = json.loads(sys.argv[1])
s = Sheet()
for k, v in cells.items(): s.set(k, v)
print(json.dumps([s.value(n) for n in names]))`, [cells, names]);
const calc = (f, cells = {}) => run({ ...cells, Z9: f }, 'Z9')[0];
const all = (cases, cells) => { for (const [f, want] of cases) assert.deepEqual(calc(f, cells), want, f); };

test('precedence', () => all([['=1+2*3', 7], ['=2^3^2', 512], ['=-2^2', -4], ['=2^-1', 0.5], ['=--3', 3], ['=-(1+2)*2', -6], ['=8/4/2', 1], ['=10-3-2', 5], ['=2*-3', -6], ['=1+1=2', true], ['=1<2', true], ['=2<>2', false], ['=3>=4', false], ['= 1 + 2 ', 3], ['=1.5*2', 3]]));

test('cells and functions', () => {
  const c = { A1: 1, A2: 2.5, B1: 'text', B2: null, A3: '=A1+a2', C1: '=1=1' };
  all([['=A3*2', 7], ['=sum(A1:B3)', 7], ['=SUM(A1:A3, 10, B2)', 17], ['=COUNT(A1:C3)', 3], ['=MIN(A1:B2)', 1], ['=MAX(A1:B3,-1)', 3.5], ['=MAX(D1:D9)', 0], ['=MIN(5,3)', 3], ['=D4+1', 1], ['=D4=0', true], ['=IF(A1>0, 5, 1/0)', 5], ['=IF(0, 1/0, 6)', 6], ['=IF(B2,1,2)', 2], ['=B1="x"', '#ERROR!'], ['=B1=B1', true], ['=B1<>A1', true]], c);
  assert.deepEqual(run(c, 'B1', 'B2', 'D7', 'C1'), ['text', null, null, true]);
});

test('errors', () => {
  const c = { A1: 0, B1: 'text', C1: '=1/A1', D1: '=B1*2', E1: '#DIV/0!' };
  all([['=1/0', '#DIV/0!'], ['=B1+1', '#VALUE!'], ['=(1=1)+1', '#VALUE!'], ['=B1<2', '#VALUE!'], ['=-B1', '#VALUE!'], ['=SUM(B1)', '#VALUE!'], ['=C1+D1', '#DIV/0!'], ['=D1+C1', '#VALUE!'], ['=SUM(A1:D1)', '#DIV/0!'], ['=COUNT(C1:C1)', '#DIV/0!'], ['=IF(C1,1,2)', '#DIV/0!'], ['=IF(1,2,C1)', 2], ['=C1=1', '#DIV/0!'], ['=E1=E1', true], ['=E1+1', '#VALUE!']], c);
  for (const f of ['=', '=1+', '=(1', '=1)', '=1 2', '=FOO(1)', '=IF(1,2)', '=IF(1,2,3,4)', '=A1:B2', '=A1:B2+1', '=SUM()', '=*2', '=1+*2', '=$', '=SUM(1,)', '=IF(A1:B1,1,2)']) assert.equal(calc(f, c), '#ERROR!', f);
});

test('cycles', () => {
  const c = { A1: '=B1+1', B1: '=C1', C1: '=A1', D1: '=A1*2', E1: '=E1', F1: '=IF(1, 3, F1)', G1: '=SUM(G1:G2)', H1: '=5' };
  assert.deepEqual(run(c, 'D1', 'A1', 'B1', 'C1', 'E1', 'F1', 'G1', 'H1'), ['#CYCLE!', '#CYCLE!', '#CYCLE!', '#CYCLE!', '#CYCLE!', 3, '#CYCLE!', 5]);
  assert.deepEqual(run(c, 'B1', 'A1', 'D1'), ['#CYCLE!', '#CYCLE!', '#CYCLE!']);
});

test('fast, and never out of date', () => {
  const c = { A1: 1 };
  for (let i = 2; i <= 60; i += 1) c[`A${i}`] = `=A${i - 1}+A${i - 1}`;
  assert.deepEqual(run(c, 'A60'), [2 ** 59]);
  assert.deepEqual(py(`
import json
from sheet import Sheet
s = Sheet(); s.set("A1", 1); s.set("B1", "=A1*2"); s.set("C1", "=B1+1")
r = [s.value("C1")]; s.set("A1", 5); r.append(s.value("C1")); s.set("B1", "=C1"); r.append(s.value("C1")); s.set("B1", None); r.append(s.value("C1"))
print(json.dumps(r))`), [3, 11, '#CYCLE!', 1]);
});
