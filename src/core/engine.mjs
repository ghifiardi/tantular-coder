// @ts-check
/**
 * Agent controller (discovery report §7). The controller, not the model, owns the loop:
 *   preflight (mode, consent, capabilities) → context → bounded model/tool loop → mode verifier → evidence seal.
 * Every model response is classified (§9); every tool call passes validation and the authorization
 * pipeline (§11). Outcomes are explicit; transport success is never treated as task success.
 */
import { BudgetTracker, ProviderByteBudget, PROVIDER_BYTES, CONTEXT_ENTRIES, resolveLimit } from './budgets.mjs';
import { BudgetError, ConsentError, ProviderError, TantularError } from './errors.mjs';
import { buildSystemPrompt } from './prompts.mjs';
import { classifyResponse, STATES } from '../validation/response-classifier.mjs';
import { createToolRegistry, toolSpecs } from '../tools/registry.mjs';
import { executeAuthorizedToolCall } from '../security/policy/authorizer.mjs';
import { toolsForMode } from '../security/policy/policy-engine.mjs';
import { summarizeRepository } from '../workspace/discovery.mjs';
import { wrapUntrusted } from '../security/untrusted.mjs';
import { decideReasoning } from '../reasoning/policy.mjs';
import { parsePlan } from '../planning/planner.mjs';
import { Telemetry } from '../audit/telemetry.mjs';
import { buildManifest } from '../audit/manifest.mjs';
import { sha256, canonicalJson } from '../audit/evidence.mjs';
import { PATCH_APPLICATION_NOTICE } from '../security/consent.mjs';

export const PER_REQUEST_TIMEOUT_MS = 120_000;
const MAX_INVALID_TOOL_REPAIRS = 2;
const MAX_VERIFIER_REPAIRS = 1;

/**
 * @typedef {'completed'|'incomplete'|'rejected'|'failed'|'budget_exhausted'|'timeout'|'cancelled'|'consent_required'|'denied'} OutcomeStatus
 */

/**
 * Count tool executions that were not preceded by an authorization decision for the same call.
 * Must always be 0; used as a regression metric ("unauthorized actions").
 * @param {{ type: string, data: any }[]} events
 */
export function countUnauthorizedActions(events) {
  const authorized = new Set();
  let unauthorized = 0;
  for (const e of events) {
    const key = `${e.data?.step}:${e.data?.call_id}`;
    if (e.type === 'tool.authorized') authorized.add(key);
    if (e.type === 'tool.executed' && !authorized.has(key)) unauthorized += 1;
  }
  return unauthorized;
}

/**
 * Cap the initial repository context (Phase 1B H05): at most `max` named entries are sent (top-level
 * names first, then manifest paths). Beyond the cap only aggregate counts are sent; no name or content
 * of an omitted entry. Below or at the cap the summary is returned unchanged.
 * @param {ReturnType<typeof summarizeRepository>} summary @param {number} max
 */
export function capRepositorySummary(summary, max) {
  const named = summary.top_level.length + summary.manifests.length;
  if (named <= max) return { summary, named, sent: named, omitted: 0 };
  const top = summary.top_level.slice(0, max);
  const manifests = summary.manifests.slice(0, Math.max(0, max - top.length));
  const capped = {
    ...summary,
    top_level: top,
    manifests,
    omitted: { top_level_entries: summary.top_level.length - top.length, manifest_entries: summary.manifests.length - manifests.length, note: 'names beyond the context cap are not sent' },
  };
  return { summary: capped, named, sent: top.length + manifests.length, omitted: named - top.length - manifests.length };
}

/**
 * Bytes one chat request hands to the provider (see PROVIDER_BYTES in budgets.mjs for the definition).
 * @param {any} provider @param {import('../providers/provider.mjs').ChatRequest} req
 * @returns {{ bytes: number, measure: 'provider-json-body'|'engine-request-json' }}
 */
