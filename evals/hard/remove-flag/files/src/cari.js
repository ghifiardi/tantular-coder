import { aktif, FLAG } from './flags.js';

export const cari = ({ kata, barang }) => {
  const hasil = barang.filter((b) => b.nama.toLowerCase().includes(kata.toLowerCase()));
  return aktif(FLAG.CARI) ? hasil.map((b) => b.nama).join(', ') : `${hasil.length} hasil`;
};
