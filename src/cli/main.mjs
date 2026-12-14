// @ts-check
/**
 * CLI command dispatch. Returns an exit code; never calls process.exit itself (testable).
 */
import { readFileSync, realpathSync, existsSync, statSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCli, HELP, UsageError, MODEL_COMMANDS } from './args.mjs';
import { print, EXIT } from './output.mjs';
import { Workspace } from '../workspace/containment.mjs';
import { summarizeRepository } from '../workspace/discovery.mjs';
import { loadPolicy } from '../security/policy/policy-engine.mjs';
import { resolveBudgets, CAPS } from '../core/budgets.mjs';
import { EvidenceLog, verifyEvidenceDir } from '../audit/evidence.mjs';
import { checkEvidenceLocation, canonicalPath } from '../audit/evidence-location.mjs';
import { ConsentLedger } from '../security/consent.mjs';
import { createClock } from '../core/clock.mjs';
import { newRunId } from '../core/ids.mjs';
import { createProvider, loadProfiles } from '../providers/registry.mjs';
import { determineLocality } from '../security/egress.mjs';
import { runTask, validateGoal } from '../core/engine.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { executeAuthorizedToolCall } from '../security/policy/authorizer.mjs';
import { BudgetTracker } from '../core/budgets.mjs';
import { TantularError, PolicyError } from '../core/errors.mjs';
import { TANTULAR_CODER_VERSION, evidenceLocationRecord } from '../audit/manifest.mjs';

/** @returns {boolean} */
export function permissionModelActive() {
  return typeof (/** @type {any} */ (process).permission) === 'object' && process.permission !== null;
}

/** Tantular Coder installation directory (the parent of bin/ and src/). */
const INSTALL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Default evidence root; each run writes to <root>/<run-id>. */
const defaultEvidenceRoot = () => path.join(os.homedir(), '.tantular-coder', 'runs');

export const UNCONFINED_WARNING = [
  'WARNING: SECURITY EXCEPTION (--allow-unconfined): running WITHOUT the Node permission model.',
  '  Not in effect: runtime filesystem read/write restrictions, and runtime child-process and worker restrictions.',
  '  Still enforced: workspace containment, tool authorization and schemas, secret redaction, egress and',
  '  remote-inference consent, budgets and timeouts, proposal-only patches, evidence hash chain.',
  '  This run is NOT equivalent to a confined run. If the run starts, the exception is recorded in the evidence log',
  '  before any provider request (in memory only with --no-evidence-files) and in the manifest only if the run is sealed;',
  '  a setup failure before the run starts leaves this warning as the only record.',
].join('\n');

/**
 * Decide the execution confinement of a model-driven command (Phase 1B H01). Fails closed: without
 * the Node permission model, only the operator's explicit --allow-unconfined flag permits a run.
 * There is no automatic fallback, and nothing other than the command line can set the exception.
 * @param {boolean} active whether Node's permission model is active
 * @param {boolean} allowUnconfined whether the operator passed --allow-unconfined
 * @returns {{ ok: true, confinement: { mode: 'permission-model'|'unconfined-exception', source: string } } | { ok: false, message: string }}
 */
export function resolveConfinement(active, allowUnconfined) {
  if (active) return { ok: true, confinement: { mode: 'permission-model', source: 'node --permission' } };
  if (allowUnconfined) return { ok: true, confinement: { mode: 'unconfined-exception', source: 'cli:--allow-unconfined' } };
  return {
    ok: false,
    message:
      'refusing to run: analyze, plan and propose require the Node permission model (start Node with --permission and scoped --allow-fs-read/--allow-fs-write grants; run "tantular-coder doctor --workspace <dir> --evidence-dir <empty dir> --provider <p> [--model <m> | --profile <id> | --mock-script <f>]" to build a confined command; it is marked ready only when every prerequisite it can check offline is met, otherwise it is a template listing what is missing). To accept the documented security exception instead, pass --allow-unconfined.',
  };
}

