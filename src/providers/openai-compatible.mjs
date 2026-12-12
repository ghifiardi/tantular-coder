// @ts-check
/**
 * OpenAI-compatible provider (/chat/completions): vLLM (future ZAYA), llama.cpp server, gateways.
 * Capabilities come from the profile (no network detection: there is no standard endpoint, and no
 * request is made before consent is checked). Credentials are read from an environment variable
 * named by configuration and are never logged.
 */
import { requestJson } from './http.mjs';
import { fromOpenAIChat } from './normalize.mjs';
import { mergeCapabilities } from './capabilities.mjs';
import { determineLocality } from '../security/egress.mjs';

export class OpenAICompatibleProvider {
  /**
   * @param {{ baseUrl: string, model: string, profile: any, egress: { check(url: string): void }, maxResponseBytes: number,
   *           apiKeyEnv?: string, declaredLocality?: string }} opts
   */
  constructor(opts) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.model = opts.model;
    this.profile = opts.profile;
    this.egress = opts.egress;
    this.maxResponseBytes = opts.maxResponseBytes;
    this.apiKeyEnv = opts.apiKeyEnv;
    this.capabilities = mergeCapabilities(opts.profile.capabilities ?? {});
    this.locality = determineLocality({
      kind: 'openai-compatible',
      baseUrl: this.baseUrl,
      model: this.model,
      capabilities: this.capabilities,
      declaredLocality: opts.declaredLocality ?? opts.profile.declaredLocality,
    });
  }

  /** @returns {import('./provider.mjs').ProviderDescriptor} */
  describe() {
    return { kind: 'openai-compatible', model: this.model, endpointHost: this.locality.endpointHost, locality: this.locality.locality, localityReason: this.locality.reason, profileId: this.profile.id };
  }

  async detectCapabilities() {
    return this.capabilities;
  }

  /**
   * @param {import('./provider.mjs').ChatRequest} req
   * @returns {Record<string, unknown>}
   */
  buildBody(req) {
    const preserve = this.capabilities.reasoning.historyPolicy === 'preserve-required';
    const messages = [{ role: 'system', content: req.system }];
    for (const m of req.messages) {
      if (m.role === 'assistant') {
        messages.push({
          role: 'assistant',
          content: m.content || null,
          ...(m.toolCalls?.length
            ? { tool_calls: m.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: JSON.stringify(tc.arguments) } })) }
            : {}),
          ...(preserve && m.reasoningText ? { reasoning_content: m.reasoningText } : {}),
        });
      } else if (m.role === 'tool') {
        messages.push({ role: 'tool', tool_call_id: m.toolCallId ?? '', content: m.content });
      } else {
        messages.push({ role: m.role, content: m.content });
      }
    }
    /** @type {Record<string, unknown>} */
    const body = {
      model: this.model,
      messages,
      stream: false,
      max_tokens: req.limits.maxOutputTokens,
      temperature: req.sampling.temperature,
      ...(req.sampling.topP !== undefined ? { top_p: req.sampling.topP } : {}),
      ...(req.sampling.seed !== undefined && this.capabilities.seed ? { seed: req.sampling.seed } : {}),
    };
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
      body.tool_choice = 'auto';
    }
    const r = this.capabilities.reasoning;
    if (r.control === 'openai-reasoning-effort') {
      body.reasoning_effort = req.reasoning.mode === 'off' ? (r.levels.includes('none') ? 'none' : 'low') : (req.reasoning.effort ?? 'medium');
    } else if (r.control === 'chat-template-kwargs') {
      body.chat_template_kwargs = { enable_thinking: req.reasoning.mode !== 'off' };
    }
    return body;
  }

  /**
   * @param {import('./provider.mjs').ChatRequest} req
   * @param {{ signal: AbortSignal }} opts
   */
  async chat(req, opts) {
    const key = this.apiKeyEnv ? process.env[this.apiKeyEnv] : undefined;
    const { json, status, wallMs } = await requestJson(`${this.baseUrl}/chat/completions`, {
      body: this.buildBody(req),
      headers: key ? { authorization: `Bearer ${key}` } : {},
      signal: opts.signal,
      timeoutMs: req.limits.timeoutMs,
      maxResponseBytes: this.maxResponseBytes,
      egress: this.egress,
    });
    return fromOpenAIChat(json, { endpointHost: this.locality.endpointHost, httpStatus: status, wallMs });
  }
}
