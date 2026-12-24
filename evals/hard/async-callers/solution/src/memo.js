/** Remembers the result of `fn` for each argument. A failed call is not remembered, so that a later one can succeed. */
export function memo(fn) {
  const known = new Map();
  const wrapped = (arg) => {
    if (!known.has(arg)) {
      const result = fn(arg);
      known.set(arg, result);
      result.catch(() => known.get(arg) === result && known.delete(arg));
    }
    return known.get(arg);
  };
  wrapped.forget = (arg) => known.delete(arg);
  return wrapped;
}
