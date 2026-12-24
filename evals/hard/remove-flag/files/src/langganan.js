import { potonganAnggota } from './checkout/potongan-lama.js';
import { rupiah } from './rupiah.js';

export const hargaLangganan = (harga, anggota) => rupiah(harga - potonganAnggota(harga, anggota));
