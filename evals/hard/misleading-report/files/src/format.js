/** Rupiah untuk ditampilkan, dibulatkan ke rupiah terdekat: 8250.5 menjadi "Rp8.251". */
export function formatRupiah(n) {
  const digits = String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+$)/g, '.');
  return `${n < 0 ? '-' : ''}Rp${digits}`;
}
