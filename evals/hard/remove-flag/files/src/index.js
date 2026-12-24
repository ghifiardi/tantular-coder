import { aktif, FLAG } from './flags.js';
import { halamanLama } from './checkout/halaman-lama.js';
import { halamanBaru } from './checkout/halaman-baru.js';
import { cari } from './cari.js';
import { tema } from './tema.js';

const rute = {
  '/cari': cari,
  '/checkout': aktif(FLAG.CHECKOUT) ? halamanBaru : halamanLama,
  '/tema': tema,
};
if (!aktif(FLAG.CHECKOUT)) rute['/checkout/langkah-2'] = halamanLama;

export const jalankan = (jalur, data) => (rute[jalur] ? rute[jalur](data) : '404');
