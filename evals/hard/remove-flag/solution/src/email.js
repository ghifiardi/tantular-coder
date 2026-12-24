import { rupiah } from './rupiah.js';

export function emailPesanan({ nama, total }) {
  const baris = [`Halo ${nama},`, `Total pesanan: ${rupiah(total)}`, 'Lacak pesanan di halaman Pesanan Saya.'];
  if (total >= 100000) baris.push('Terima kasih atas pesanan besar Anda!');
  return baris.join('\n');
}
