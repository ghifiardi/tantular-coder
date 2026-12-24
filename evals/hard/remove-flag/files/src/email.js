import { aktif, FLAG } from './flags.js';
import { rupiah } from './rupiah.js';

export function emailPesanan({ nama, total }) {
  const baris = [`Halo ${nama},`, `Total pesanan: ${rupiah(total)}`];
  if (aktif(FLAG.CHECKOUT)) {
    baris.push('Lacak pesanan di halaman Pesanan Saya.');
  } else {
    baris.push('Balas email ini untuk melacak pesanan.');
  }
  if (aktif(FLAG.CHECKOUT) && total >= 100000) baris.push('Terima kasih atas pesanan besar Anda!');
  return baris.join('\n');
}
