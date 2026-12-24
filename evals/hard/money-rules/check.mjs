import test from 'node:test';
import assert from 'node:assert/strict';
import { py, now, orig } from './helpers.mjs';
const calc = (body, input) => py(`
import json, sys
from kasir import bagi_cicilan, format_rupiah, hitung_faktur
x = json.loads(sys.argv[1])
def gagal(f, *a, **k):
    try: f(*a, **k)
    except ValueError: return True
    return False
${body}`, input);
const faktur = (barang, diskon, pajak) => calc('print(json.dumps(hitung_faktur([tuple(b) for b in x[0]], x[1], x[2])))', [barang, diskon, pajak]);
test('rounding: half goes up, once per invoice', () => {
  assert.deepEqual(faktur([['a', 50, 1]], 0, 1), { baris: [{ nama: 'a', nilai: 50, potongan: 0 }], subtotal: 50, potongan: 0, ppn: 1, total: 51 });
  assert.equal(faktur([['a', 250, 1]], 0, 1).ppn, 3);
  assert.equal(faktur([['a', 4, 1], ['b', 4, 1], ['c', 4, 1]], 0, 11).ppn, 1);
  assert.equal(faktur([['a', 60, 1]], '2.5', 0).potongan, 2);
  assert.equal(faktur([['a', 1000, 1]], '0.35', 0).potongan, 4);
  const f = faktur([['a', 19999, 3], ['b', 7550, 2]], '12.5', '11');
  assert.deepEqual([f.subtotal, f.potongan, f.ppn, f.total], [75097, 9387, 7228, 72938]);
});
test('the discount is divided over the lines', () => {
  const p = (...a) => faktur(...a, 0).baris.map((b) => b.potongan);
  assert.deepEqual(p([['a', 1, 1], ['b', 1, 1], ['c', 1, 1]], 50), [1, 1, 0]);
  assert.deepEqual(p([['a', 100, 1], ['b', 101, 1], ['c', 102, 1]], 10), [10, 10, 10]);
  assert.deepEqual(p([['a', 3, 1], ['b', 9, 1], ['c', 6, 1]], 10), [0, 1, 1]);
  assert.deepEqual(p([['a', 0, 5], ['b', 0, 1]], 10), [0, 0]);
  assert.deepEqual(p([['a', 7, 1], ['gratis', 0, 1], ['b', 7, 1]], 100), [7, 0, 7]);
});
test('always exact, also for very large amounts', () => {
  assert.equal(calc(`
import random
from fractions import Fraction
from math import floor
random.seed(6)
ok = True
for i in range(300):
    big = 10 ** random.choice([2, 5, 18, 25])
    barang = [(str(k), random.randrange(big), random.randrange(1, 9)) for k in range(random.randrange(0, 7))]
    diskon, pajak = random.choice([0, 7, "2.5", "33.33", 100, "0.01"]), random.choice([11, "11", "1.1", 0])
    f = hitung_faktur(barang, diskon, pajak)
    s = sum(h * j for _, h, j in barang)
    r = lambda v: floor(v + Fraction(1, 2))
    pot = r(s * Fraction(str(diskon)) / 100); ppn = r((s - pot) * Fraction(str(pajak)) / 100)
    ok = ok and [f["subtotal"], f["potongan"], f["ppn"], f["total"]] == [s, pot, ppn, s - pot + ppn]
    parts = [b["potongan"] for b in f["baris"]]
    ok = ok and sum(parts) == pot and all(type(v) is int for v in parts + [f["ppn"], f["total"], f["potongan"], f["subtotal"]])
    ok = ok and all(abs(v - Fraction(pot * h * j, s or 1)) < 1 for v, (_, h, j) in zip(parts, barang))
    t, n = random.randrange(big), random.randrange(1, 40)
    c = bagi_cicilan(t, n)
    ok = ok and len(c) == n and sum(c) == t and max(c) - min(c) <= 1 and c == sorted(c, reverse=True) and all(type(v) is int for v in c)
print(json.dumps(ok))`), true);
});
test('format and mistakes', () => {
  assert.deepEqual(calc('print(json.dumps([format_rupiah(v) for v in (0, 999, 1234567, -5000, 12345678901234567890)]))'), ['Rp0', 'Rp999', 'Rp1.234.567', '-Rp5.000', 'Rp12.345.678.901.234.567.890']);
  assert.deepEqual(calc('print(json.dumps([gagal(hitung_faktur, [("a", -1, 1)]), gagal(hitung_faktur, [("a", 1, 0)]), gagal(hitung_faktur, [("a", 1, 1)], 101), gagal(hitung_faktur, [], "-0.5"), gagal(hitung_faktur, [("a", 1, 1)], 0, 100.5 and "100.5"), gagal(bagi_cicilan, -1, 2), gagal(bagi_cicilan, 5, 0), gagal(hitung_faktur, [])]))'), [true, true, true, true, true, true, true, false]);
  assert.deepEqual(calc('print(json.dumps(hitung_faktur([])))'), { baris: [], subtotal: 0, potongan: 0, ppn: 0, total: 0 });
  assert.equal(py(`
import json
from kasir import hitung_faktur
from kasir.struk import cetak
print(json.dumps(cetak(hitung_faktur([("Teh", 8250, 2)], 10))))`), 'Teh: Rp16.500\nPotongan: -Rp1.650\nPPN: Rp1.634\nTotal: Rp16.484');
  assert.equal(now('docs/aturan.md'), orig('docs/aturan.md'));
});