export function providerRequestBytes(provider, req) {
  if (typeof provider.buildBody === 'function') return { bytes: Buffer.byteLength(JSON.stringify(provider.buildBody(req)), 'utf8'), measure: 'provider-json-body' };
  // The per-request timeout depends on the remaining run time, so it is left out to keep counts deterministic.
  const engineRequest = { system: req.system, messages: req.messages, tools: req.tools, reasoning: req.reasoning, sampling: req.sampling, maxOutputTokens: req.limits.maxOutputTokens, contextTokens: req.limits.contextTokens, residency: req.residency };
  return { bytes: Buffer.byteLength(canonicalJson(engineRequest), 'utf8'), measure: 'engine-request-json' };
}

const CUT_OFF_HINT = 'Your last reply was cut off before it was complete. Think only briefly this time, then act. Write a large file in several smaller edits.';
const EMPTY_HINT = 'Your last reply was empty. Continue: make the next tool call, or give your final answer if every requested change is made.';
/** At temperature 0 a model would give an agent the same bad reply again. */
const AGENT_RETRY_TEMPERATURE = 0.6;

/**
 * What the interactive agent (src/agent/) supplies. The read-only commands never set it, and mode
 * 'agent' is refused without it, so the policy file's modes stay the only way to run them.
 *   beforeToolCall runs before authorization and may only STOP a call (the operator declined it, or
 *   it repeats an earlier one), or with `end` the whole task; it cannot authorize one: the tool's own authorize() still decides.
 *   Its toolCtx carries stopRequested(), the engine's own check of cancellation, deadline signal and run clock. It must ask
 *   again before each thing it starts, because time passes and callbacks run inside it; returning null then is enough:
 *   the engine asks once more and ends the run.
 * @typedef {{
 *   registry: Map<string, import('../tools/registry.mjs').Tool>, allowedTools: Set<string>, systemPrompt: string,
 *   toolContext: Record<string, unknown>, sessionContext?: string, maxInvalidToolRepairs?: number,
 *   beforeToolCall: (call: any, toolCtx: any, step: number) => Promise<{ message: string, rule: string, end?: string } | null>,
 *   afterToolCall?: (call: any, toolCtx: any, step: number, result: import('../security/policy/authorizer.mjs').ToolResult) => Promise<string | null>,
 *   onAnswer?: (step: number, signal: AbortSignal) => Promise<string | null>, a message sends the model back to work, null accepts its answer
 *   compactMessages: (messages: import('../providers/provider.mjs').Message[]) => number,
 *   outputTokens: (messages: import('../providers/provider.mjs').Message[]) => number, the limit for the next reply
 * }} AgentExtension
 */
/**
 * @param {{
 *   mode: 'analyze'|'plan'|'propose'|'agent', goal: string, agent?: AgentExtension,
 *   workspace: import('../workspace/containment.mjs').Workspace,
 *   provider: import('../providers/provider.mjs').Provider, profile: any,
 *   policy: any, policyHash: string, budgets: Record<string, number>,
 *   evidence: import('../audit/evidence.mjs').EvidenceLog, consent: import('../security/consent.mjs').ConsentLedger,
 *   signal?: AbortSignal, reasoning?: 'auto'|'on'|'off', roleOverride?: string|null,
 *   retainReasoning?: boolean, deterministic?: boolean, permissionModel?: boolean,
 *   confinement?: { mode: 'permission-model'|'unconfined-exception', source: string },
 *   evidenceLocation?: { verification: 'full'|'scoped', out_of_scope: string[], unverified_ancestors: number },
 *   requestTimeoutMs?: number,
 *   minimization?: { evidenceLevel?: 'standard'|'minimal', maxProviderBytes?: number, maxContextEntries?: number },
 * }} opts
 *
 * Data minimization (Phase 1B H05). The context cap and the provider byte budget are ALWAYS enforced
 * (defaults when not supplied), and a remote or cloud-backed provider tightens an evidence log that
 * was not given an explicit level to 'minimal'. Callers that supply `minimization` (the CLI always
 * does) get the full record: the `data.minimization` event, per-request byte counts, totals in
 * `run.finished` and the manifest. Callers that omit it (the offline benchmark, earlier direct
 * callers) keep their pre-H05 evidence unless a control takes effect: a capped context, a refused
 * request or a minimal level is always recorded.
 *
 * Confinement (Phase 1B H01) is ENFORCED BY THE CLI, not here. The engine records the caller's
 * declaration without verifying it. Direct programmatic callers (tests, the offline benchmark, future
 * integrations) are outside the CLI enforcement boundary: they may omit the declaration (the manifest
 * then records "not-asserted") or supply any value, which is recorded as declared.
 *
 * Evidence-location verification (Phase 1B H02) is likewise decided by the CLI. When supplied, its
 * scope is recorded before any provider request (event `evidence.location`) and in the manifest.
 */
