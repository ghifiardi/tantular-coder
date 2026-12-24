import { findUser, isActive } from './users.js';
import { allTasks } from './tasks.js';

/** The first active user in `ids`, or null. Users after that one are not looked up. */
export const firstActive = (ids) => ids.find((id) => isActive(id)) ?? null;

export const everyoneActive = (ids) => ids.every((id) => isActive(id));

/** Addresses of the active people with an open task, each once, in the order of the tasks. */
export function reminders() {
  const owners = new Set(allTasks().filter((t) => !t.done).map((t) => t.owner));
  return [...owners].filter(isActive).map((id) => findUser(id).mail);
}
