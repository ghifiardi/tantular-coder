// @ts-check
/**
 * Capability defaults, profile merging and detection parsing.
 */

/** @type {import('./provider.mjs').Capabilities} */
export const CONSERVATIVE_CAPABILITIES = Object.freeze({
  nativeToolCalls: false,
  toolCallArgsFormat: 'json-string',
  reasoning: Object.freeze({ control: 'none', levels: [], defaultOn: false, historyPolicy: 'strip' }),
  maxContextTokens: 4096,
  seed: false,
  streaming: false,
  systemPromptConflict: false,
  cloudBacked: false,
  decodingMode: 'unknown',
});

/**
 * Merge profile-declared capabilities over conservative defaults, then detected facts over those.
 * Detection can only ADD risk flags (cloudBacked, systemPromptConflict), never clear them.
 * @param {Partial<import('./provider.mjs').Capabilities>} [declared]
 * @param {Partial<import('./provider.mjs').Capabilities>} [detected]
 * @returns {import('./provider.mjs').Capabilities}
 */
export function mergeCapabilities(declared = {}, detected = {}) {
  const base = /** @type {import('./provider.mjs').Capabilities} */ ({
    ...CONSERVATIVE_CAPABILITIES,
    ...declared,
    reasoning: { ...CONSERVATIVE_CAPABILITIES.reasoning, ...(declared.reasoning ?? {}) },
  });
  const merged = /** @type {import('./provider.mjs').Capabilities} */ ({
    ...base,
    ...detected,
    reasoning: { ...base.reasoning, ...(detected.reasoning ?? {}) },
  });
  merged.cloudBacked = Boolean(base.cloudBacked || detected.cloudBacked);
  merged.systemPromptConflict = Boolean(base.systemPromptConflict || detected.systemPromptConflict);
  return merged;
}

/**
 * Parse an Ollama /api/show response into detected capabilities.
 * Remote indicators (remote_host / remote_model) mark the model as cloud-backed even though the API
 * is served on localhost.
 * @param {any} show
 * @returns {Partial<import('./provider.mjs').Capabilities>}
 */
export function fromOllamaShow(show) {
  const caps = Array.isArray(show?.capabilities) ? show.capabilities.map(String) : [];
  /** @type {Partial<import('./provider.mjs').Capabilities>} */
  const out = {
    nativeToolCalls: caps.includes('tools'),
    toolCallArgsFormat: 'object',
  };
  if (caps.includes('thinking')) out.reasoning = { control: 'ollama-think', levels: [false, true], defaultOn: true, historyPolicy: 'strip' };
  const info = show?.model_info && typeof show.model_info === 'object' ? show.model_info : {};
  const ctxKey = Object.keys(info).find((k) => k.endsWith('.context_length'));
  if (ctxKey && Number.isInteger(info[ctxKey])) out.maxContextTokens = info[ctxKey];
  if (show?.remote_host || show?.remote_model) out.cloudBacked = true;
  if (typeof show?.system === 'string' && show.system.trim()) out.systemPromptConflict = true;
  return out;
}

/**
 * Whether a model name denotes a cloud-backed model exposed through a local API.
 * @param {string} model
 */
export function isCloudModelName(model) {
  return /(^|[:/-])cloud($|[:/-])/i.test(String(model));
}
