// @ts-check
/**
 * Provider construction from explicit configuration + model profiles.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { MockProvider } from './mock.mjs';
import { OllamaProvider } from './ollama.mjs';
import { OpenAICompatibleProvider } from './openai-compatible.mjs';
import { EgressGuard, classifyEndpoint } from '../security/egress.mjs';
import { isCloudModelName } from './capabilities.mjs';
import { TantularError } from '../core/errors.mjs';

const PROFILE_DIR = new URL('./profiles/', import.meta.url);
export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

/** @returns {Map<string, any>} */
export function loadProfiles() {
  /** @type {Map<string, any>} */
  const map = new Map();
  for (const f of readdirSync(PROFILE_DIR).filter((n) => n.endsWith('.json')).sort()) {
    const p = JSON.parse(readFileSync(new URL(f, PROFILE_DIR), 'utf8'));
    map.set(p.id, Object.freeze(p));
  }
  return map;
}

/**
 * Conservative profile for a model with no profile (capabilities must then be detected).
 * @param {'ollama'|'openai-compatible'} kind
 * @param {string} model
 */
export function genericProfile(kind, model) {
  const cloud = isCloudModelName(model);
  return {
    id: `generic-${kind}`,
    provider: kind,
    model,
    declaredLocality: cloud ? 'cloud-backed' : undefined,
    status: 'generic-unprofiled',
    capabilities: {
      cloudBacked: cloud,
      ...(kind === 'ollama' ? { reasoning: { control: 'ollama-think', levels: [false, true], defaultOn: true, historyPolicy: 'strip' } } : {}),
    },
    defaults: { contextTokens: 4096, maxOutputTokens: 1024, temperature: 0, keepAlive: null },
  };
}

/**
 * Profile selection rules (optional profile fields, all default to false):
 *  - `explicitSelectionOnly`: the profile is used only when named with --profile; it is never
 *    selected by automatic model-ID matching.
 *  - `pinModel`: the profile supplies the model. An omitted model, or one equal to the profile's
 *    model, is accepted; any other value is refused here, before provider requests or evidence.
 *  - `requireRemoteLocality`: the profile is always classified remote. An operator `declaredLocality`
 *    (--declare-local) cannot downgrade it, so remote-inference consent stays required.
 * A profile describes a model, not an endpoint: the base URL is always an operator input.
 *
 * @param {{ kind: 'mock'|'ollama'|'openai-compatible', model?: string, profileId?: string, baseUrl?: string,
 *           apiKeyEnv?: string, declaredLocality?: string, mockScript?: any[], maxResponseBytes: number }} cfg
 * @returns {{ provider: import('./provider.mjs').Provider & { capabilities?: any }, profile: any }}
 */
export function createProvider(cfg) {
  if (cfg.kind === 'mock') {
    const profile = { id: 'mock', provider: 'mock', model: cfg.model ?? 'mock-model', defaults: { contextTokens: 8192, maxOutputTokens: 1024, temperature: 0, keepAlive: null } };
    return { provider: new MockProvider({ script: cfg.mockScript ?? [], model: profile.model }), profile };
  }
  const profiles = loadProfiles();
  let profile;
  if (cfg.profileId) {
    profile = profiles.get(cfg.profileId);
    if (!profile) throw new TantularError('PROFILE_UNKNOWN', `unknown profile ${cfg.profileId}`);
    if (profile.provider !== cfg.kind) throw new TantularError('PROFILE_MISMATCH', `profile ${cfg.profileId} is for provider ${profile.provider}`);
    if (profile.pinModel === true && cfg.model !== undefined && cfg.model !== profile.model) {
      throw new TantularError('PROFILE_MODEL_PINNED', `profile ${cfg.profileId} pins its model: omit --model or pass exactly ${profile.model}`);
    }
  } else {
    profile = [...profiles.values()].find((p) => p.provider === cfg.kind && p.model === cfg.model && p.explicitSelectionOnly !== true) ?? null;
  }
  const model = cfg.model ?? profile?.model;
  if (!model) throw new TantularError('MODEL_REQUIRED', 'a model or profile is required');
  if (!profile) profile = genericProfile(cfg.kind, model);
  const baseUrl = cfg.baseUrl ?? (cfg.kind === 'ollama' ? DEFAULT_OLLAMA_URL : undefined);
  if (!baseUrl) throw new TantularError('BASE_URL_REQUIRED', 'openai-compatible providers require --base-url');
  classifyEndpoint(baseUrl); // validates scheme/credentials/forbidden destinations early
  const egress = new EgressGuard([baseUrl]);
  if (cfg.kind === 'ollama') return { provider: new OllamaProvider({ baseUrl, model, profile, egress, maxResponseBytes: cfg.maxResponseBytes }), profile };
  // A profile that requires remote classification is never downgraded by an operator declaration.
  const declaredLocality = profile.requireRemoteLocality === true ? 'remote' : cfg.declaredLocality;
  return {
    provider: new OpenAICompatibleProvider({ baseUrl, model, profile, egress, maxResponseBytes: cfg.maxResponseBytes, apiKeyEnv: cfg.apiKeyEnv, declaredLocality }),
    profile,
  };
}
