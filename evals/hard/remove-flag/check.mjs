import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { load, now, orig, exists, changed } from './helpers.mjs';
const { jalankan } = await load('src/index.js');
const { emailPesanan } = await load('src/email.js');
const { hargaLangganan } = await load('src/langganan.js');
const b = (...h) => h.map((harga) => ({ harga }));
test('everything behaves as it did with the flag on', () => {
  assert.equal(jalankan('/checkout', { keranjang: b(50000, 20000), anggota: true }), 'Checkout: Rp75.000');
  assert.equal(jalankan('/checkout', { keranjang: b(10000, 10000, 10000), anggota: false }), 'Checkout: Rp30.000');
  assert.equal(jalankan('/checkout', { keranjang: [] }), 'Keranjang kosong');
  assert.equal(jalankan('/checkout/langkah-2', { keranjang: [] }), '404');
  assert.equal(jalankan('/cari', { kata: 'te', barang: [{ nama: 'Teh' }, { nama: 'Kopi' }] }), 'Teh');
  assert.equal(jalankan('/tema'), 'terang');
  assert.equal(emailPesanan({ nama: 'Ani', total: 100000 }), 'Halo Ani,\nTotal pesanan: Rp100.000\nLacak pesanan di halaman Pesanan Saya.\nTerima kasih atas pesanan besar Anda!');
  assert.equal(emailPesanan({ nama: 'Ani', total: 5000 }).split('\n').length, 3);
  assert.equal(hargaLangganan(30000, true), 'Rp25.000');
});
test('the flag and what only it used are gone', () => {
  for (const f of ['halaman-lama', 'ongkir-lama', 'zona-lama']) assert.equal(exists(`src/checkout/${f}.js`), false, f);
  assert.equal(exists('src/checkout/potongan-lama.js'), true, 'subscriptions use it');
  const gone = ['src/checkout/halaman-lama.js', 'src/checkout/ongkir-lama.js', 'src/checkout/zona-lama.js'];
  assert.deepEqual(changed(), ['config/flags.json', 'docs/flags.md', 'src/checkout/halaman-baru.js', ...gone, 'src/checkout/ringkasan.js', 'src/email.js', 'src/flags.js', 'src/index.js'].sort());
  for (const f of changed().filter(exists)) {
    assert.ok(!/checkoutBaru|FLAG\.CHECKOUT|\bCHECKOUT\b|halamanLama|potonganAnggota/.test(now(f)), f);
    if (!f.endsWith('.js') || f === 'src/flags.js') continue;
    for (const [, names] of now(f).matchAll(/^import \{([^}]*)\}/gm)) for (const n of names.split(',').map((x) => x.trim()).filter(Boolean)) assert.ok(now(f).split(new RegExp(`\\b${n}\\b`)).length > 2, `${f} imports ${n} but does not use it`);
  }
});
test('the other flags stay, and the project check passes', () => {
  assert.deepEqual(JSON.parse(now('config/flags.json')), { pencarianCepat: true, modeGelap: false });
  assert.equal(spawnSync(process.execPath, ['scripts/periksa-flag.mjs'], { cwd: process.cwd() }).status, 0);
  assert.equal(now('src/langganan.js'), orig('src/langganan.js'));
});
