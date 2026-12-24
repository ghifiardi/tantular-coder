/** Price after a discount in percent. */
export function discounted(price, percent) {
  if (!Number.isFinite(price) || price < 0) throw new RangeError('price must be a number of at least 0');
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw new RangeError('percent must be a number from 0 to 100');
  return price - (price * percent) / 100;
}
