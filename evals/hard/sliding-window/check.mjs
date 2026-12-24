import test from 'node:test';
import assert from 'node:assert/strict';
import { py, changed } from './helpers.mjs';
test('same results as the slow version', () => {
  assert.equal(py(`
import json, random
from logins import Login, distinct_addresses
def slow(logins, window):
    return [len({o.address for o in logins if o.user == l.user and l.time - window <= o.time <= l.time}) for l in logins]
random.seed(4)
ok = distinct_addresses([]) == []
for i in range(400):
    n = random.randrange(1, 40)
    f = (lambda x: x / 4) if i % 3 == 0 else int
    logins = [Login(f(random.randrange(30)), random.choice("ab"), random.choice("wxyz")) for _ in range(n)]
    before = list(logins)
    w = random.choice([0, 1, 5, 100])
    ok = ok and distinct_addresses(logins, w) == slow(logins, w) and logins == before
logins = [Login(t, "u", str(t)) for t in (0, 600, 601, 1200)]
ok = ok and distinct_addresses(logins) == [1, 2, 2, 3] and distinct_addresses(tuple(logins)) == [1, 2, 2, 3]
print(json.dumps(ok))`), true);
});
test('fast, also when one user has nearly all logins in one window', () => {
  const [a, b, c] = py(`
import json, random, time
from logins import Login, distinct_addresses
random.seed(5)
out = []
for users, span in ((2000, 86400), (1, 600), (1, 1)):
    logins = [Login(random.randrange(span), random.randrange(users), random.randrange(50000)) for _ in range(200000)]
    t = time.time(); r = distinct_addresses(logins); assert len(r) == 200000; out.append(time.time() - t)
print(json.dumps(out))`, null, 90_000);
  for (const s of [a, b, c]) assert.ok(s < 15, `took ${s} s`);
  assert.deepEqual(changed(), ['logins.py']);
});
