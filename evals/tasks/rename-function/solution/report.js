import { findUser } from './users.js';

export const report = (ids) => ids.map((id) => findUser(id).name).join(', ');
