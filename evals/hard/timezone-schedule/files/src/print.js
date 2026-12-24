import { nextRuns } from './schedule.js';

const show = (d, zone) => new Intl.DateTimeFormat('id-ID', { timeZone: zone, dateStyle: 'full', timeStyle: 'short' }).format(d);

export const upcoming = (rule, count = 4, after = new Date()) => nextRuns(after, rule, count).map((d) => show(d, rule.zone));
