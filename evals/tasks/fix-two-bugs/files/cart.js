import { add } from './math.js';

export function total(items) {
  let sum = 0;
  for (let i = 1; i < items.length; i++) sum = add(sum, items[i].price * items[i].quantity);
  return sum;
}
