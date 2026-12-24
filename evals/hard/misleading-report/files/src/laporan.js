import { formatRupiah } from './format.js';

export const daftarHarga = (barang) => barang.map((b) => `${b.nama}: ${formatRupiah(b.harga)}`).join('\n');

export const nilaiStok = (barang) => formatRupiah(barang.reduce((jumlah, b) => jumlah + b.harga * b.stok, 0));

/** Harga dalam mata uang lain, dua angka desimal. */
export const hargaAsing = (barang, kurs, kode) => barang.map((b) => `${b.nama}: ${kode} ${(b.harga / kurs[kode]).toFixed(2)}`).join('\n');
