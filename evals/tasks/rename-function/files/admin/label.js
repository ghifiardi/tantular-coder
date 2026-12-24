import * as users from '../users.js';

// getUser never throws, so an unknown id is shown as it is.
export const label = (id) => `admin: ${users.getUser(id).name}`;
