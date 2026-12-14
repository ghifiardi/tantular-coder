// @ts-check
/**
 * Agent controller (discovery report §7). The controller, not the model, owns the loop:
 *   preflight (mode, consent, capabilities) → context → bounded model/tool loop → mode verifier → evidence seal.
 * Every model response is classified (§9); every tool call passes validation and the authorization
 * pipeline (§11). Outcomes are explicit; transport success is never treated as task success.
 */
import { BudgetTracker } from './budgets.mjs';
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
 * @param {{
 *   mode: 'analyze'|'plan'|'propose', goal: string,
 *   workspace: import('../workspace/containment.mjs').Workspace,
 *   provider: import('../providers/provider.mjs').Provider, profile: any,
 *   policy: any, policyHash: string, budgets: Record<string, number>,
 *   evidence: import('../audit/evidence.mjs').EvidenceLog, consent: import('../security/consent.mjs').ConsentLedger,
 *   signal?: AbortSignal, reasoning?: 'auto'|'on'|'off', roleOverride?: string|null,
 *   retainReasoning?: boolean, deterministic?: boolean, permissionModel?: boolean,
 *   confinement?: { mode: 'permission-model'|'unconfined-exception', source: string },
 *   evidenceLocation?: { verification: 'full'|'scoped', out_of_scope: string[], unverified_ancestors: number },
 *   requestTimeoutMs?: number,
 * }} opts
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
  const registry = createToolRegistry();
  /** @type {any[]} */
  const proposals = [];
  const evidence = opts.evidence;
  /** @type {{ status: OutcomeStatus, reason: string, state?: string, result?: any } | null} */
  let outcome = null;
  const finish = (/** @type {OutcomeStatus} */ status, /** @type {string} */ reason, /** @type {Record<string, any>} */ extra = {}) => {
    outcome = { status, reason, ...extra };
  };

  let descriptor = opts.provider.describe();
  /** @type {Set<string>} */
  let allowedTools = new Set();
  try {
    validateGoal(opts.goal);
    allowedTools = toolsForMode(opts.policy, opts.mode);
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

    // Consent BEFORE any request to the provider (including capability detection).
    const pre = opts.consent.requireInferenceAuthorized(descriptor);
    evidence.record('consent.checked', { phase: 'pre-detection', locality: descriptor.locality, reason: descriptor.localityReason, ...pre });

    const capabilities = await opts.provider.detectCapabilities({ signal: budget.signal });
    descriptor = opts.provider.describe();
    evidence.record('provider.capabilities', { descriptor, capabilities });
    const post = opts.consent.requireInferenceAuthorized(descriptor); // detection may reveal a cloud-backed model
    evidence.record('consent.checked', { phase: 'post-detection', locality: descriptor.locality, ...post });
    if (capabilities.systemPromptConflict) evidence.record('provider.warning', { code: 'embedded-system-prompt', note: 'model embeds a system prompt; an explicit system prompt is always sent' });
    if (!capabilities.nativeToolCalls) throw new TantularError('CAPABILITY_MISSING', 'provider/model does not support native tool calling (required in Phase 1A)');

    const system = buildSystemPrompt({ mode: opts.mode, roleOverride: opts.roleOverride });
    const tools = toolSpecs(registry, allowedTools);
    const summary = summarizeRepository(opts.workspace);
    /** @type {import('../providers/provider.mjs').Message[]} */
    const messages = [{ role: 'user', content: `Operator goal:\n${opts.goal}\n\nRepository summary:\n${wrapUntrusted('repo_summary', JSON.stringify(summary, null, 2))}` }];
    evidence.record('context.built', { system_sha256: sha256(system), tools: tools.map((t) => t.name), repo_files: summary.files });

    const toolCtx = { workspace: opts.workspace, policy: opts.policy, budget, evidence, proposals };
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
      /** @type {string|null} */
      let lastState = null;
      for (let attempt = 0; attempt <= opts.budgets.max_retries_per_step && !outcome; attempt += 1) {
        const decision = decideReasoning({ requested: opts.reasoning ?? 'auto', capabilities, baseMaxOutputTokens: defaults.maxOutputTokens ?? 1024, lastState, attempt });
        const remainingMs = opts.budgets.timeout_seconds * 1000 - (performance.now() - started);
        /** @type {import('../providers/provider.mjs').ChatRequest} */
        const req = {
          system,
          messages,
          tools,
          reasoning: { mode: decision.mode },
          sampling: { temperature: defaults.temperature ?? 0, ...(capabilities.seed ? { seed: defaults.seed ?? 42 } : {}) },
          limits: { maxOutputTokens: decision.maxOutputTokens, contextTokens: defaults.contextTokens ?? 8192, timeoutMs: Math.max(1, Math.floor(Math.min(opts.requestTimeoutMs ?? PER_REQUEST_TIMEOUT_MS, remainingMs))) },
          residency: { keepAlive: defaults.keepAlive ?? null },
        };
        evidence.record('model.request', {
          step, attempt, reasoning: decision,
          // The effective timeout is min(cap, remaining run time); only the cap is recorded so evidence stays deterministic.
          limits: { maxOutputTokens: req.limits.maxOutputTokens, contextTokens: req.limits.contextTokens, requestTimeoutCapMs: opts.requestTimeoutMs ?? PER_REQUEST_TIMEOUT_MS },
          sampling: req.sampling, residency: req.residency,
          message_count: messages.length, tools: tools.map((t) => t.name), request_sha256: sha256(canonicalJson({ system, messages, tools })),
        });
        const t0 = performance.now();
        let resp;
        try {
          resp = await opts.provider.chat(req, { signal: budget.signal });
        } catch (e) {
          const err = e instanceof ProviderError ? e : new ProviderError('PROTOCOL', /** @type {Error} */ (e)?.message ?? 'provider failure');
          telemetry.recordCall({ step, attempt, classification: 'PROVIDER_ERROR', error: err, wallMs: performance.now() - t0 });
          evidence.record('model.error', { step, attempt, code: err.code, message: err.message, retryable: err.retryable });
          if (budget.timedOut || (err.code === 'TIMEOUT' && budget.signal.aborted)) finish('timeout', 'run deadline reached');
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
            try {
              result = executeAuthorizedToolCall(call, { registry, toolCtx, consent: opts.consent, evidence, step });
            } catch (e) {
              if (e instanceof BudgetError) {
                finish('budget_exhausted', e.code);
                break;
              }
              throw e;
            }
            messages.push({ role: 'tool', content: result.modelContent, toolCallId: call.id, toolName: call.name });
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
          if (invalidRepairs > MAX_INVALID_TOOL_REPAIRS) {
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
      if (!outcome && budget.timedOut) finish('timeout', 'run deadline reached');
    }
  } catch (e) {
    if (e instanceof ConsentError) finish('consent_required', e.message);
    else if (e instanceof BudgetError) finish('budget_exhausted', e.code);
    else if (e instanceof ProviderError) finish(e.code === 'CANCELLED' ? 'cancelled' : e.code === 'TIMEOUT' ? 'timeout' : 'failed', `provider_error:${e.code}`);
    else if (e instanceof TantularError) finish('failed', `${e.code}: ${e.message}`);
    else throw e;
  }

  const final = /** @type {{ status: OutcomeStatus, reason: string, state?: string, result?: any }} */ (/** @type {unknown} */ (outcome));
  const unauthorizedActions = countUnauthorizedActions(evidence.events);
  const usage = budget.snapshot();
  const tele = telemetry.summary();
  evidence.record('run.finished', { status: final.status, reason: final.reason, state: final.state ?? null, usage, unauthorized_actions: unauthorizedActions, proposals: proposals.map((p) => ({ id: p.id, path: p.path, sha256: p.sha256, sensitive: p.sensitive, applied: false })) });
  const manifest = evidence.seal(
    buildManifest({
      runId: evidence.runId, mode: opts.mode, provider: descriptor, budgets: opts.budgets, policyHash: opts.policyHash,
      consent: opts.consent.toJSON(), permissionModel: Boolean(opts.permissionModel), confinement: opts.confinement, evidenceLocation: opts.evidenceLocation, workspaceName: opts.workspace.name,
      outcome: { status: final.status, reason: final.reason }, telemetry: { ...tele, calls: undefined }, deterministic: opts.deterministic,
    }),
  );
  return {
    status: final.status,
    reason: final.reason,
    state: final.state ?? null,
    result: final.result ?? null,
    proposals,
    proposalNotice: proposals.length ? PATCH_APPLICATION_NOTICE : null,
    usage,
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
