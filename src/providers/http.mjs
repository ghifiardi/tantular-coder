// @ts-check
/**
 * The ONLY place in shipped code that performs network I/O (enforced by
 * scripts/check-forbidden-imports.mjs). Every request:
 *  - passes the egress guard (explicitly authorized origins only);
 *  - refuses redirects (redirect:'manual' + explicit 3xx rejection);
 *  - is bounded by a per-request timeout combined with the caller's (run) signal;
 *  - has a response-size cap;
 *  - never logs headers (credentials) or bodies.
 */
import { ProviderError } from '../core/errors.mjs';
import { redactSecrets } from '../security/redaction/redact.mjs';

/**
 * @param {string} url
 * @param {{ method?: 'GET'|'POST', body?: unknown, headers?: Record<string, string>, signal: AbortSignal, timeoutMs: number,
 *           maxResponseBytes: number, egress: { check(url: string): void } }} opts
 * @returns {Promise<{ json: any, status: number, wallMs: number }>}
 */
export async function requestJson(url, opts) {
  opts.egress.check(url);
  // AbortSignal.timeout requires an integer delay.
  const timeout = AbortSignal.timeout(Math.max(1, Math.floor(Number(opts.timeoutMs) || 1)));
  const signal = AbortSignal.any([opts.signal, timeout]);
  const started = performance.now();
  /** @param {unknown} e */
  const mapAbort = (e) => {
    if (timeout.aborted) return new ProviderError('TIMEOUT', `request timed out after ${opts.timeoutMs} ms`);
    const reason = /** @type {any} */ (opts.signal.reason);
    if (opts.signal.aborted) return reason && reason.name === 'TimeoutError' ? new ProviderError('TIMEOUT', 'run deadline reached') : new ProviderError('CANCELLED', 'request cancelled');
    return new ProviderError('NETWORK', `network error: ${/** @type {Error} */ (e)?.message ?? 'unknown'}`);
  };
  let res;
  try {
    res = await fetch(url, {
      method: opts.method ?? 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...(opts.headers ?? {}) },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      redirect: 'manual',
      signal,
    });
  } catch (e) {
    throw mapAbort(e);
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {});
    throw new ProviderError('REDIRECT_REFUSED', `redirect (${res.status}) refused`, { status: res.status });
  }
  let text;
  try {
    text = await readCapped(res, opts.maxResponseBytes);
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw mapAbort(e);
  }
  const wallMs = performance.now() - started;
  if (res.status < 200 || res.status >= 300) {
    throw new ProviderError('HTTP_ERROR', `HTTP ${res.status}: ${redactSecrets(text.slice(0, 200)).text}`, { status: res.status });
  }
  try {
    return { json: JSON.parse(text), status: res.status, wallMs };
  } catch {
    throw new ProviderError('INVALID_JSON', 'response is not valid JSON', { status: res.status });
  }
}

/**
 * @param {Response} res
 * @param {number} max
 */
async function readCapped(res, max) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new ProviderError('BODY_TOO_LARGE', `response exceeds ${max} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
