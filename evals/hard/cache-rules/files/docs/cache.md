# Cache

`new Cache({ max, ttl, stale, now })`

- `max`: how many entries it holds. Default: no limit.
- `ttl`: milliseconds that an entry stays **fresh**. Default: forever. At an age of exactly `ttl` it is no longer fresh.
- `stale`: milliseconds after that during which it is **stale**. Default: 0. After `ttl + stale` it is **expired**.
- `now`: a function that returns the time in milliseconds. Default: `Date.now`.

The age counts from the moment the value was stored.

## Methods

- `set(key, value)` stores a value.
- `get(key)` returns the value if it is fresh, otherwise `undefined`.
- `peek(key)` is `get`, but does not count as use.
- `has(key)` says whether the entry is fresh. It does not count as use. `undefined` is a value like any other.
- `delete(key)` removes an entry.
- `size` is the number of entries that are not expired.
- `fetch(key, load)` always returns a promise:
  - Fresh: the stored value. `load` is not called.
  - Stale: the stored value, at once. `load(key)` runs in the background, and its result replaces the value. If it fails,
    the entry stays as it was and nobody is told.
  - Missing or expired: the result of `load(key)`, which is stored. If it fails, every caller that waits gets the
    error, nothing is stored, and the next `fetch` tries again.
  - While a load for a key is running, no second load for that key starts.
  - `load` may return a plain value or a promise, and may throw.
  - If `set` or `delete` is called for the key while its load is running, that call wins: callers that wait still get
    the loaded value, but it is not stored.

## When the cache is full

Storing a new key when there are already `max` entries removes one: an expired entry if there is one, otherwise the
least recently used. `set`, a `get` that finds a fresh value, and a `fetch` that returns a stored value count as use.
