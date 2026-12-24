/** Price after a discount in percent. */
export function discounted(price, percent) {
  return price - (price * percent) / 100;
}
