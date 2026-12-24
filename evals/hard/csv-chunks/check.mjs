import test from 'node:test';
import assert from 'node:assert/strict';
import { py, touched } from './helpers.mjs';
const run = (cases) => py(`
import json, sys
from reader import Reader
def read(pieces):
    r, out = Reader(), []
    try:
        for p in pieces: out += r.feed(p)
        return out + r.close()
    except ValueError as e:
        return str(e)
res = []
for text in json.loads(sys.argv[1]):
    whole = read([text])
    others = [read(list(text)), read([text, ""]), read(["", text])] + [read([text[:i], text[i:]]) for i in range(1, len(text))] + [read([text[i:i+3] for i in range(0, len(text), 3)])]
    res.append([whole, all(o == whole for o in others)])
print(json.dumps(res))`, cases);
const good = [
  ['a,b\nc,d\n', [['a', 'b'], ['c', 'd']]], ['a,b', [['a', 'b']]], ['', []], ['\n\n\r\n', []],
  ['a\r\nb\rc\nd', [['a'], ['b'], ['c'], ['d']]], ['a\r\r\nb', [['a'], ['b']]],
  ['"x,1","he said ""hi""",', [['x,1', 'he said "hi"', '']]], ['"a\r\nb",c\r\nd', [['a\r\nb', 'c'], ['d']]],
  ['""\n"",""\n,\n', [[''], ['', ''], ['', '']]], ['a"b,c""d\n', [['a"b', 'c""d']]], [' "a",b', [[' "a"', 'b']]],
  ['\ufeffa,\ufeffb\n', [['a', '\ufeffb']]], ['\ufeff"q"\n', [['q']]], ['""""', [['"']]], [' \n', [[' ']]], ['a,\r', [['a', '']]],
];
test('rows, for every way to split them', () => {
  const got = run(good.map(([t]) => t));
  good.forEach(([t, want], i) => { assert.deepEqual(got[i][0], want, JSON.stringify(t)); assert.ok(got[i][1], `depends on the split: ${JSON.stringify(t)}`); });
});
test('errors name the line on which the row starts', () => {
  const bad = [['"a" ,b', 1], ['a\n\n"b\nc"x', 3], ['x\r\n"open\n\n', 2], ['"a\r\nb"\r\n"c"d', 3], ['"', 1], ['"a""', 1], ['1,"a\nb",2\r"c"\r"d"e\n', 4]];
  const got = run(bad.map(([t]) => t));
  bad.forEach(([t, line], i) => { assert.match(String(got[i][0]), new RegExp(`line ${line}\\b`), JSON.stringify(t)); assert.ok(got[i][1], `depends on the split: ${JSON.stringify(t)}`); });
});
test('rows are returned as soon as they are complete', () => {
  assert.deepEqual(py(`
import json
from reader import Reader
r = Reader()
print(json.dumps([r.feed("a,b\\nc"), r.feed(',"d\\n'), r.feed('e"\\n'), r.close()]))`), [[['a', 'b']], [], [['c', 'd\ne']], []]);
  assert.deepEqual(touched(), ['reader.py']);
});
