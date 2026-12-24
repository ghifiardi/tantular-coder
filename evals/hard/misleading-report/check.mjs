import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { load, now, orig } from './helpers.mjs';
const { bacaToko } = await load('src/impor.js');
const { bacaKurs } = await load('src/kurs.js');
const { stokMenipis } = await load('src/stok.js');
const { daftarHarga, nilaiStok } = await load('src/laporan.js');
test('shop files', () => {
  const b = bacaToko('# x\nGaram;1.500;15\nKulkas;4.150.000;1.003\nTeh;8.250,50;40\nPermen;500;1.000.000\nPaku;0,75;7\n');
  assert.deepEqual(b.map((x) => [x.harga, x.stok]), [[1500, 15], [4150000, 1003], [8250.5, 40], [500, 1000000], [0.75, 7]]);
  assert.equal(daftarHarga(b), 'Garam: Rp1.500\nKulkas: Rp4.150.000\nTeh: Rp8.251\nPermen: Rp500\nPaku: Rp1');
  assert.equal(nilaiStok(b.slice(0, 1)), 'Rp22.500');
});
test('the other reader of shop files had the same bug', () => {
  assert.deepEqual([...stokMenipis(['# x', 'Beras;72.500;1.200', 'Teh;8.250,50;40', 'Gula;1;12.000', 'Garam;1.500;15', ''])], ['Teh', 'Garam']);
});
test('bank files still work', () => {
  assert.deepEqual(bacaKurs('USD,"15,750.25"\nKWD,51.500\nJPY,102.123\n'), { USD: 15750.25, KWD: 51.5, JPY: 102.123 });
});
test('the whole program, and nothing that was right is changed', () => {
  const r = spawnSync(process.execPath, ['src/main.js'], { cwd: process.cwd(), encoding: 'utf8' });
  assert.equal(r.stdout, 'Beras 5 kg: Rp72.500\nTeh celup: Rp8.251\nGaram: Rp1.500\nKulkas: Rp4.150.000\nNilai stok: Rp99.802.520\nStok menipis: Teh celup, Garam, Kulkas\nBeras 5 kg: USD 4.60\nTeh celup: USD 0.52\nGaram: USD 0.10\nKulkas: USD 263.49\n');
  for (const f of ['src/format.js', 'src/kurs.js', 'data/toko-contoh.csv', 'data/kurs.csv', 'docs/data.md']) assert.equal(now(f), orig(f), f);
});
