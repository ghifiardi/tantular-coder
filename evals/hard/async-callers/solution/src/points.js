import { store } from './store.js';
import { findUser, saveUser } from './users.js';

/** Give points: [{ user, points }]. One after the other, because the same user may appear more than once. */
export async function givePoints(list) {
  for (const { user, points } of list) {
    const u = await findUser(user);
    await saveUser({ ...u, points: (u.points ?? 0) + points });
  }
}

/** Points per team, for example { red: 5, blue: 0 }. */
export async function teamPoints() {
  const sum = {};
  for (const u of await Promise.all((await store.keys('user:')).map((k) => store.get(k)))) sum[u.team] = (sum[u.team] ?? 0) + (u.points ?? 0);
  return sum;
}
