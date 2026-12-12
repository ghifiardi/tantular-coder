// @ts-check
/**
 * Network destination restrictions and inference-locality classification.
 * PROTECTED PATH: changes require human review.
 *
 * Principle: a localhost endpoint does NOT establish that inference stays local. Ollama can expose
 * cloud-backed models (e.g. "glm-5.3:cloud", "qwen3.5:cloud") through its local API, and an
 * OpenAI-compatible server on loopback may be a proxy. Only verified combinations are 'local';
 * everything else requires explicit user authorization.
 */
import { ProviderError, PolicyError } from '../core/errors.mjs';
import { isCloudModelName } from '../providers/capabilities.mjs';

/**
 * @param {string} host hostname without brackets
 * @returns {number[]|null}
 */
function parseIPv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p >= 0 && p <= 255) ? parts : null;
}

/**
 * Classify an endpoint URL.
 * @param {string} urlString
 * @returns {{ url: URL, origin: string, host: string, scope: 'loopback'|'private'|'remote' }}
 */
export function classifyEndpoint(urlString) {
  let url;
  try {
    url = new URL(urlString);
  } catch {
    throw new PolicyError('endpoint-invalid', 'endpoint is not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new PolicyError('endpoint-scheme', 'only http and https endpoints are allowed');
  if (url.username || url.password) throw new PolicyError('endpoint-credentials', 'credentials must not be embedded in endpoint URLs');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const v4 = parseIPv4(host) ?? parseIPv4(host.replace(/^::ffff:/, ''));
  if (host === '0.0.0.0' || host === '::' || (v4 && v4[0] === 0)) throw new PolicyError('endpoint-unspecified', 'unspecified addresses are not valid destinations');
  if (v4 && v4[0] === 169 && v4[1] === 254) throw new PolicyError('endpoint-link-local', 'link-local / metadata addresses are never allowed');
  if (host.startsWith('fe80:')) throw new PolicyError('endpoint-link-local', 'link-local addresses are never allowed');
  /** @type {'loopback'|'private'|'remote'} */
  let scope = 'remote';
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || (v4 && v4[0] === 127)) scope = 'loopback';
  else if (
    (v4 && (v4[0] === 10 || (v4[0] === 172 && v4[1] >= 16 && v4[1] <= 31) || (v4[0] === 192 && v4[1] === 168))) ||
    /^f[cd][0-9a-f]{2}:/.test(host) ||
    /\.(local|internal|lan|home\.arpa)$/.test(host)
  ) {
    scope = 'private';
  }
  return { url, origin: url.origin, host: url.host, scope };
}

/**
 * Determine inference locality for a provider configuration.
 * @param {{ kind: 'mock'|'ollama'|'openai-compatible', baseUrl?: string, model: string,
 *           capabilities?: { cloudBacked?: boolean }, declaredLocality?: string }} cfg
 * @returns {{ locality: import('../providers/provider.mjs').Locality, reason: string, endpointHost: string }}
 */
export function determineLocality(cfg) {
  if (cfg.kind === 'mock') return { locality: 'local', reason: 'in-process mock provider', endpointHost: 'in-process' };
  const ep = classifyEndpoint(String(cfg.baseUrl ?? ''));
  if (isCloudModelName(cfg.model) || cfg.capabilities?.cloudBacked || cfg.declaredLocality === 'remote' || cfg.declaredLocality === 'cloud-backed') {
    return { locality: 'remote', reason: 'cloud-backed model (inference leaves this machine even through a local API)', endpointHost: ep.host };
  }
  if (ep.scope !== 'loopback') return { locality: 'remote', reason: `endpoint is ${ep.scope}, not loopback`, endpointHost: ep.host };
  if (cfg.kind === 'ollama') return { locality: 'local', reason: 'loopback Ollama endpoint with a non-cloud model', endpointHost: ep.host };
  if (cfg.declaredLocality === 'local') return { locality: 'local', reason: 'loopback endpoint declared local by user configuration', endpointHost: ep.host };
  return { locality: 'unverified', reason: 'loopback OpenAI-compatible endpoint may proxy to a remote service', endpointHost: ep.host };
}

/**
 * Egress guard: every outbound request is checked against the explicitly authorized origins.
 */
export class EgressGuard {
  /** @param {string[]} allowedOrigins */
  constructor(allowedOrigins) {
    this.allowed = new Set(allowedOrigins.map((o) => new URL(o).origin));
  }

  /** @param {string} urlString */
  check(urlString) {
    let origin;
    try {
      origin = classifyEndpoint(urlString).origin;
    } catch (e) {
      throw new ProviderError('EGRESS_DENIED', `egress refused: ${/** @type {Error} */ (e).message}`);
    }
    if (!this.allowed.has(origin)) throw new ProviderError('EGRESS_DENIED', `egress to ${origin} is not authorized`, { origin });
  }
}
