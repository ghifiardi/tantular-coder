/** Membaca angka dari teks, misalnya "15,750.25". Teks yang bukan angka menjadi NaN. */
export function toNumber(text) {
  const t = text.trim().replaceAll(',', '');
  return t === '' ? NaN : Number(t);
}

/** Membaca angka berbentuk Indonesia, misalnya "1.250.000,50". */
export const toNumberIndonesia = (text) => toNumber(text.replaceAll('.', '').replace(',', '.'));
