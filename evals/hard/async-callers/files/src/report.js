import { openTasks, tasksByOwner } from './tasks.js';
import { teamPoints } from './points.js';
import { displayName } from './users.js';

const line = (t) => `${t.done ? '[x]' : '[ ]'} ${t.title} (${displayName(t.owner)})`;

export function report() {
  const teams = Object.entries(teamPoints()).map(([team, n]) => `${team}: ${n}`);
  return [`${openTasks().length} open`, ...tasksByOwner().map(line), ...teams].join('\n');
}
