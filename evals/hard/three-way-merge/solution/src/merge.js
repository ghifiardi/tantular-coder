import { changes } from './changes.js';

/**
 * Combine two versions of a text that both started from `base`. All are arrays of lines and stay unchanged.
 * Returns { lines, conflicts }, where conflicts is the number of conflicts.
 *
 * - A change that only one side made is taken over.
 * - Where both sides made exactly the same change, it is taken over once.
 * - Changes of the two sides that overlap or touch, so that no unchanged base line lies between them, conflict. So do two
 *   different insertions at the same place. A conflict covers all changes that are connected in this way, from the first
 *   changed base line to the last, and shows how each side has that whole part, including what it left unchanged:
 *
 *     <<<<<<< ours
 *     (the lines of ours)
 *     =======
 *     (the lines of theirs)
 *     >>>>>>> theirs
 *
 * - If both sides have the same lines for such a part, it is no conflict and appears once.
 */
export function merge(base, ours, theirs) {
  const all = [changes(base, ours), changes(base, theirs)].flatMap((list, side) => list.map((c) => ({ ...c, side }))).sort((x, y) => x.start - y.start || x.end - y.end);
  const lines = [];
  let conflicts = 0;
  let at = 0;
  for (let i = 0; i < all.length;) {
    const { start } = all[i];
    let { end } = all[i];
    const group = [];
    while (i < all.length && (!group.length || all[i].start <= end)) {
      end = Math.max(end, all[i].end);
      group.push(all[i]);
      i += 1;
    }
    lines.push(...base.slice(at, start));
    at = end;
    const versions = [0, 1].map((side) => {
      const out = [];
      let from = start;
      for (const c of group.filter((g) => g.side === side)) {
        out.push(...base.slice(from, c.start), ...c.lines);
        from = c.end;
      }
      return [...out, ...base.slice(from, end)];
    });
    const sides = new Set(group.map((c) => c.side));
    if (sides.size === 1) lines.push(...versions[group[0].side]);
    else if (versions[0].length === versions[1].length && versions[0].every((l, k) => l === versions[1][k])) lines.push(...versions[0]);
    else {
      conflicts += 1;
      lines.push('<<<<<<< ours', ...versions[0], '=======', ...versions[1], '>>>>>>> theirs');
    }
  }
  lines.push(...base.slice(at));
  return { lines, conflicts };
}