/** POSIX shell quoting for printed commands: every real value is quoted unless it is plainly safe. @param {string} s */
const shq = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

/**
 * A command token: either a real value, or a value with an internal template slot. Slots are created
 * only by this module (never from caller input), so a real path that looks like "<workspace>" is
 * still treated, and quoted, as a literal value.
 * @typedef {{ value: string } | { prefix: string, slot: string }} Token
 */
/** @param {Token} t */
const render = (t) => ('slot' in t ? `${t.prefix ? shq(t.prefix) : ''}<${t.slot}>` : shq(t.value));

/** @param {string} p */
const canonicalIfExists = (p) => {
  const abs = path.resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
};

/** @param {string} p */
const canonicalOrResolved = (p) => {
  try {
    return canonicalPath(p);
  } catch {
    return path.resolve(p);
  }
};

/** @param {string} p */
const isDir = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Options that change a model run but that doctor does not put into a ready command (consent and extra inputs stay explicit operator steps). */
const DOCTOR_UNREPRESENTABLE = ['system-prompt-file', 'retain-reasoning', 'allow-remote-inference', 'no-evidence-files', 'api-key-env'];
const BUDGET_FLAGS = /** @type {const} */ ({ max_steps: '--max-steps', max_tool_calls: '--max-tool-calls', timeout_seconds: '--timeout-seconds', max_bytes_read: '--max-bytes-read' });

/**
 * A caller-supplied option value as tokens. A value that begins with "-" uses the --name=value form,
 * which the strict CLI parser accepts and does not mistake for an option.
 * @param {string} name @param {string} value @returns {Token[]}
 */
const optionTokens = (name, value) => (value.startsWith('-') ? [{ value: `${name}=${value}` }] : [{ value: name }, { value }]);

/**
 * Build the confined invocation printed by `doctor` (offline: no provider is contacted, and
 * remote-inference consent is never added). The command is marked ready to run only when every
 * prerequisite doctor can check offline is satisfied; otherwise it is a template with explicit
 * slots and a list of what is missing. Readiness cannot prove that a live provider is available.
 * Supplied restrictions (a policy file, budgets, the request timeout, reasoning) are carried into the
 * command; options it cannot represent make the result incomplete.
 * @param {{ workspace?: string, evidenceDir?: string, provider?: string, model?: string, profile?: string,
 *           baseUrl?: string, declareLocal?: boolean, mockScript?: string, goal?: string, policyFile?: string,
 *           policyHash?: string, budgets?: Record<string, number>, requestTimeoutMs?: number, reasoning?: string,
 *           unrepresentable?: string[] }} o
 */
