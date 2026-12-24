/** Gratis mulai dari tiga barang. */
export const ongkir = (keranjang) => (keranjang.length >= 3 ? 0 : 12000);
