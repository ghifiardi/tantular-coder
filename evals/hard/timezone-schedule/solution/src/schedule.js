/**
 * A weekly class is given as { weekday, time, zone }: weekday 0 (Sunday) to 6, time "HH:MM" on the clock of that
 * place, zone an IANA name such as "Asia/Jakarta".
 *
 * nextRun returns the first start strictly after `after` (a Date), as a Date.
 *
 * When the clock is put forward, a time may not exist on that day. The class then starts later by as much as the clock
 * was put forward: 02:30 becomes 03:30 if the clock jumps from 02:00 to 03:00.
 * When the clock is put back, a time may exist twice. The class starts at the first of the two, once.
 */
export function nextRun(after, { weekday, time, zone }) {
  const [hour, minute] = time.split(':').map(Number);
  const local = new Date(after.getTime() + offsetOf(after, zone));
  const days = (weekday - local.getUTCDay() + 7) % 7;
  for (const week of [-7, 0, 7]) {
    const start = instant(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + days + week, hour, minute), zone);
    if (start > after.getTime()) return new Date(start);
  }
  throw new Error('no start found');
}

/** The moment at which the clock in `zone` shows `wall` (written as if it were UTC). */
function instant(wall, zone) {
  // The offsets before and after a change on that day. The one before gives the first of two, and moves a missing time forward.
  const before = offsetOf(new Date(wall - 24 * 3600 * 1000), zone);
  const later = offsetOf(new Date(wall + 24 * 3600 * 1000), zone);
  for (const offset of [before, later]) if (offsetOf(new Date(wall - offset), zone) === offset) return wall - offset;
  return wall - before;
}

/** The next `count` starts. */
export function nextRuns(after, rule, count) {
  const runs = [];
  while (runs.length < count) runs.push(nextRun(runs.at(-1) ?? after, rule));
  return runs;
}

/** How far the clock in `zone` is ahead of UTC at `date`, in milliseconds. */
export function offsetOf(date, zone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(date);
  const p = Object.fromEntries(parts.map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(date.getTime() / 1000) * 1000;
}
