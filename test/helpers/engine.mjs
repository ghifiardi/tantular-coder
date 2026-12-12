// Helper to run the engine against a temp workspace and a scripted mock model.
import path from 'node:path';
import { runTask } from '../../src/core/engine.mjs';
import { Workspace } from '../../src/workspace/containment.mjs';
import { loadPolicy } from '../../src/security/policy/policy-engine.mjs';
import { resolveBudgets } from '../../src/core/budgets.mjs';
import { EvidenceLog } from '../../src/audit/evidence.mjs';
import { ConsentLedger } from '../../src/security/consent.mjs';
import { createClock } from '../../src/core/clock.mjs';
import { MockProvider } from '../../src/providers/mock.mjs';
import { makeWorkspace, hashTree, tempDir } from './fs.mjs';

export const MOCK_PROFILE = { id: 'mock', defaults: { contextTokens: 8192, maxOutputTokens: 1024, temperature: 0, keepAlive: null } };

/**
 * @param {{ files: Record<string,string>, script?: any[], provider?: any, mode?: string, goal?: string, budgets?: object,
 *           grants?: any[], signal?: AbortSignal, persist?: boolean, setup?: (root: string) => void, requestTimeoutMs?: number,
 *           retainReasoning?: boolean, reasoning?: string }} o
 */
export async function runWithMock(o) {
  const w = makeWorkspace(o.files);
  try {
    o.setup?.(w.root);
    const before = hashTree(w.root);
    const clock = createClock({ fixedIso: '2026-01-01T00:00:00.000Z' });
    const evidenceDir = o.persist ? path.join(tempDir('tc-ev-'), 'run') : null;
    const evidence = new EvidenceLog({ dir: evidenceDir, clock, runId: 'run-test' });
    const consent = new ConsentLedger(clock);
    for (const g of o.grants ?? []) consent.grant(g.kind, g.scope, 'test:grant');
    const provider = o.provider ?? new MockProvider({ script: o.script ?? [] });
    const { policy, hash } = loadPolicy();
    const result = await runTask({
      mode: /** @type {any} */ (o.mode ?? 'analyze'),
      goal: o.goal ?? 'Explain what this repository does.',
      workspace: Workspace.open(w.root),
      provider,
      profile: MOCK_PROFILE,
      policy,
      policyHash: hash,
      budgets: resolveBudgets(o.budgets ?? {}),
      evidence,
      consent,
      signal: o.signal,
      deterministic: true,
      requestTimeoutMs: o.requestTimeoutMs,
      retainReasoning: o.retainReasoning,
      reasoning: /** @type {any} */ (o.reasoning),
    });
    const after = hashTree(w.root);
    return { result, evidence, provider, workspaceUnchanged: before === after, evidenceDir };
  } finally {
    w.cleanup();
  }
}

export const tc = (name, args) => ({ name, arguments: args });
