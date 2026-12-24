// Memastikan flag di config, docs dan src/flags.js sama.
import { readFileSync } from 'node:fs';
import { FLAG } from '../src/flags.js';

const config = Object.keys(JSON.parse(readFileSync('config/flags.json', 'utf8')));
const docs = [...readFileSync('docs/flags.md', 'utf8').matchAll(/^\| `(\w+)`/gm)].map((m) => m[1]);
const kode = Object.values(FLAG);
const sama = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
if (!sama(config, docs) || !sama(config, kode)) {
  console.error('flag tidak sama', { config, docs, kode });
  process.exit(1);
}
console.log('ok');
