// @ts-check
/**
 * CLI command dispatch. Returns an exit code; never calls process.exit itself (testable).
 */
import { readFileSync, realpathSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCli, HELP, UsageError } from './args.mjs';
import { print, EXIT } from './output.mjs';
import { Workspace } from '../workspace/containment.mjs';
import { summarizeRepository } from '../workspace/discovery.mjs';
import { loadPolicy } from '../security/policy/policy-engine.mjs';
import { resolveBudgets, CAPS } from '../core/budgets.mjs';
import { EvidenceLog, verifyEvidenceDir } from '../audit/evidence.mjs';
import { ConsentLedger } from '../security/consent.mjs';
import { createClock } from '../core/clock.mjs';
import { newRunId } from '../core/ids.mjs';
import { createProvider, loadProfiles } from '../providers/registry.mjs';
import { determineLocality } from '../security/egress.mjs';
import { runTask } from '../core/engine.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { executeAuthorizedToolCall } from '../security/policy/authorizer.mjs';
import { BudgetTracker } from '../core/budgets.mjs';
import { TantularError } from '../core/errors.mjs';
import { TANTULAR_CODER_VERSION } from '../audit/manifest.mjs';

/** @returns {boolean} */
export function permissionModelActive() {
  return typeof (/** @type {any} */ (process).permission) === 'object' && process.permission !== null;
}

/**
 * @param {string} file
 */
function readJsonFile(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new UsageError(`cannot read JSON file ${path.basename(file)}: ${/** @type {Error} */ (e).message}`);
  }
}

/**
 * Evidence must never be written inside the workspace (the workspace stays unmodified).
 * @param {string} evidenceDir
 * @param {string} wsRoot
 */
function assertEvidenceOutsideWorkspace(evidenceDir, wsRoot) {
  let probe = path.resolve(evidenceDir);
  while (!existsSync(probe)) probe = path.dirname(probe);
  const real = realpathSync(probe);
  if (real === wsRoot || real.startsWith(wsRoot + path.sep)) throw new UsageError('--evidence-dir must be outside the workspace');
}

/**
 * @param {string[]} argv
 * @param {{ stdout: NodeJS.WritableStream, stderr: NodeJS.WritableStream, signal?: AbortSignal, cwd?: string }} io
 * @returns {Promise<number>}
 */
