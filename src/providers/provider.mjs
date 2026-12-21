// @ts-check
/**
 * Provider contract (discovery report §6). Every provider returns a NormalizedResponse; nothing
 * downstream sees provider-raw JSON.
 *
 * @typedef {'off'|'on'|'auto'} ReasoningMode
 * @typedef {'local'|'remote'|'unverified'} Locality
 *   local      = inference verified to run on this machine (loopback endpoint AND a model that is not
 *                cloud-backed, per profile and capability detection);
 *   remote     = known to leave the machine (remote endpoint, or a cloud-backed model exposed through
 *                a local API such as Ollama ":cloud" tags);
 *   unverified = cannot be established (e.g. an OpenAI-compatible server on loopback that may proxy).
 *   Anything other than 'local' requires explicit user authorization.
 *
 * @typedef {{
 *   nativeToolCalls: boolean,
 *   toolCallArgsFormat: 'object'|'json-string',
 *   reasoning: { control: 'ollama-think'|'openai-reasoning-effort'|'chat-template-kwargs'|'gemini-thinking-level'|'none',
 *                levels: (boolean|string)[], defaultOn: boolean, historyPolicy: 'strip'|'preserve-required'|'preserve-optional' },
 *   maxContextTokens: number,
 *   seed: boolean,
 *   streaming: boolean,
 *   systemPromptConflict: boolean,
 *   cloudBacked: boolean,
 *   decodingMode: 'autoregressive'|'speculative'|'diffusion-accelerated'|'unknown',
 * }} Capabilities
 *
 * @typedef {{ role: 'system'|'user'|'assistant'|'tool', content: string,
 *             toolCalls?: { id: string, name: string, arguments: Record<string, unknown> }[],
 *             toolCallId?: string, toolName?: string, reasoningText?: string }} Message
 *
 * @typedef {{ name: string, description: string, parameters: object }} ToolSpec
 *
 * @typedef {{
 *   system: string,
 *   messages: Message[],
 *   tools?: ToolSpec[],
 *   reasoning: { mode: ReasoningMode, effort?: 'low'|'medium'|'high' },
 *   sampling: { temperature: number, topP?: number, seed?: number },
 *   limits: { maxOutputTokens: number, contextTokens: number, timeoutMs: number },
 *   residency: { keepAlive: string|number|null },
 * }} ChatRequest
 *
 * @typedef {{
 *   content: string,
 *   reasoning: { present: boolean, chars: number, sha256: string|null },
 *   toolCalls: { id: string, name: string, argumentsRaw: string }[],
 *   finishReason: 'stop'|'length'|'tool_calls'|'content_filter'|'error'|'unknown',
 *   rawFinishReason: string|null,
 *   usage: { promptTokens: number|null, completionTokens: number|null, reasoningTokens: number|null },
 *   timings: { totalMs: number|null, loadMs: number|null, promptEvalMs: number|null, evalMs: number|null },
 *   model: { id: string, endpointHost: string },
 *   transport: { httpStatus: number|null },
 *   done: boolean|null,
 * }} NormalizedResponse
 *
 * @typedef {{ kind: 'mock'|'ollama'|'openai-compatible'|'vertex-ai', model: string, endpointHost: string, locality: Locality,
 *             localityReason: string, profileId: string }} ProviderDescriptor
 *
 * Optional, for evidence: what a provider actually sent for a request, where it differs from the
 * engine's request (sampling not applied, a provider-specific thinking level).
 * @typedef {{ sampling_applied: boolean, thinkingLevel?: string, maxOutputTokens?: number }} AppliedSettings
 *
 * @typedef {{
 *   describe(): ProviderDescriptor,
 *   detectCapabilities(opts: { signal: AbortSignal }): Promise<Capabilities>,
 *   chat(req: ChatRequest, opts: { signal: AbortSignal }): Promise<NormalizedResponse>,
 *   appliedSettings?(req: ChatRequest): AppliedSettings,
 * }} Provider
 */
import { createHash } from 'node:crypto';

/**
 * Build a NormalizedResponse. Reasoning text is attached as a NON-ENUMERABLE property so that
 * JSON serialisation (evidence, logs) never includes it.
 * @param {Partial<NormalizedResponse> & { reasoningText?: string|null }} p
 * @returns {NormalizedResponse}
 */
export function makeResponse(p) {
  const reasoningText = typeof p.reasoningText === 'string' ? p.reasoningText : '';
  /** @type {NormalizedResponse} */
  const r = {
    content: typeof p.content === 'string' ? p.content : '',
    reasoning: {
      present: reasoningText.length > 0,
      chars: reasoningText.length,
      sha256: reasoningText ? createHash('sha256').update(reasoningText).digest('hex') : null,
    },
    toolCalls: p.toolCalls ?? [],
    finishReason: p.finishReason ?? 'unknown',
    rawFinishReason: p.rawFinishReason ?? null,
    usage: { promptTokens: null, completionTokens: null, reasoningTokens: null, ...(p.usage ?? {}) },
    timings: { totalMs: null, loadMs: null, promptEvalMs: null, evalMs: null, ...(p.timings ?? {}) },
    model: p.model ?? { id: 'unknown', endpointHost: 'unknown' },
    transport: p.transport ?? { httpStatus: null },
    done: p.done ?? null,
  };
  Object.defineProperty(r, 'reasoningText', { value: reasoningText, enumerable: false });
  return r;
}