export function confinedInvocation(o) {
  /** @type {string[]} */
  const missing = [];
  const tc = canonicalIfExists(INSTALL_DIR);
  const kind = o.provider ?? 'ollama';

  /** @type {Token} */
  let wsTok = { prefix: '', slot: 'workspace' };
  let wsRoot = null;
  if (!o.workspace) missing.push('--workspace <dir> is required');
  else {
    try {
      wsRoot = Workspace.open(o.workspace).root;
      wsTok = { value: wsRoot };
    } catch (e) {
      missing.push(`workspace: ${/** @type {Error} */ (e).message}`);
      wsTok = { value: canonicalIfExists(o.workspace) };
    }
  }

  const explicitEv = Boolean(o.evidenceDir);
  const evPath = explicitEv ? canonicalOrResolved(/** @type {string} */ (o.evidenceDir)) : defaultEvidenceRoot();
  if (!isDir(evPath)) missing.push(explicitEv ? `the evidence directory must already exist (create it with mode 700): ${evPath}` : `the default evidence root must already exist (create it with mode 700): ${evPath}`);
  else if (explicitEv && readdirSync(evPath).length > 0) missing.push(`the evidence directory must be empty: ${evPath}`);
  if (wsRoot && isDir(evPath) && (evPath === wsRoot || evPath.startsWith(wsRoot + path.sep))) missing.push('the evidence directory must be outside the workspace');
  // H02 evidence-location policy (T25/T26), on the path as given (so a symlink is seen as such). For
  // the default root, a not-yet-existing run directory below it is checked.
  if (wsRoot) {
    try {
      const loc = checkEvidenceLocation({
        dir: explicitEv ? path.resolve(/** @type {string} */ (o.evidenceDir)) : path.join(evPath, 'run-id'),
        workspaceRoot: wsRoot,
        permissionModel: permissionModelActive(),
      });
      for (const nv of loc.out_of_scope) missing.push(`evidence location: ${nv} could not be verified under the permission model; run doctor without --permission`);
    } catch (e) {
      const rule = /** @type {any} */ (e)?.rule;
      if (!(e instanceof PolicyError)) throw e;
      // emptiness and workspace overlap are already reported above with their established wording
      if (rule !== 'evidence-not-empty' && rule !== 'evidence-inside-workspace') missing.push(`evidence location (${rule}): ${e.message}`);
    }
  }

  /** @type {Token[]} */
  const providerArgs = [];
  /** @type {Token[]} */
  const extraGrants = [];
  if (!['mock', 'ollama', 'openai-compatible'].includes(kind)) missing.push('--provider must be mock, ollama or openai-compatible');
  else if (kind === 'mock') {
    providerArgs.push({ value: '--provider' }, { value: 'mock' });
    if (!o.mockScript) {
      missing.push('--mock-script <file> is required for the mock provider');
      providerArgs.push({ value: '--mock-script' }, { prefix: '', slot: 'script.json' });
      extraGrants.push({ prefix: '--allow-fs-read=', slot: 'script.json' });
    } else {
      const script = canonicalIfExists(o.mockScript);
      try {
        if (!Array.isArray(JSON.parse(readFileSync(script, 'utf8')))) throw new Error('not a JSON array');
      } catch (e) {
        missing.push(`--mock-script must be a readable JSON array: ${/** @type {Error} */ (e).message}`);
      }
      providerArgs.push({ value: '--mock-script' }, { value: script });
      extraGrants.push({ value: `--allow-fs-read=${script}` });
    }
  } else {
    providerArgs.push({ value: '--provider' }, { value: kind });
    if (o.model) providerArgs.push(...optionTokens('--model', o.model));
    if (o.profile) providerArgs.push(...optionTokens('--profile', o.profile));
    if (o.baseUrl) providerArgs.push(...optionTokens('--base-url', o.baseUrl));
    if (o.declareLocal) providerArgs.push({ value: '--declare-local' });
    if (!o.model && !o.profile) {
      missing.push('--model or --profile is required for this provider');
      providerArgs.push({ value: '--model' }, { prefix: '', slot: 'model' });
    } else {
      try {
        const { provider } = createProvider({ kind: /** @type {any} */ (kind), model: o.model, profileId: o.profile, baseUrl: o.baseUrl, declaredLocality: o.declareLocal ? 'local' : undefined, maxResponseBytes: 1 });
        const d = provider.describe();
        if (d.locality !== 'local') missing.push(`remote-inference consent: this endpoint or model is classified "${d.locality}"; doctor never adds --allow-remote-inference (an explicit operator decision)`);
      } catch (e) {
        missing.push(`provider configuration: ${/** @type {Error} */ (e).message}`);
      }
    }
  }

  // Run configuration: carried over, or reported as not representable.
  /** @type {Token[]} */
  const runArgs = [];
  if (o.policyFile) {
    const pf = canonicalIfExists(o.policyFile);
    extraGrants.push({ value: `--allow-fs-read=${pf}` });
    runArgs.push({ value: '--policy-file' }, { value: pf });
  }
  try {
    const requested = o.budgets ?? {};
    resolveBudgets(requested); // the same rule the model command applies
    for (const [k, flag] of Object.entries(BUDGET_FLAGS)) if (requested[k] !== undefined) runArgs.push({ value: flag }, { value: String(requested[k]) });
  } catch (e) {
    missing.push(`budget: ${/** @type {Error} */ (e).message}`);
  }
  if (o.requestTimeoutMs !== undefined) runArgs.push({ value: '--request-timeout-ms' }, { value: String(o.requestTimeoutMs) });
  if (o.reasoning !== undefined) {
    if (['auto', 'on', 'off'].includes(o.reasoning)) runArgs.push({ value: '--reasoning' }, { value: o.reasoning });
    else missing.push('--reasoning must be auto, on or off');
  }
  for (const flag of o.unrepresentable ?? []) {
    missing.push(`--${flag}: doctor does not put this option into a ready command (consent and extra inputs stay explicit operator steps); add it yourself, with any read grant it needs`);
  }
  const goal = o.goal ?? 'Describe this repository';
  try {
    validateGoal(goal);
  } catch (e) {
    missing.push(`--goal: ${/** @type {Error} */ (e).message}`);
  }

  /** @type {Token[]} */
  const tokens = [
    { value: process.execPath },
    { value: '--permission' },
    { value: `--allow-fs-read=${tc}` },
    'slot' in wsTok ? { prefix: '--allow-fs-read=', slot: wsTok.slot } : { value: `--allow-fs-read=${wsTok.value}` },
    { value: `--allow-fs-read=${evPath}` },
    { value: `--allow-fs-write=${evPath}` },
    ...extraGrants,
    { value: path.join(tc, 'bin', 'tantular-coder.mjs') },
    { value: 'analyze' },
    { value: '--workspace' },
    wsTok,
    ...(explicitEv ? [{ value: '--evidence-dir' }, { value: evPath }] : []),
    ...providerArgs,
    ...runArgs,
    { value: `--goal=${goal}` }, // one token: a goal that begins with "-" is never parsed as an option
  ];
  const slots = tokens.filter((t) => 'slot' in t).map((t) => /** @type {{slot:string}} */ (t).slot);
  const ready = missing.length === 0 && slots.length === 0;
  return {
    ready_to_run: ready,
    argv: ready ? tokens.map((t) => /** @type {{value:string}} */ (t).value) : null,
    command: tokens.map(render).join(' '),
    slots: [...new Set(slots)],
    missing,
    policy_sha256: o.policyHash ?? null,
    grant_scope: [
      explicitEv
        ? 'Read and write: the explicit evidence directory only (it must exist and be empty).'
        : 'Read and write: the entire evidence root, including earlier runs stored there. Prefer --evidence-dir <empty dir> for per-run scope.',
      'Read: the Tantular Coder installation, the workspace and any file given to --mock-script or --policy-file.',
      'Starting Node with these flags activates the permission model; doctor does not validate the grants Node actually receives (planned: H03).',
    ],
    requirements: [
      'Replace "analyze" and the goal as needed (plan and propose use the same grants).',
      'A --policy-file, budgets, --request-timeout-ms and --reasoning given to doctor are carried into the command; --system-prompt-file, --retain-reasoning, --allow-remote-inference, --no-evidence-files and --api-key-env make it incomplete.',
      'Readiness is checked offline: doctor does not contact the provider, so it cannot confirm that a live model is available.',
      'Node 22 has no network permission: provider destinations are restricted by the application egress guard and remote-inference consent.',
    ],
  };
}

