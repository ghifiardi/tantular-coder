import { store } from './store.js';
import { memo } from './memo.js';

export const findUser = memo((id) => store.get(`user:${id}`));

export function saveUser(user) {
  store.put(`user:${user.id}`, user);
  findUser.forget(user.id);
}

/** A name to show. Someone who no longer exists is "unknown". */
export function displayName(id) {
  try {
    return findUser(id).name;
  } catch {
    return 'unknown';
  }
}

export function isActive(id) {
  try {
    return findUser(id).active === true;
  } catch {
    return false;
  }
}
