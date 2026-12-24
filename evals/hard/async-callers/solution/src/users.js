import { store } from './store.js';
import { memo } from './memo.js';

export const findUser = memo((id) => store.get(`user:${id}`));

export async function saveUser(user) {
  await store.put(`user:${user.id}`, user);
  findUser.forget(user.id);
}

/** A name to show. Someone who no longer exists is "unknown". */
export async function displayName(id) {
  try {
    return (await findUser(id)).name;
  } catch {
    return 'unknown';
  }
}

export async function isActive(id) {
  try {
    return (await findUser(id)).active === true;
  } catch {
    return false;
  }
}
