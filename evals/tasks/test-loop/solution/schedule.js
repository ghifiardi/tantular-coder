import { duration } from './duration.js';

export const line = (name, minutes) => `${name} (${duration(minutes)})`;
export const parse = (text) => {
  const h = /(\d+)h/.exec(text)?.[1] ?? 0;
  const m = /(\d+)m/.exec(text)?.[1] ?? 0;
  return Number(h) * 60 + Number(m);
};
