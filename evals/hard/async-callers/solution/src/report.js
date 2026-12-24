import { openTasks, tasksByOwner } from './tasks.js';
import { teamPoints } from './points.js';
import { displayName } from './users.js';

const line = async (t) => `${t.done ? '[x]' : '[ ]'} ${t.title} (${await displayName(t.owner)})`;

export async function report() {
  const teams = Object.entries(await teamPoints()).map(([team, n]) => `${team}: ${n}`);
  const lines = await Promise.all((await tasksByOwner()).map(line));
  return [`${(await openTasks()).length} open`, ...lines, ...teams].join('\n');
}
