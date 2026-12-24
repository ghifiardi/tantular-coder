import { halamanBaru } from './checkout/halaman-baru.js';
import { cari } from './cari.js';
import { tema } from './tema.js';

const rute = {
  '/cari': cari,
  '/checkout': halamanBaru,
  '/tema': tema,
};

export const jalankan = (jalur, data) => (rute[jalur] ? rute[jalur](data) : '404');
