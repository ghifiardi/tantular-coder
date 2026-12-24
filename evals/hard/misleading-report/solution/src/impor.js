import { toNumberIndonesia } from './angka.js';

/** Barang dari isi berkas toko: [{ nama, harga, stok }]. */
export function bacaToko(teks) {
  return teks
    .split('\n')
    .filter((baris) => baris.trim() && !baris.startsWith('#'))
    .map((baris) => {
      const [nama, harga, stok] = baris.split(';');
      return { nama, harga: toNumberIndonesia(harga), stok: toNumberIndonesia(stok) };
    });
}
