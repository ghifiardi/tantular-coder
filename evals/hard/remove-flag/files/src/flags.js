import { readFileSync } from 'node:fs';

const flags = JSON.parse(readFileSync(new URL('../config/flags.json', import.meta.url), 'utf8'));

export const FLAG = { CARI: 'pencarianCepat', CHECKOUT: 'checkoutBaru', GELAP: 'modeGelap' };

export function aktif(nama) {
  if (!(nama in flags)) throw new Error(`flag tidak dikenal: ${nama}`);
  return flags[nama];
}