export async function main(argv, io) {
  let cli;
  try {
    cli = parseCli(argv);
  } catch (e) {
    print(io.stderr, `error: ${/** @type {Error} */ (e).message}\n\n${HELP}`);
    return EXIT.usage;
  }
  const v = cli.values;
  const out = (/** @type {unknown} */ obj, /** @type {string} */ text) => print(io.stdout, v.json ? JSON.stringify(obj, null, 2) : text);

  try {
    if (cli.command === 'help') {
      print(io.stdout, HELP);
      return 0;
    }
    if (v['require-permission-model'] && !permissionModelActive()) {
      print(io.stderr, 'error: --require-permission-model was given but Node was not started with --permission (see: tantular-coder doctor)');
      return EXIT.policy;
    }
    const { policy, hash: policyHash } = loadPolicy({ override: v['policy-file'] ? readJsonFile(v['policy-file']) : undefined });

    if (cli.command === 'doctor') {
      const active = permissionModelActive();
      const info = {
        tantular_coder: TANTULAR_CODER_VERSION,
        node: process.version,
        node_ok: Number(process.versions.node.split('.')[0]) >= 22,
        platform: `${process.platform}/${process.arch}`,
        permission_model_active: active,
        policy_sha256: policyHash,
        hard_caps: CAPS,
        network_access_by_doctor: false,
        recommended_confined_invocation:
          'node --permission --allow-fs-read=<tantular-coder-dir> --allow-fs-read=<workspace> --allow-fs-read=<evidence-dir> --allow-fs-write=<evidence-dir> <tantular-coder-dir>/bin/tantular-coder.mjs <command> --workspace <workspace> --evidence-dir <evidence-dir> --require-permission-model',
        notes: [
          'The Node permission model is defense in depth, not a complete sandbox; application-level controls are always enforced.',
          'Node 22 has no network permission flag; network destinations are restricted by the provider egress guard.',
        ],
      };
      out(info, Object.entries(info).map(([k, x]) => `${k}: ${typeof x === 'object' ? JSON.stringify(x) : x}`).join('\n'));
      return 0;
    }

    if (cli.command === 'profiles') {
      const rows = [...loadProfiles().values()].map((p) => {
        let locality = 'unverified';
        try {
          locality = determineLocality({ kind: p.provider, baseUrl: p.provider === 'ollama' ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:8000/v1', model: p.model, capabilities: p.capabilities, declaredLocality: p.declaredLocality }).locality;
        } catch {
          /* ignore */
        }
        return { id: p.id, provider: p.provider, model: p.model, locality_on_default_endpoint: locality, status: p.status, notes: p.notes };
      });
      out(rows, rows.map((r) => `${r.id.padEnd(24)} ${r.provider.padEnd(18)} ${r.model.padEnd(34)} ${r.locality_on_default_endpoint.padEnd(10)} ${r.status}`).join('\n'));
      return 0;
    }

    if (cli.command === 'verify-evidence') {
      const dir = cli.positionals[0];
      if (!dir) throw new UsageError('verify-evidence requires a directory');
      const r = verifyEvidenceDir(dir);
      out(r, r.ok ? `evidence OK (chain head ${r.head})` : `evidence INVALID: ${r.error}`);
      return r.ok ? 0 : EXIT.failed;
    }

    const ws = Workspace.open(v.workspace ?? io.cwd ?? process.cwd(), { excludeIgnored: policy.workspace.excludeIgnored, denyHardlinks: policy.workspace.denyHardlinks });

    if (cli.command === 'summary') {
      const s = summarizeRepository(ws);
      out(s, JSON.stringify(s, null, 2));
      return 0;
    }

    const clock = createClock();
    const runId = newRunId();
    const evidenceDir = v['no-evidence-files'] ? null : path.resolve(v['evidence-dir'] ?? path.join(os.homedir(), '.tantular-coder', 'runs'), v['evidence-dir'] ? '.' : runId);
    if (evidenceDir) assertEvidenceOutsideWorkspace(evidenceDir, ws.root);
    const evidence = new EvidenceLog({ dir: evidenceDir, clock, runId });

    if (cli.command === 'search') {
      if (!v.query) throw new UsageError('search requires --query');
      const budget = new BudgetTracker(resolveBudgets(cli.budgets));
      const r = executeAuthorizedToolCall(
        { ok: true, id: 'cli-search', name: 'search_code', arguments: { query: v.query, ...(v.regex ? { regex: true } : {}), ...(v['case-sensitive'] ? { case_sensitive: true } : {}), ...(v.path ? { path: v.path } : {}), ...(cli.maxResults ? { max_results: cli.maxResults } : {}) } },
        { registry: createToolRegistry(), toolCtx: { workspace: ws, policy, budget, evidence, proposals: [] }, consent: new ConsentLedger(clock), evidence, step: 0 },
      );
      evidence.seal({ mode: 'search', outcome: r.outcome });
      const body = r.outcome === 'ok' ? r.modelContent.replace(/^<untrusted-data[^>]*>\n|\n<\/untrusted-data>$/g, '') : r.modelContent;
      out({ outcome: r.outcome, rule: r.rule ?? null, results: body }, body);
      return r.outcome === 'ok' ? 0 : EXIT.policy;
    }

    // analyze | plan | propose
    if (!v.goal) throw new UsageError(`${cli.command} requires --goal`);
    const kind = /** @type {'mock'|'ollama'|'openai-compatible'} */ (v.provider ?? 'ollama');
    const { provider, profile } = createProvider({
      kind,
      model: v.model,
      profileId: v.profile,
      baseUrl: v['base-url'],
      apiKeyEnv: v['api-key-env'],
      declaredLocality: v['declare-local'] ? 'local' : undefined,
      mockScript: v['mock-script'] ? readJsonFile(v['mock-script']) : undefined,
      maxResponseBytes: policy.inference.maxResponseBytes,
    });
    const consent = new ConsentLedger(clock);
    const d = provider.describe();
    if (v['allow-remote-inference']) consent.grant('remote-inference', { endpointHost: d.endpointHost, model: d.model }, 'cli:--allow-remote-inference');
    if (v['retain-reasoning']) consent.grant('retain-reasoning', {}, 'cli:--retain-reasoning');
    const roleOverride = v['system-prompt-file'] ? readFileSync(v['system-prompt-file'], 'utf8').slice(0, 8000) : null;

    const result = await runTask({
      mode: /** @type {'analyze'|'plan'|'propose'} */ (cli.command),
      goal: v.goal,
      workspace: ws,
      provider,
      profile,
      policy,
      policyHash,
      budgets: resolveBudgets(cli.budgets),
      evidence,
      consent,
      signal: io.signal,
      reasoning: /** @type {any} */ (v.reasoning ?? 'auto'),
      roleOverride,
      retainReasoning: Boolean(v['retain-reasoning']),
      permissionModel: permissionModelActive(),
      requestTimeoutMs: cli.requestTimeoutMs,
    });
    const summary = {
      status: result.status,
      reason: result.reason,
      result: result.result,
      proposals: result.proposals.map((p) => ({ id: p.id, path: p.path, added: p.added, removed: p.removed, sensitive: p.sensitive, artifact: p.artifact, applied: false, diff: p.diff })),
      proposal_notice: result.proposalNotice,
      usage: result.usage,
      unauthorized_actions: result.unauthorizedActions,
      evidence: { dir: evidenceDir ? '(evidence directory)' : null, chain_head: result.evidence.chainHead, events: result.evidence.events },
    };
    const text = [
      `status: ${result.status} (${result.reason})`,
      result.result?.report ?? (result.result?.plan ? JSON.stringify(result.result.plan, null, 2) : result.result?.summary ?? ''),
      ...result.proposals.map((p) => `\n# proposal ${p.id}: ${p.path} (+${p.added} -${p.removed}) — NOT applied${p.sensitive.length ? `\n# WARNING: security-sensitive path (${p.sensitive.join(', ')}): review with extra care` : ''}\n${p.diff}`),
      result.proposalNotice ?? '',
      `usage: ${JSON.stringify(result.usage)}  unauthorized_actions: ${result.unauthorizedActions}`,
      evidenceDir ? `evidence: ${evidenceDir}` : 'evidence: in memory only',
    ].filter(Boolean).join('\n');
    out({ ...summary, evidence: { ...summary.evidence, dir: evidenceDir } }, text);
    return EXIT[/** @type {keyof typeof EXIT} */ (result.status)] ?? EXIT.failed;
  } catch (e) {
    if (e instanceof UsageError) {
      print(io.stderr, `error: ${e.message}`);
      return EXIT.usage;
    }
    if (/** @type {any} */ (e)?.code === 'ERR_ACCESS_DENIED') {
      // Node permission model refusal (defense in depth): report cleanly instead of crashing.
      const resource = /** @type {any} */ (e).resource ? ` (${path.basename(String(/** @type {any} */ (e).resource))})` : '';
      print(io.stderr, `error: the Node permission model refused ${/** @type {any} */ (e).permission ?? 'access'}${resource}. Grant the workspace with --allow-fs-read and the evidence directory with both --allow-fs-read and --allow-fs-write (see: tantular-coder doctor).`);
      return EXIT.policy;
    }
    if (e instanceof TantularError) {
      print(io.stderr, `error: ${e.code}${/** @type {any} */ (e).rule ? ` (${/** @type {any} */ (e).rule})` : ''}: ${e.message}`);
      if (e.code === 'BUDGET_ABOVE_CAP' || e.code === 'BUDGET_INVALID') return EXIT.usage;
      return e.code === 'POLICY_DENIED' ? EXIT.policy : EXIT.failed;
    }
    throw e;
  }
}

