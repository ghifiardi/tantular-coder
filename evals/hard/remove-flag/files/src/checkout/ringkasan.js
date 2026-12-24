import { aktif } from '../flags.js';
import { potonganAnggota } from './potongan-lama.js';
import { potongan } from './potongan.js';

export function ringkasan(keranjang, anggota) {
  const jumlah = keranjang.reduce((n, b) => n + b.harga, 0);
  if (!aktif('checkoutBaru')) return { jumlah, potongan: potonganAnggota(jumlah, anggota) };
  return { jumlah, potongan: potongan(jumlah, anggota) };
}
