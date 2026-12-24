import { duration } from './duration.js';

export const line = (name, minutes) => `${name} (${duration(minutes)})`;
export const parse = (text) => {
  const [, h, m] = /(\d+)h (\d+)m/.exec(text) ?? [];
  return Number(h) * 60 + Number(m);
};
