import { potongan } from './potongan.js';

export function ringkasan(keranjang, anggota) {
  const jumlah = keranjang.reduce((n, b) => n + b.harga, 0);
  return { jumlah, potongan: potongan(jumlah, anggota) };
}
