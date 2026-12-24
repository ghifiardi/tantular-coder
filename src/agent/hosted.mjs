// @ts-check
/**
 * A model on the operator's own server (for example a hosted GPU), reached through the Ollama API or an
 * OpenAI-compatible API (vLLM, llama.cpp, gateways). Always treated as remote, also on loopback, where
 * the address is usually a tunnel.
 */
import { withTextCalls } from './text-calls.mjs';
import { OllamaProvider } from '../providers/ollama.mjs';
import { OpenAICompatibleProvider } from '../providers/openai-compatible.mjs';
import { EgressGuard, classifyEndpoint } from '../security/egress.mjs';
import { TantularError } from '../core/errors.mjs';

/** Refuse an address that would carry code or a key unencrypted over the internet. Setup asks this before it sends anything. @param {string} address */
export function checkHostedAddress(address) {
  const ep = classifyEndpoint(address);
  if (ep.url.protocol !== 'https:' && ep.scope === 'remote') throw new TantularError('HOSTED_INSECURE', 'this address would send your code and key unencrypted over the internet: use https, or an SSH tunnel to a 127.0.0.1 address');
}

/**
 * @param {{ kind: 'ollama'|'openai-compatible', baseUrl: string, model: string, apiKeyEnv?: string, reasoning: string, maxResponseBytes: number }} o
 */
export function createHostedProvider(o) {
  checkHostedAddress(o.baseUrl);
  if (o.apiKeyEnv && !process.env[o.apiKeyEnv]) throw new TantularError('CREDENTIALS_MISSING', `environment variable ${o.apiKeyEnv} is empty`);
  if (o.kind === 'ollama' && o.apiKeyEnv) throw new TantularError('HOSTED_KEY_UNSUPPORTED', 'an API key is only supported with an OpenAI-compatible address');
  const profile = {
    id: 'hosted', provider: o.kind, model: o.model, declaredLocality: 'remote',
    capabilities: {
      nativeToolCalls: true,
      toolCallArgsFormat: o.kind === 'ollama' ? 'object' : 'json-string',
      // Not every server accepts a thinking switch, so with an OpenAI-compatible one it is only sent on request.
      reasoning: o.kind === 'ollama'
        ? { control: 'ollama-think', levels: [false, true], defaultOn: true, historyPolicy: 'strip' }
        : { control: o.reasoning === 'auto' ? 'none' : 'chat-template-kwargs', levels: [], defaultOn: false, historyPolicy: 'strip' },
    },
    defaults: { temperature: 0, keepAlive: null },
  };
  const common = { baseUrl: o.baseUrl, model: o.model, profile, egress: new EgressGuard([o.baseUrl]), maxResponseBytes: o.maxResponseBytes };
  const provider = o.kind === 'ollama' ? new OllamaProvider(common) : new OpenAICompatibleProvider({ ...common, apiKeyEnv: o.apiKeyEnv, declaredLocality: 'remote' });
  return { provider: withTextCalls(/** @type {import('../providers/provider.mjs').Provider} */ (provider)), profile };
}