/** @param {string} file */
function readJsonFile(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new UsageError(`cannot read JSON file ${path.basename(file)}: ${/** @type {Error} */ (e).message}`);
  }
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
    // Secure by default (H01): decided before any policy, workspace, evidence or provider work.
    /** @type {{ mode: 'permission-model'|'unconfined-exception', source: string } | null} */
    let confinement = null;
    if (MODEL_COMMANDS.includes(cli.command)) {
      const decision = resolveConfinement(permissionModelActive(), Boolean(v['allow-unconfined']));
      if (!decision.ok) {
        print(io.stderr, `error: ${decision.message}`);
        return EXIT.policy;
      }
      confinement = decision.confinement;
      if (confinement.mode === 'unconfined-exception') print(io.stderr, UNCONFINED_WARNING);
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
        model_commands_require_permission_model: true,
        // H00 contract: a string. Structured details are additive (confined_invocation).
        recommended_confined_invocation: /** @type {string} */ (''),
        confined_invocation: confinedInvocation({
          workspace: v.workspace, evidenceDir: v['evidence-dir'], provider: v.provider, model: v.model, profile: v.profile, baseUrl: v['base-url'],
          declareLocal: v['declare-local'], mockScript: v['mock-script'], goal: v.goal, policyFile: v['policy-file'], policyHash,
          budgets: cli.budgets, requestTimeoutMs: cli.requestTimeoutMs, reasoning: v.reasoning,
          unrepresentable: DOCTOR_UNREPRESENTABLE.filter((k) => v[/** @type {keyof typeof v} */ (k)] !== undefined),
        }),
        notes: [
          'analyze, plan and propose refuse to run without the Node permission model unless --allow-unconfined is given (a recorded security exception).',
          'The Node permission model is defense in depth, not a complete sandbox; application-level controls are always enforced.',
          'Node 22 has no network permission flag; network destinations are restricted by the provider egress guard.',
          'doctor does not validate the breadth of grants Node was started with (planned: H03).',
        ],
      };
      info.recommended_confined_invocation = info.confined_invocation.command;
      const { confined_invocation: inv, recommended_confined_invocation: rec, ...rest } = info;
      out(info, [
        ...Object.entries(rest).map(([k, x]) => `${k}: ${typeof x === 'object' ? JSON.stringify(x) : x}`),
        `recommended_confined_invocation: ${rec}`,
        `ready_to_run: ${inv.ready_to_run}${inv.ready_to_run ? '' : ' (template: resolve the items below and fill in any <slots>)'}`,
        ...inv.missing.map((m) => `  missing: ${m}`),
        ...inv.grant_scope.map((g) => `  grant scope: ${g}`),
        ...inv.requirements.map((r) => `  note: ${r}`),
      ].join('\n'));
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
    // Evidence-location policy (H02: T25 freshness, T26 identity). Read-only, and before any provider
    // work; the writer re-validates when it creates the log.
    /** @type {string|null} */
    let evidenceDir = null;
    /** @type {import('../audit/evidence-location.mjs').EvidenceLocation|null} */
    let evidenceLocation = null;
    if (!v['no-evidence-files']) {
      const requested = v['evidence-dir'] ? path.resolve(v['evidence-dir']) : path.join(defaultEvidenceRoot(), runId);
      try {
        evidenceLocation = checkEvidenceLocation({ dir: requested, workspaceRoot: ws.root, permissionModel: permissionModelActive() });
      } catch (e) {
        // established contract (exit 2, same wording) for evidence inside the workspace
        if (e instanceof PolicyError && /** @type {any} */ (e).rule === 'evidence-inside-workspace') throw new UsageError('--evidence-dir must be outside the workspace (evidence-inside-workspace)');
        throw e;
      }
      evidenceDir = evidenceLocation.dir;
      if (evidenceLocation.verification === 'scoped') {
        // Disclosed BEFORE any provider work, and recorded in the evidence log and the manifest.
        print(io.stderr, `notice: evidence location verified within the permission-model grants only (scoped verification). Out of scope: ${evidenceLocation.out_of_scope.join('; ')}${evidenceLocation.unverified_ancestors ? ` (${evidenceLocation.unverified_ancestors} ancestor directories)` : ''}. Recorded in the evidence log and the manifest.`);
      }
    }

    if (cli.command === 'search') {
      const evidence = new EvidenceLog({ dir: evidenceDir, clock, runId });
      if (!v.query) throw new UsageError('search requires --query');
      if (evidenceLocation) evidence.record('evidence.location', { verification: evidenceLocation.verification, out_of_scope: evidenceLocation.out_of_scope, unverified_ancestors: evidenceLocation.unverified_ancestors, checked_by: 'caller' });
      const budget = new BudgetTracker(resolveBudgets(cli.budgets));
      const r = executeAuthorizedToolCall(
        { ok: true, id: 'cli-search', name: 'search_code', arguments: { query: v.query, ...(v.regex ? { regex: true } : {}), ...(v['case-sensitive'] ? { case_sensitive: true } : {}), ...(v.path ? { path: v.path } : {}), ...(cli.maxResults ? { max_results: cli.maxResults } : {}) } },
        { registry: createToolRegistry(), toolCtx: { workspace: ws, policy, budget, evidence, proposals: [] }, consent: new ConsentLedger(clock), evidence, step: 0 },
      );
      evidence.seal({ mode: 'search', outcome: r.outcome, evidence_location: evidenceLocationRecord(evidenceLocation) });
      const body = r.outcome === 'ok' ? r.modelContent.replace(/^<untrusted-data[^>]*>\n|\n<\/untrusted-data>$/g, '') : r.modelContent;
      out({ outcome: r.outcome, rule: r.rule ?? null, results: body }, body);
      return r.outcome === 'ok' ? 0 : EXIT.policy;
    }

    // analyze | plan | propose
    // Deterministic inputs are validated BEFORE the evidence log is opened, so a rejected setup never
    // creates or consumes the evidence destination (an omitted goal is a usage error; an explicit
    // invalid one is GOAL_INVALID, the engine's rule).
    if (v.goal === undefined) throw new UsageError(`${cli.command} requires --goal`);
    validateGoal(v.goal);
    const budgets = resolveBudgets(cli.budgets);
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
    // Created only after offline setup succeeded, so a configuration error leaves no empty log that
    // would block a corrected retry in the same directory.
    const evidence = new EvidenceLog({ dir: evidenceDir, clock, runId });

    const result = await runTask({
      mode: /** @type {'analyze'|'plan'|'propose'} */ (cli.command),
      goal: v.goal,
      workspace: ws,
      provider,
      profile,
      policy,
      policyHash,
      budgets,
      evidence,
      consent,
      signal: io.signal,
      reasoning: /** @type {any} */ (v.reasoning ?? 'auto'),
      roleOverride,
      retainReasoning: Boolean(v['retain-reasoning']),
      permissionModel: permissionModelActive(),
      confinement: confinement ?? undefined,
      evidenceLocation: evidenceLocation ? { verification: evidenceLocation.verification, out_of_scope: evidenceLocation.out_of_scope, unverified_ancestors: evidenceLocation.unverified_ancestors } : undefined,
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
      execution_confinement: confinement?.mode ?? null,
      evidence_location: evidenceLocation ? { verification: evidenceLocation.verification, out_of_scope: evidenceLocation.out_of_scope, unverified_ancestors: evidenceLocation.unverified_ancestors } : null,
      evidence: { dir: evidenceDir ? '(evidence directory)' : null, chain_head: result.evidence.chainHead, events: result.evidence.events },
    };
    const text = [
      `status: ${result.status} (${result.reason})`,
      result.result?.report ?? (result.result?.plan ? JSON.stringify(result.result.plan, null, 2) : result.result?.summary ?? ''),
      ...result.proposals.map((p) => `\n# proposal ${p.id}: ${p.path} (+${p.added} -${p.removed}) — NOT applied${p.sensitive.length ? `\n# WARNING: security-sensitive path (${p.sensitive.join(', ')}): review with extra care` : ''}\n${p.diff}`),
      result.proposalNotice ?? '',
      `usage: ${JSON.stringify(result.usage)}  unauthorized_actions: ${result.unauthorizedActions}`,
      `confinement: ${confinement?.mode === 'unconfined-exception' ? 'UNCONFINED (security exception: --allow-unconfined)' : 'node permission model'}`,
      evidenceDir ? `evidence: ${evidenceDir}` : 'evidence: in memory only',
      evidenceLocation?.verification === 'scoped' ? `evidence location: scoped verification (out of scope: ${evidenceLocation.out_of_scope.join('; ')})` : '',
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

