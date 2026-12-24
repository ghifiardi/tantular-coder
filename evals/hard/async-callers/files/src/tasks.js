import { store } from './store.js';
import { displayName, isActive } from './users.js';

export const allTasks = () => store.keys('task:').map((k) => store.get(k));

/** Tasks that are not done and belong to someone who is active. */
export const openTasks = () => allTasks().filter((t) => !t.done && isActive(t.owner));

/** Sorted by the owner's name, then by title. */
export const tasksByOwner = () => allTasks().sort((a, b) => displayName(a.owner).localeCompare(displayName(b.owner)) || a.title.localeCompare(b.title));

export function finish(id) {
  const task = store.get(`task:${id}`);
  if (task.done) return false;
  store.put(`task:${id}`, { ...task, done: true });
  return true;
}
