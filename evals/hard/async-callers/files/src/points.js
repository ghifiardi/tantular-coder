import { store } from './store.js';
import { findUser, saveUser } from './users.js';

/** Give points: [{ user, points }]. One after the other, because the same user may appear more than once. */
export function givePoints(list) {
  list.forEach(({ user, points }) => {
    const u = findUser(user);
    saveUser({ ...u, points: (u.points ?? 0) + points });
  });
}

/** Points per team, for example { red: 5, blue: 0 }. */
export function teamPoints() {
  return store.keys('user:').reduce((sum, key) => {
    const u = store.get(key);
    return { ...sum, [u.team]: (sum[u.team] ?? 0) + (u.points ?? 0) };
  }, {});
}
