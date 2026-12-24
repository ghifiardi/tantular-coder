import { readFileSync } from 'node:fs';
import { bacaToko } from './impor.js';
import { bacaKurs } from './kurs.js';
import { stokMenipis } from './stok.js';
import { daftarHarga, hargaAsing, nilaiStok } from './laporan.js';

const teks = readFileSync(process.argv[2] ?? 'data/toko-contoh.csv', 'utf8');
const barang = bacaToko(teks);
console.log(daftarHarga(barang));
console.log(`Nilai stok: ${nilaiStok(barang)}`);
console.log(`Stok menipis: ${[...stokMenipis(teks.split('\n'))].join(', ')}`);
console.log(hargaAsing(barang, bacaKurs(readFileSync('data/kurs.csv', 'utf8')), 'USD'));
