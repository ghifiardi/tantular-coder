// @ts-check
/**
 * Provider construction from explicit configuration + model profiles.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { MockProvider } from './mock.mjs';
import { OllamaProvider } from './ollama.mjs';
import { OpenAICompatibleProvider } from './openai-compatible.mjs';
import { VertexAIProvider } from './vertex-ai.mjs';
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
 * The vertex-ai provider (optional, explicit opt-in) is stricter: a vertex-ai profile must be named,
 * the endpoint is derived from an allowlisted location and a validated project ID, and a base URL, an
 * API-key variable or a local declaration is refused. Nothing selects or falls back to it implicitly.
 *
 * @param {{ kind: 'mock'|'ollama'|'openai-compatible'|'vertex-ai', model?: string, profileId?: string, baseUrl?: string,
 *           apiKeyEnv?: string, declaredLocality?: string, mockScript?: any[], maxResponseBytes: number,
 *           vertexProject?: string, vertexLocation?: string, accessTokenEnv?: string }} cfg
 * @returns {{ provider: import('./provider.mjs').Provider & { capabilities?: any }, profile: any }}
 */
export function createProvider(cfg) {
  if (cfg.kind !== 'vertex-ai' && (cfg.vertexProject !== undefined || cfg.vertexLocation !== undefined || cfg.accessTokenEnv !== undefined)) {
    throw new TantularError('VERTEX_OPTION_MISPLACED', 'the Vertex AI project, location and access-token variable apply only to the vertex-ai provider');
  }
  if (cfg.kind === 'mock') {
    const profile = { id: 'mock', provider: 'mock', model: cfg.model ?? 'mock-model', defaults: { contextTokens: 8192, maxOutputTokens: 1024, temperature: 0, keepAlive: null } };
    return { provider: new MockProvider({ script: cfg.mockScript ?? [], model: profile.model }), profile };
  }
  const profiles = loadProfiles();
  if (cfg.kind === 'vertex-ai') return createVertexProvider(cfg, profiles);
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

/**
 * @param {Parameters<typeof createProvider>[0]} cfg
 * @param {Map<string, any>} profiles
 */
function createVertexProvider(cfg, profiles) {
  if (!cfg.profileId) throw new TantularError('PROFILE_REQUIRED', 'the vertex-ai provider requires an explicit --profile (see: tantular-coder profiles)');
  const profile = profiles.get(cfg.profileId);
  if (!profile) throw new TantularError('PROFILE_UNKNOWN', `unknown profile ${cfg.profileId}`);
  if (profile.provider !== 'vertex-ai') throw new TantularError('PROFILE_MISMATCH', `profile ${cfg.profileId} is for provider ${profile.provider}`);
  if (cfg.model !== undefined && cfg.model !== profile.model) throw new TantularError('PROFILE_MODEL_PINNED', `profile ${cfg.profileId} pins its model: omit --model or pass exactly ${profile.model}`);
  if (cfg.baseUrl !== undefined) throw new TantularError('VERTEX_OPTION_UNSUPPORTED', 'the vertex-ai provider accepts no base URL: its endpoint is derived from the project and an allowlisted location');
  if (cfg.apiKeyEnv !== undefined) throw new TantularError('VERTEX_OPTION_UNSUPPORTED', 'the vertex-ai provider accepts no API key: name a variable holding a short-lived OAuth access token with --access-token-env');
  if (cfg.declaredLocality !== undefined && cfg.declaredLocality !== 'remote') throw new TantularError('VERTEX_OPTION_UNSUPPORTED', 'the vertex-ai provider is always remote and cannot be declared local');
  if (cfg.mockScript !== undefined) throw new TantularError('VERTEX_OPTION_UNSUPPORTED', 'a mock script applies only to the mock provider');
  if (cfg.vertexProject === undefined) throw new TantularError('VERTEX_PROJECT_REQUIRED', 'the vertex-ai provider requires --vertex-project <project-id>');
  if (cfg.accessTokenEnv === undefined) throw new TantularError('CREDENTIALS_ENV_REQUIRED', 'the vertex-ai provider requires --access-token-env <NAME>: the name of an environment variable holding a short-lived OAuth access token');
  const provider = new VertexAIProvider({
    project: cfg.vertexProject,
    location: cfg.vertexLocation,
    model: profile.model,
    profile,
    accessTokenEnv: cfg.accessTokenEnv,
    maxResponseBytes: cfg.maxResponseBytes,
  });
  return { provider: /** @type {import('./provider.mjs').Provider & { capabilities?: any }} */ (/** @type {unknown} */ (provider)), profile };
}
