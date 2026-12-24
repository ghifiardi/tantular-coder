import { findUser, isActive } from './users.js';
import { allTasks } from './tasks.js';

/** The first active user in `ids`, or null. Users after that one are not looked up. */
export async function firstActive(ids) {
  for (const id of ids) if (await isActive(id)) return id;
  return null;
}

export async function everyoneActive(ids) {
  for (const id of ids) if (!(await isActive(id))) return false;
  return true;
}

/** Addresses of the active people with an open task, each once, in the order of the tasks. */
export async function reminders() {
  const owners = [...new Set((await allTasks()).filter((t) => !t.done).map((t) => t.owner))];
  const active = await Promise.all(owners.map(isActive));
  return Promise.all(owners.filter((_, i) => active[i]).map(async (id) => (await findUser(id)).mail));
}
