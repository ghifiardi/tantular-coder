// @ts-check
/**
 * Ollama provider (/api/chat, /api/show). Reasoning ('think'), context (num_ctx), generation budget
 * (num_predict), sampling and residency (keep_alive) are ALWAYS sent explicitly: Modelfile defaults
 * (embedded system prompts, thinking-on-by-default, num_predict 8192) are never relied upon.
 * Never unloads models (no keep_alive:0 unless configured by the operator for a model it loaded).
 */
import { requestJson } from './http.mjs';
import { fromOllamaChat } from './normalize.mjs';
import { fromOllamaShow, mergeCapabilities } from './capabilities.mjs';
import { determineLocality } from '../security/egress.mjs';

export class OllamaProvider {
  /**
   * @param {{ baseUrl: string, model: string, profile: any, egress: { check(url: string): void }, maxResponseBytes: number }} opts
   */
  constructor(opts) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.model = opts.model;
    this.profile = opts.profile;
    this.egress = opts.egress;
    this.maxResponseBytes = opts.maxResponseBytes;
    this.capabilities = mergeCapabilities(opts.profile.capabilities ?? {});
    this.#updateLocality();
  }

  #updateLocality() {
    const l = determineLocality({ kind: 'ollama', baseUrl: this.baseUrl, model: this.model, capabilities: this.capabilities, declaredLocality: this.profile.declaredLocality });
    this.locality = l;
  }

  /** @returns {import('./provider.mjs').ProviderDescriptor} */
  describe() {
    return { kind: 'ollama', model: this.model, endpointHost: this.locality.endpointHost, locality: this.locality.locality, localityReason: this.locality.reason, profileId: this.profile.id };
  }

  /** @param {{ signal: AbortSignal }} opts */
  async detectCapabilities(opts) {
    const { json } = await requestJson(`${this.baseUrl}/api/show`, {
      body: { model: this.model },
      signal: opts.signal,
      timeoutMs: 15_000,
      maxResponseBytes: this.maxResponseBytes,
      egress: this.egress,
    });
    this.capabilities = mergeCapabilities(this.profile.capabilities ?? {}, fromOllamaShow(json));
    this.#updateLocality();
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
          content: m.content ?? '',
          ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((tc) => ({ function: { name: tc.name, arguments: tc.arguments } })) } : {}),
          ...(preserve && m.reasoningText ? { thinking: m.reasoningText } : {}),
        });
      } else if (m.role === 'tool') {
        messages.push({ role: 'tool', content: m.content, ...(m.toolName ? { tool_name: m.toolName } : {}) });
      } else {
        messages.push({ role: m.role, content: m.content });
      }
    }
    /** @type {Record<string, unknown>} */
    const body = {
      model: this.model,
      messages,
      stream: false,
      options: {
        num_ctx: req.limits.contextTokens,
        num_predict: req.limits.maxOutputTokens,
        temperature: req.sampling.temperature,
        ...(req.sampling.topP !== undefined ? { top_p: req.sampling.topP } : {}),
        ...(req.sampling.seed !== undefined ? { seed: req.sampling.seed } : {}),
      },
    };
    if (req.residency.keepAlive !== null && req.residency.keepAlive !== undefined) body.keep_alive = req.residency.keepAlive;
    if (req.tools?.length) body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    if (this.capabilities.reasoning.control === 'ollama-think') {
      const levels = this.capabilities.reasoning.levels;
      if (req.reasoning.mode === 'off') body.think = false;
      else if (req.reasoning.effort && levels.includes(req.reasoning.effort)) body.think = req.reasoning.effort;
      else body.think = true;
    }
    return body;
  }

  /**
   * @param {import('./provider.mjs').ChatRequest} req
   * @param {{ signal: AbortSignal }} opts
   */
  async chat(req, opts) {
    const { json, status } = await requestJson(`${this.baseUrl}/api/chat`, {
      body: this.buildBody(req),
      signal: opts.signal,
      timeoutMs: req.limits.timeoutMs,
      maxResponseBytes: this.maxResponseBytes,
      egress: this.egress,
    });
    return fromOllamaChat(json, { endpointHost: this.locality.endpointHost, httpStatus: status });
  }
}
