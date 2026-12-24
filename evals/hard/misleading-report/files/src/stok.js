import { toNumber } from './angka.js';

/** Membaca berkas toko besar baris demi baris dan mengembalikan nama barang yang stoknya di bawah `batas`. */
export function* stokMenipis(barisBaris, batas = 50) {
  for (const baris of barisBaris) {
    if (!baris.trim() || baris.startsWith('#')) continue;
    const kolom = baris.split(';');
    if (toNumber(kolom[2]) < batas) yield kolom[0];
  }
}
