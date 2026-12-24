import { pad } from './lib/helpers.js';

export const clock = (h, m) => `${pad(h)}:${pad(m)}`;
