import { toCsv } from './formats/csv.js';

const name = process.argv[2] ?? 'json';
const { default: other } = await import(`./formats/${name === 'json' ? 'json' : 'text'}.js`);

export const outputs = [toCsv, other];
