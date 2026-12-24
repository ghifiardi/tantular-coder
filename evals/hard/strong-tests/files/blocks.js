/**
 * Joins time blocks. A block is [start, end]: numbers, from start up to but not including end.
 *
 * - The result is sorted by start, and no two blocks in it overlap or touch: [1, 3] and [3, 5] become [1, 5].
 * - Empty blocks (start equal to end) are left out.
 * - A block whose end is before its start gives a RangeError.
 * - The argument and its blocks are not changed, and the result shares no block with it.
 */
export function join(blocks) {
  for (const [start, end] of blocks) if (end < start) throw new RangeError(`bad block ${start}-${end}`);
  const result = [];
  for (const [start, end] of blocks.filter(([s, e]) => s !== e).sort((a, b) => a[0] - b[0])) {
    const last = result.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else result.push([start, end]);
  }
  return result;
}
