export const rupiah = (n) => `Rp${String(n).replace(/\B(?=(\d{3})+$)/g, '.')}`;
