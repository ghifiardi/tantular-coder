import { store } from './store.js';
import { displayName, isActive } from './users.js';

export const allTasks = async () => Promise.all((await store.keys('task:')).map((k) => store.get(k)));

/** Tasks that are not done and belong to someone who is active. */
export async function openTasks() {
  const tasks = await allTasks();
  const active = await Promise.all(tasks.map((t) => isActive(t.owner)));
  return tasks.filter((t, i) => !t.done && active[i]);
}

/** Sorted by the owner's name, then by title. */
export async function tasksByOwner() {
  const named = await Promise.all((await allTasks()).map(async (t) => ({ t, name: await displayName(t.owner) })));
  return named.sort((a, b) => a.name.localeCompare(b.name) || a.t.title.localeCompare(b.t.title)).map(({ t }) => t);
}

export async function finish(id) {
  const task = await store.get(`task:${id}`);
  if (task.done) return false;
  await store.put(`task:${id}`, { ...task, done: true });
  return true;
}
