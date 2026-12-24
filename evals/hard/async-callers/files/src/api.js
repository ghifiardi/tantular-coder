import { finish } from './tasks.js';
import { report } from './report.js';

/** Answers a request with { status, body }. Never throws. */
export function handle(method, path) {
  try {
    if (method === 'GET' && path === '/report') return { status: 200, body: report() };
    const done = /^\/tasks\/([^/]+)\/finish$/.exec(path);
    if (method === 'POST' && done) return finish(done[1]) ? { status: 200, body: 'finished' } : { status: 409, body: 'already finished' };
    return { status: 404, body: 'not found' };
  } catch (e) {
    return { status: 500, body: e.message };
  }
}
