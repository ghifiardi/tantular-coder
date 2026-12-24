import { ongkir } from './ongkir.js';
import { ringkasan } from './ringkasan.js';
import { rupiah } from '../rupiah.js';

export function halamanBaru({ keranjang, anggota }) {
  if (!keranjang.length) return 'Keranjang kosong';
  const { jumlah, potongan } = ringkasan(keranjang, anggota);
  return `Checkout: ${rupiah(jumlah - potongan + ongkir(keranjang))}`;
}
