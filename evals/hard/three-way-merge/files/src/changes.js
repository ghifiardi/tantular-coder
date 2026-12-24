/**
 * What turned `base` into `other`, both arrays of lines: [{ start, end, lines }], in order. The base lines from start up to
 * but not including end were replaced by `lines`. start === end is an insertion before that base line; an empty `lines`
 * is a removal. There is always at least one unchanged base line between two changes.
 */
export function changes(base, other) {
  const n = base.length;
  const m = other.length;
  const len = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) len[i][j] = base[i] === other[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const found = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && base[i] === other[j]) {
      i += 1;
      j += 1;
      continue;
    }
    const start = i;
    const from = j;
    while ((i < n || j < m) && !(i < n && j < m && base[i] === other[j])) {
      if (j >= m || (i < n && len[i + 1][j] >= len[i][j + 1])) i += 1;
      else j += 1;
    }
    found.push({ start, end: i, lines: other.slice(from, j) });
  }
  return found;
}
