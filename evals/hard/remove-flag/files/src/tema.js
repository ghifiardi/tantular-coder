import { aktif, FLAG } from './flags.js';

export const tema = () => (aktif(FLAG.GELAP) ? 'gelap' : 'terang');
