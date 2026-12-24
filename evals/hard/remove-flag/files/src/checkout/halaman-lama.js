import { ongkirLama } from './ongkir-lama.js';
import { potonganAnggota } from './potongan-lama.js';
import { rupiah } from '../rupiah.js';

export function halamanLama({ keranjang, anggota }) {
  const jumlah = keranjang.reduce((n, b) => n + b.harga, 0);
  return `Langkah 1 dari 3: ${rupiah(jumlah - potonganAnggota(jumlah, anggota) + ongkirLama(keranjang))}`;
}
