import { getUser } from './users.js';

export const report = (ids) => ids.map((id) => getUser(id).name).join(', ');
