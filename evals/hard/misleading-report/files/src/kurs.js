import { toNumber } from './angka.js';

/** Kurs dari isi berkas bank: { USD: 15750.25, ... }. */
export function bacaKurs(teks) {
  const kurs = {};
  for (const baris of teks.split('\n').filter(Boolean)) {
    const [, kode, nilai] = /^(\w+),"?([^"]*)"?$/.exec(baris);
    kurs[kode] = toNumber(nilai);
  }
  return kurs;
}