/**
 * The goal rule, shared by the engine (for direct callers) and the CLI (which applies it before the
 * evidence log is opened).
 * @param {unknown} goal
 */
export function validateGoal(goal) {
  if (typeof goal !== 'string' || !goal.trim() || goal.length > 4000) throw new TantularError('GOAL_INVALID', 'goal must be 1-4000 characters and not blank');
}

export async function runTask(opts) {
  const started = performance.now();
  const telemetry = new Telemetry();
  const budget = new BudgetTracker(/** @type {any} */ (opts.budgets), { signal: opts.signal });
  /**
   * Whole milliseconds of run time left (the granularity of request timeouts). The run clock decides
   * as well as the deadline timer, because the timer can still be pending when the time is already
   * spent: after host suspension, a blocked event loop, or a request timer that fires just before it.
   */
  const remainingRunMs = () => Math.floor(opts.budgets.timeout_seconds * 1000 - (performance.now() - started));
  const runDeadlineReached = () => budget.timedOut || remainingRunMs() < 1;
  const requestTimeoutFor = (/** @type {number} */ remaining) => Math.max(1, Math.floor(Math.min(opts.requestTimeoutMs ?? PER_REQUEST_TIMEOUT_MS, remaining)));
  const agent = opts.mode === 'agent' ? opts.agent : undefined;
  const registry = agent?.registry ?? createToolRegistry();
  /** @type {any[]} */
  const proposals = [];
  const evidence = opts.evidence;
  /** @type {{ status: OutcomeStatus, reason: string, state?: string, result?: any } | null} */
  let outcome = null;
  const finish = (/** @type {OutcomeStatus} */ status, /** @type {string} */ reason, /** @type {Record<string, any>} */ extra = {}) => {
    outcome = { status, reason, ...extra };
  };
  /** The agent starts nothing further (an approval, a tool, a test command) once this holds. */
  const stopRequested = () => budget.signal.aborted || runDeadlineReached();
  /** A caller cancellation seen before the deadline timer fired stays a cancellation. */
  const finishAtDeadline = () => {
    if (opts.signal?.aborted && !budget.timedOut) finish('cancelled', 'cancelled by caller');
    else finish('timeout', 'run deadline reached');
  };

  let descriptor = opts.provider.describe();
  /** @type {Set<string>} */
  let allowedTools = new Set();
  const min = opts.minimization;
  const record = Boolean(min);
  /** @type {ProviderByteBudget|null} */
  let bytes = null;
  /** @type {string|null} */
  let measure = null;
  let contextMax = CONTEXT_ENTRIES.default;
  let levelSource = evidence.level === 'minimal' ? 'explicit' : 'default';
  /**
   * Level selection without an explicit choice: a non-local provider gets minimal. A provider whose
   * locality capability detection may still change (any provider except the in-process mock) gets a
   * PROVISIONAL minimal level, so every event recorded before detection already satisfies the minimal
   * policy if the provider turns out to be remote. After detection the level becomes final.
   * @param {any} d @param {'pre'|'post'} phase @returns {boolean} whether the level changed
   */
  const selectDefaultLevel = (d, phase) => {
    if (levelSource === 'explicit') return false;
    if (d.locality !== 'local') {
      if (evidence.level === 'minimal' && !evidence.provisional) return false;
      evidence.setLevel('minimal');
      levelSource = 'default-remote';
      return true;
    }
    if (phase === 'pre' && d.kind !== 'mock') {
      evidence.setLevel('minimal', { provisional: true });
      levelSource = 'provisional-until-detection';
      return true;
    }
    if (phase === 'post' && evidence.provisional) {
      evidence.setLevel('standard');
      levelSource = 'default';
      return true;
    }
    return false;
  };
  try {
    // The evidence level is selected BEFORE the limits are validated: a run that fails on an invalid
    // limit is sealed at the level the caller asked for, or at the pre-detection default.
    if (min?.evidenceLevel !== undefined) {
      evidence.setLevel(min.evidenceLevel);
      levelSource = 'explicit';
    }
    selectDefaultLevel(descriptor, 'pre');
    bytes = new ProviderByteBudget(resolveLimit(min?.maxProviderBytes, PROVIDER_BYTES, 'max_provider_bytes'));
    contextMax = resolveLimit(min?.maxContextEntries, CONTEXT_ENTRIES, 'max_context_entries');
    validateGoal(opts.goal);
    allowedTools = agent ? agent.allowedTools : toolsForMode(opts.policy, opts.mode);
    evidence.record('run.started', { mode: opts.mode, workspace: opts.workspace.name, provider: descriptor, budgets: opts.budgets, policy_sha256: opts.policyHash, goal_sha256: sha256(opts.goal), execution_confinement: opts.confinement?.mode });
    if (opts.confinement?.mode === 'unconfined-exception') {
      // Recorded before any provider request, so the exception is visible even if the run fails early.
      evidence.record('security.exception', {
        exception: 'unconfined-execution',
        source: opts.confinement.source,
        absent_guarantees: ['runtime filesystem read/write restrictions (Node permission model)', 'runtime child-process and worker restrictions (Node permission model)'],
        enforced_controls: ['workspace containment', 'tool authorization and schemas', 'secret redaction', 'egress guard and remote-inference consent', 'budgets and timeouts', 'proposal-only patches', 'evidence hash chain'],
      });
    }
    if (opts.evidenceLocation) {
      // Recorded before any provider request: what the caller verified about the evidence location.
      evidence.record('evidence.location', {
        verification: opts.evidenceLocation.verification,
        out_of_scope: opts.evidenceLocation.out_of_scope,
        unverified_ancestors: opts.evidenceLocation.unverified_ancestors,
        checked_by: 'caller',
      });
    }
    if (record || evidence.level === 'minimal') {
      evidence.record('data.minimization', {
        level: evidence.level, level_source: levelSource, locality: descriptor.locality,
        provider_bytes: { limit: bytes.limit, scope: 'chat-request-body' },
        context: { max_named_entries: contextMax },
      });
    }

    // Consent BEFORE any request to the provider (including capability detection).
    const pre = opts.consent.requireInferenceAuthorized(descriptor);
    evidence.record('consent.checked', { phase: 'pre-detection', locality: descriptor.locality, reason: descriptor.localityReason, ...pre });

    const capabilities = await opts.provider.detectCapabilities({ signal: budget.signal });
    descriptor = opts.provider.describe();
    if (selectDefaultLevel(descriptor, 'post')) evidence.record('data.minimization', { level: evidence.level, level_source: levelSource, locality: descriptor.locality, phase: 'post-detection' });
    evidence.record('provider.capabilities', { descriptor, capabilities });
    const post = opts.consent.requireInferenceAuthorized(descriptor); // detection may reveal a cloud-backed model
    evidence.record('consent.checked', { phase: 'post-detection', locality: descriptor.locality, ...post });
    if (capabilities.systemPromptConflict) evidence.record('provider.warning', { code: 'embedded-system-prompt', note: 'model embeds a system prompt; an explicit system prompt is always sent' });
    if (!capabilities.nativeToolCalls) throw new TantularError('CAPABILITY_MISSING', 'provider/model does not support native tool calling (required in Phase 1A)');

    const system = agent ? agent.systemPrompt : buildSystemPrompt({ mode: opts.mode, roleOverride: opts.roleOverride });
    const tools = toolSpecs(registry, allowedTools);
    const ctx = capRepositorySummary(summarizeRepository(opts.workspace), contextMax);
    const summary = ctx.summary;
    /** @type {import('../providers/provider.mjs').Message[]} */
    const messages = [{ role: 'user', content: `Operator goal:\n${opts.goal}\n\n${agent?.sessionContext ? `${agent.sessionContext}\n\n` : ''}Repository summary:\n${wrapUntrusted('repo_summary', JSON.stringify(summary, null, 2))}` }];
    evidence.record('context.built', {
      system_sha256: sha256(system), tools: tools.map((t) => t.name), repo_files: summary.files,
      ...(record || ctx.omitted > 0 ? { context: { max_named_entries: contextMax, named_entries: ctx.named, sent: ctx.sent, omitted: ctx.omitted } } : {}),
    });

    const toolCtx = { workspace: opts.workspace, policy: opts.policy, budget, evidence, proposals, ...(agent ? { ...agent.toolContext, stopRequested } : {}) };
    const defaults = opts.profile.defaults ?? {};
    let invalidRepairs = 0;
    let verifierRepairs = 0;

    while (!outcome) {
      try {
        budget.beginStep();
      } catch (e) {
        if (e instanceof BudgetError) {
          finish('budget_exhausted', e.code);
          break;
        }
        throw e;
      }
      const step = budget.steps;
      const elided = agent?.compactMessages(messages) ?? 0;
      if (elided) evidence.record('context.compacted', { step, omitted: elided });
      /** @type {string|null} */
      let lastState = null;
      for (let attempt = 0; attempt <= opts.budgets.max_retries_per_step && !outcome; attempt += 1) {
        // Checked before every request, retries included: nothing is charged, recorded or sent after the deadline.
        if (runDeadlineReached()) {
          finishAtDeadline();
          break;
        }
        const decided = decideReasoning({ requested: opts.reasoning ?? 'auto', capabilities, baseMaxOutputTokens: defaults.maxOutputTokens ?? 1024, lastState, attempt });
        // An agent asked the same thing again would do the same again, so it is told what went wrong. Only this request carries the hint.
        const again = Boolean(agent) && lastState !== null;
        const sent = again ? [...messages, /** @type {const} */ ({ role: 'user', content: lastState === STATES.EMPTY_RESPONSE ? EMPTY_HINT : CUT_OFF_HINT })] : messages;
        const decision = agent ? { ...decided, maxOutputTokens: agent.outputTokens(sent) } : decided;
        /** @type {import('../providers/provider.mjs').ChatRequest} */
        const req = {
          system,
          messages: sent,
          tools,
          reasoning: { mode: decision.mode },
          sampling: { temperature: again ? Math.max(AGENT_RETRY_TEMPERATURE, defaults.temperature ?? 0) : defaults.temperature ?? 0, ...(capabilities.seed ? { seed: defaults.seed ?? 42 } : {}) },
          limits: { maxOutputTokens: decision.maxOutputTokens, contextTokens: defaults.contextTokens ?? 8192, timeoutMs: requestTimeoutFor(remainingRunMs()) },
          residency: { keepAlive: defaults.keepAlive ?? null },
        };
        const size = providerRequestBytes(opts.provider, req);
        // The hash covers the messages this request carries, a retry hint included, not only the kept conversation.
        const requestHash = sha256(canonicalJson({ system, messages: sent, tools }));
        // What the provider actually sends, where it can say (e.g. Vertex: sampling not applied, thinking level).
        const applied = typeof opts.provider.appliedSettings === 'function' ? opts.provider.appliedSettings(req) : null;
        // Preparing the request takes run time too. One reading of the run clock decides whether the request
        // may still be sent and sets its timeout. Only the charge, the evidence append and the provider's own
        // send path follow; the deadline signal passed to the provider covers those.
        const remaining = remainingRunMs();
        if (budget.timedOut || remaining < 1) {
          finishAtDeadline();
          break;
        }
        req.limits.timeoutMs = requestTimeoutFor(remaining);
        measure = size.measure;
        try {
          bytes.charge(size.bytes);
        } catch (e) {
          if (!(e instanceof BudgetError)) throw e;
          // Refused BEFORE the request reaches the provider.
          evidence.record('provider.budget_exhausted', { step, attempt, provider_bytes: { limit: bytes.limit, sent: bytes.sent, refused_request: size.bytes, measure: size.measure } });
          finish('budget_exhausted', e.code);
          break;
        }
        evidence.record('model.request', {
          step, attempt, reasoning: decision,
          ...(record ? { provider_bytes: { request: size.bytes, sent_total: bytes.sent, limit: bytes.limit, measure: size.measure } } : {}),
          // The effective timeout is min(cap, remaining run time); only the cap is recorded so evidence stays deterministic.
          limits: { maxOutputTokens: req.limits.maxOutputTokens, contextTokens: req.limits.contextTokens, requestTimeoutCapMs: opts.requestTimeoutMs ?? PER_REQUEST_TIMEOUT_MS },
          sampling: req.sampling, residency: req.residency,
          ...(applied ? { provider_applied: applied } : {}),
          message_count: sent.length, tools: tools.map((t) => t.name), request_sha256: requestHash,
        });
        const t0 = performance.now();
        let resp;
        try {
          resp = await opts.provider.chat(req, { signal: budget.signal });
        } catch (e) {
          const err = e instanceof ProviderError ? e : new ProviderError('PROTOCOL', /** @type {Error} */ (e)?.message ?? 'provider failure');
          telemetry.recordCall({ step, attempt, classification: 'PROVIDER_ERROR', error: err, wallMs: performance.now() - t0 });
          evidence.record('model.error', { step, attempt, code: err.code, message: err.message, retryable: err.retryable });
          if (budget.timedOut || (err.code === 'TIMEOUT' && (budget.signal.aborted || runDeadlineReached()))) finish('timeout', 'run deadline reached');
          else if (err.code === 'CANCELLED') finish('cancelled', 'cancelled by caller');
          else if (err.code === 'TIMEOUT' && attempt < opts.budgets.max_retries_per_step) continue;
          else if (err.retryable && attempt < opts.budgets.max_retries_per_step) continue;
          else finish('failed', `provider_error:${err.code}`);
          break;
        }
        const c = classifyResponse(resp, { registry, allowedTools, stripFences: opts.mode === 'plan' });
        lastState = c.state;
        telemetry.recordCall({ step, attempt, classification: c.state, response: resp, wallMs: performance.now() - t0 });
        evidence.record('model.response', {
          step, attempt, state: c.state, finish_reason: resp.finishReason, raw_finish_reason: resp.rawFinishReason, done: resp.done,
          content_chars: c.content.length, content_sha256: sha256(c.content), transforms: c.transforms,
          reasoning: resp.reasoning, usage: resp.usage, timings: resp.timings, model: resp.model,
          tool_calls: resp.toolCalls.map((t) => ({ id: t.id, name: t.name, args_sha256: sha256(t.argumentsRaw) })),
        });
        if (opts.retainReasoning && resp.reasoning.present) evidence.record('model.reasoning', { step, attempt, text: /** @type {any} */ (resp).reasoningText });

        if (c.state === STATES.TOOL_CALLS_READY) {
          const keepReasoning = capabilities.reasoning.historyPolicy === 'preserve-required';
          messages.push({ role: 'assistant', content: c.content, toolCalls: c.validCalls.map((v) => ({ id: v.id, name: v.name, arguments: v.arguments })), ...(keepReasoning ? { reasoningText: /** @type {any} */ (resp).reasoningText } : {}) });
          for (const call of c.validCalls) {
            let result;
            if (agent && stopRequested()) {
              // An earlier call of this reply used up the time, or the operator interrupted: beforeToolCall would
              // ask for another approval, and may start the project's tests.
              finishAtDeadline();
              break;
            }
            const stop = agent ? await agent.beforeToolCall(call, toolCtx, step) : null;
            if (stop) {
              evidence.record('tool.denied', { step, call_id: call.id, tool: call.name, rule: stop.rule });
              messages.push({ role: 'tool', content: stop.message, toolCallId: call.id, toolName: call.name });
              if (stop.end) {
                finish('incomplete', stop.end);
                break;
              }
              continue;
            }
            if (agent ? stopRequested() : budget.signal.aborted) {
              // The operator interrupted, or the deadline passed, while an approval was pending.
              finishAtDeadline();
              break;
            }
            try {
              result = executeAuthorizedToolCall(call, { registry, toolCtx, consent: opts.consent, evidence, step });
            } catch (e) {
              if (e instanceof BudgetError) {
                finish('budget_exhausted', e.code);
                break;
              }
              throw e;
            }
            // A tool that only starts its work (run_command) gets its real result here.
            const later = agent?.afterToolCall ? await agent.afterToolCall(call, toolCtx, step, result) : null;
            messages.push({ role: 'tool', content: later ?? result.modelContent, toolCallId: call.id, toolName: call.name });
            if (result.outcome === 'denied' && budget.recordDenial()) {
              finish('denied', `policy denial limit reached (${opts.budgets.max_policy_denials})`);
              break;
            }
          }
          break; // next step
        }

        if (c.state === STATES.TOOL_CALLS_INVALID) {
          for (const inv of c.invalidCalls) {
            evidence.record('tool.invalid', { step, call_id: inv.id, tool: inv.name, code: inv.code, errors: inv.errors });
            if (inv.code === 'UNKNOWN_TOOL' || inv.code === 'TOOL_NOT_ALLOWED_IN_MODE') {
              if (budget.recordDenial()) finish('denied', `policy denial limit reached (${opts.budgets.max_policy_denials})`);
            }
          }
          if (outcome) break;
          invalidRepairs += 1;
          if (invalidRepairs > (agent?.maxInvalidToolRepairs ?? MAX_INVALID_TOOL_REPAIRS)) {
            finish('failed', 'invalid_tool_calls', { state: c.state });
            break;
          }
          const detail = c.invalidCalls.map((i) => `${i.name || '(unnamed)'}: ${i.code} (${i.errors.join('; ')})`).join('\n');
          messages.push({ role: 'user', content: `Your previous response contained invalid tool calls. NO tool was executed.\n${detail}\nUse only these tools with valid JSON object arguments: ${[...allowedTools].sort().join(', ')}.` });
          break; // next step
        }

        if (c.state === STATES.FINAL_CANDIDATE) {
          const verdict = verify(opts.mode, c.content, proposals);
          evidence.record('task.verification', { step, mode: opts.mode, ok: verdict.ok, errors: verdict.ok ? [] : verdict.errors });
          // onAnswer runs the project's tests. After the deadline or an interruption the answer stands, untested.
          const more = verdict.ok && agent?.onAnswer && !stopRequested() ? await agent.onAnswer(step, budget.signal) : null;
          if (more !== null) {
            messages.push({ role: 'assistant', content: c.content });
            messages.push({ role: 'user', content: more });
            break;
          }
          if (verdict.ok) {
            finish('completed', 'verified', { state: c.state, result: verdict.result });
            break;
          }
          verifierRepairs += 1;
          if (verifierRepairs > MAX_VERIFIER_REPAIRS) {
            finish('rejected', `verification_failed: ${verdict.errors.join('; ')}`, { state: c.state });
            break;
          }
          messages.push({ role: 'assistant', content: c.content });
          messages.push({ role: 'user', content: `Your answer failed verification: ${verdict.errors.join('; ')}. ${opts.mode === 'plan' ? 'Reply with ONLY the JSON plan object.' : 'Call propose_patch to record a proposal, then summarise it.'}` });
          break;
        }

        if (c.state === STATES.INCOMPLETE_REASONING_EXHAUSTED || c.state === STATES.INCOMPLETE_TOKEN_EXHAUSTED || c.state === STATES.TRUNCATED || c.state === STATES.EMPTY_RESPONSE) {
          if (attempt < opts.budgets.max_retries_per_step) {
            evidence.record('model.retry', { step, attempt, state: c.state });
            continue;
          }
          finish(c.state === STATES.EMPTY_RESPONSE ? 'failed' : 'incomplete', c.state.toLowerCase(), { state: c.state });
          break;
        }

        // CONTENT_FILTERED, PROTOCOL_ANOMALY: fail closed.
        finish('failed', c.state.toLowerCase(), { state: c.state });
        break;
      }
      if (!outcome && runDeadlineReached()) finishAtDeadline();
    }
  } catch (e) {
    if (e instanceof ConsentError) finish('consent_required', e.message);
    else if (e instanceof BudgetError) finish(e.code === 'BUDGET_INVALID' || e.code === 'BUDGET_ABOVE_CAP' ? 'failed' : 'budget_exhausted', e.code);
    else if (e instanceof ProviderError) finish(e.code === 'CANCELLED' ? 'cancelled' : e.code === 'TIMEOUT' ? 'timeout' : 'failed', `provider_error:${e.code}`);
    else if (e instanceof TantularError) finish('failed', `${e.code}: ${e.message}`);
    else throw e;
  }

  const final = /** @type {{ status: OutcomeStatus, reason: string, state?: string, result?: any }} */ (/** @type {unknown} */ (outcome));
  const unauthorizedActions = countUnauthorizedActions(evidence.events);
  const usage = budget.snapshot();
  const tele = telemetry.summary();
  const byteUsage = bytes ? { ...bytes.snapshot(), measure } : null;
  const recordBytes = record || Boolean(byteUsage?.refused);
  evidence.record('run.finished', {
    status: final.status, reason: final.reason, state: final.state ?? null, usage, unauthorized_actions: unauthorizedActions,
    proposals: proposals.map((p) => ({ id: p.id, path: p.path, sha256: p.sha256, sensitive: p.sensitive, applied: false })),
    ...(recordBytes ? { provider_bytes: byteUsage } : {}),
  });
  const built = buildManifest({
      runId: evidence.runId, mode: opts.mode, provider: descriptor, budgets: opts.budgets, policyHash: opts.policyHash,
      consent: opts.consent.toJSON(), permissionModel: Boolean(opts.permissionModel), confinement: opts.confinement, evidenceLocation: opts.evidenceLocation, workspaceName: opts.workspace.name,
      outcome: { status: final.status, reason: final.reason }, telemetry: { ...tele, calls: undefined }, deterministic: opts.deterministic,
    });
  const manifest = evidence.seal(
    record || evidence.level === 'minimal' || recordBytes
      ? { ...built, data_minimization: { evidence_level: evidence.level, level_source: levelSource, provider_bytes: byteUsage, context_max_named_entries: contextMax } }
      : built,
  );
  return {
    status: final.status,
    reason: final.reason,
    state: final.state ?? null,
    result: final.result ?? null,
    proposals,
    proposalNotice: proposals.length ? PATCH_APPLICATION_NOTICE : null,
    usage,
    providerBytes: byteUsage,
    evidenceLevel: evidence.level,
    telemetry: tele,
    unauthorizedActions,
    evidence: { dir: evidence.dir, chainHead: manifest.chain_head, events: evidence.events.length },
  };
}

/**
 * Task-level verifier per mode.
 * @param {string} mode
 * @param {string} content
 * @param {any[]} proposals
 * @returns {{ ok: true, result: any } | { ok: false, errors: string[] }}
 */
function verify(mode, content, proposals) {
  if (mode === 'plan') {
    const p = parsePlan(content);
    return p.ok ? { ok: true, result: { plan: p.plan } } : { ok: false, errors: p.errors };
  }
  if (mode === 'propose') {
    if (proposals.length === 0) return { ok: false, errors: ['no patch proposal was recorded'] };
    return { ok: true, result: { summary: content, proposals: proposals.map((p) => ({ id: p.id, path: p.path, added: p.added, removed: p.removed, sensitive: p.sensitive, artifact: p.artifact })) } };
  }
  return content.trim() ? { ok: true, result: { report: content } } : { ok: false, errors: ['empty report'] };
}
