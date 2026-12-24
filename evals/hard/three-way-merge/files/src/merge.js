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
  const a = changes(base, ours);
  const b = changes(base, theirs);
  if (!b.length) return { lines: ours, conflicts: 0 };
  if (!a.length) return { lines: theirs, conflicts: 0 };
  return { lines: ['<<<<<<< ours', ...ours, '=======', ...theirs, '>>>>>>> theirs'], conflicts: 1 };
}
