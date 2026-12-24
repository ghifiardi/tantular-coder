import { aktif, FLAG } from '../flags.js';
import { ongkir } from './ongkir.js';
import { ringkasan } from './ringkasan.js';
import { rupiah } from '../rupiah.js';

export function halamanBaru({ keranjang, anggota }) {
  if (!keranjang.length) return 'Keranjang kosong';
  const { jumlah, potongan } = ringkasan(keranjang, anggota);
  const kirim = aktif(FLAG.CHECKOUT) ? ongkir(keranjang) : 0;
  return `Checkout: ${rupiah(jumlah - potongan + kirim)}`;
}
