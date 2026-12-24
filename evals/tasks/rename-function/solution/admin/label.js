import * as users from '../users.js';

// findUser never throws, so an unknown id is shown as it is.
export const label = (id) => `admin: ${users.findUser(id).name}`;
