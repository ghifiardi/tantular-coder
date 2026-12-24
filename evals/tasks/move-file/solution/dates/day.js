import { pad } from '../lib/helpers.js';

export const day = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
