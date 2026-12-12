// Loopback-only HTTP test server (trusted test fixture; never contacts real providers).
import http from 'node:http';

/**
 * @param {(req: { method: string, url: string, headers: object, body: any }, res: http.ServerResponse) => void | Promise<void>} handler
 */
export async function startServer(handler) {
  /** @type {any[]} */
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      const entry = { method: req.method, url: req.url, headers: req.headers, body };
      requests.push(entry);
      try {
        await handler(entry, res);
      } catch (e) {
        res.writeHead(500).end(String(e));
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  };
}

/** @param {http.ServerResponse} res @param {unknown} obj @param {number} [status] */
export function sendJson(res, obj, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(obj));
}
