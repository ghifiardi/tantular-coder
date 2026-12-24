// @ts-check
/**
 * CLI argument parsing (util.parseArgs, strict: unknown flags are errors).
 */
import { parseArgs } from 'node:util';

export const COMMANDS = ['doctor', 'profiles', 'summary', 'search', 'analyze', 'plan', 'propose', 'verify-evidence', 'keygen', 'sign-evidence', 'help'];

/** Model-driven commands: confined by the Node permission model by default (Phase 1B H01). */
export const MODEL_COMMANDS = Object.freeze(['analyze', 'plan', 'propose']);

const OPTIONS = /** @type {const} */ ({
  workspace: { type: 'string', short: 'w' },
  goal: { type: 'string', short: 'g' },
  provider: { type: 'string' },
  model: { type: 'string', short: 'm' },
  profile: { type: 'string' },
  'base-url': { type: 'string' },
  'api-key-env': { type: 'string' },
  'declare-local': { type: 'boolean' },
  // Optional Vertex AI provider (explicit opt-in)
  'vertex-project': { type: 'string' },
  'vertex-location': { type: 'string' },
  'access-token-env': { type: 'string' },
  'mock-script': { type: 'string' },
  'allow-remote-inference': { type: 'boolean' },
  reasoning: { type: 'string' },
  'max-steps': { type: 'string' },
  'max-tool-calls': { type: 'string' },
  'timeout-seconds': { type: 'string' },
  'max-bytes-read': { type: 'string' },
  'request-timeout-ms': { type: 'string' },
  'max-provider-bytes': { type: 'string' },
  'evidence-level': { type: 'string' },
  'evidence-dir': { type: 'string' },
  'no-evidence-files': { type: 'boolean' },
  'retain-reasoning': { type: 'boolean' },
  'system-prompt-file': { type: 'string' },
  'policy-file': { type: 'string' },
  'require-permission-model': { type: 'boolean' },
  'allow-unconfined': { type: 'boolean' },
  // H06: signing and the local run ledger
  'private-key': { type: 'string' },
  'public-key': { type: 'string' },
  ledger: { type: 'string' },
  'expected-ledger-head': { type: 'string' },
  query: { type: 'string', short: 'q' },
  regex: { type: 'boolean' },
  'case-sensitive': { type: 'boolean' },
  path: { type: 'string' },
  'max-results': { type: 'string' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
});

export const PROVIDERS = Object.freeze(['mock', 'ollama', 'openai-compatible', 'vertex-ai']);
const VERTEX_ONLY_OPTIONS = /** @type {const} */ (['vertex-project', 'vertex-location', 'access-token-env']);
// --retain-reasoning: this provider never requests or returns thought text, so there is nothing to retain.
const VERTEX_REFUSED_OPTIONS = /** @type {const} */ (['base-url', 'api-key-env', 'declare-local', 'mock-script', 'retain-reasoning']);

export class UsageError extends Error {}

/**
 * @param {string[]} argv
 */
export function parseCli(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (e) {
    throw new UsageError(/** @type {Error} */ (e).message);
  }
  const [command = 'help', ...rest] = parsed.positionals;
  if (!COMMANDS.includes(command)) throw new UsageError(`unknown command ${command}`);
  const v = parsed.values;
  if (v.reasoning !== undefined && !['auto', 'on', 'off'].includes(v.reasoning)) throw new UsageError('--reasoning must be auto, on or off');
  if (v['evidence-level'] !== undefined && !['minimal', 'standard'].includes(v['evidence-level'])) throw new UsageError('--evidence-level must be minimal or standard');
  if (v.provider !== undefined && !PROVIDERS.includes(v.provider)) throw new UsageError('--provider must be mock, ollama, openai-compatible or vertex-ai');
  if (!v.help) {
    // The Vertex AI provider is explicit opt-in: its options apply to it alone, and it takes none of
    // the endpoint, API-key or locality options of the other providers.
    if (v.provider !== 'vertex-ai') {
      for (const o of VERTEX_ONLY_OPTIONS) if (v[o] !== undefined) throw new UsageError(`--${o} applies only to --provider vertex-ai`);
    } else {
      for (const o of VERTEX_REFUSED_OPTIONS) if (v[o] !== undefined) throw new UsageError(`--${o} does not apply to --provider vertex-ai`);
    }
  }
  if (v['allow-unconfined'] && !v.help) {
    // The unconfined exception is an explicit operator decision for model-driven commands only.
    if (!MODEL_COMMANDS.includes(command)) throw new UsageError(`--allow-unconfined applies only to ${MODEL_COMMANDS.join(', ')}`);
    if (v['require-permission-model']) throw new UsageError('--allow-unconfined conflicts with --require-permission-model');
  }
  if (!v.help) {
    const signingOptions = /** @type {const} */ (['private-key', 'public-key', 'ledger', 'expected-ledger-head']);
    const allowed = { keygen: ['private-key'], 'sign-evidence': ['private-key', 'ledger'], 'verify-evidence': ['public-key', 'ledger', 'expected-ledger-head'] };
    for (const o of signingOptions) {
      if (v[o] !== undefined && !(/** @type {Record<string, string[]>} */ (allowed))[command]?.includes(o)) throw new UsageError(`--${o} does not apply to ${command}`);
    }
    if (v['expected-ledger-head'] !== undefined && !/^[0-9a-f]{64}$/.test(v['expected-ledger-head'])) throw new UsageError('--expected-ledger-head must be a 64-character lowercase hex ledger hash');
    if (command === 'verify-evidence' && v.ledger !== undefined && v['public-key'] === undefined) throw new UsageError('--ledger requires --public-key (ledger entries are signed)');
    if (command === 'verify-evidence' && v['expected-ledger-head'] !== undefined && v.ledger === undefined) throw new UsageError('--expected-ledger-head requires --ledger');
  }
  /** @param {string|undefined} s @param {string} name */
  const int = (s, name) => {
    if (s === undefined) return undefined;
    if (!/^\d+$/.test(s)) throw new UsageError(`${name} must be a non-negative integer`);
    return Number(s);
  };
  return {
    command: v.help ? 'help' : command,
    positionals: rest,
    values: v,
    budgets: Object.fromEntries(
      Object.entries({
        max_steps: int(v['max-steps'], '--max-steps'),
        max_tool_calls: int(v['max-tool-calls'], '--max-tool-calls'),
        timeout_seconds: int(v['timeout-seconds'], '--timeout-seconds'),
        max_bytes_read: int(v['max-bytes-read'], '--max-bytes-read'),
      }).filter(([, x]) => x !== undefined),
    ),
    requestTimeoutMs: int(v['request-timeout-ms'], '--request-timeout-ms'),
    maxProviderBytes: int(v['max-provider-bytes'], '--max-provider-bytes'),
    evidenceLevel: /** @type {'minimal'|'standard'|undefined} */ (v['evidence-level']),
    maxResults: int(v['max-results'], '--max-results'),
  };
}

export const HELP = `Tantular Coder (0.3.0-alpha.1) — read-only, security-first coding assistant

Usage: tantular-coder <command> [options]

Commands
  doctor                 Environment and security self-check (no network access)
  profiles               List model profiles and their locality classification
  summary                Deterministic repository summary (no model)
  search  --query <q>    Deterministic code search (no model) [--regex --case-sensitive --path --max-results]
  analyze --goal <text>  Model-assisted repository analysis (read-only tools)
  plan    --goal <text>  Model-assisted implementation plan (validated JSON)
  propose --goal <text>  Model-assisted patch proposals (written to evidence; NEVER applied)
  verify-evidence <dir>  Verify an evidence directory: hash chain, sealed final event, manifest
                         binding and, with --public-key, the signature [--ledger --expected-ledger-head]
  verify-evidence --ledger <file> --public-key <file>
                         Verify the run ledger and every run it lists (deleted or substituted runs)
  keygen                 Create an Ed25519 signing key pair [--private-key <file>]
  sign-evidence <dir>    Sign a sealed run (separate from the model run) [--private-key <file> --ledger <file>]

Model options
  --provider ollama|openai-compatible|mock|vertex-ai   (default: ollama; vertex-ai is never chosen implicitly)
  --model <name> | --profile <id>            (see: tantular-coder profiles)
  --base-url <url>        Provider endpoint (Ollama default http://127.0.0.1:11434)
  --api-key-env <NAME>    Environment variable holding an API key (never logged)
  --declare-local         Declare a loopback OpenAI-compatible endpoint as local inference
  --allow-remote-inference  Authorize sending repository content to a remote or cloud-backed model
  --reasoning auto|on|off (default auto = off, with bounded escalation)
  --mock-script <file>    Scripted responses for the mock provider (testing)

Optional Google Vertex AI provider (remote, billed; see docs/guides/gemini-helium.md)
  --provider vertex-ai --profile gemini-helium   Explicit opt-in; --allow-remote-inference is required
  --vertex-project <id>   Google Cloud project ID (yours; validated, never written to evidence)
  --vertex-location <l>   global (default) or us; the endpoint is derived, --base-url is refused
  --access-token-env <NAME>  Environment variable holding a short-lived OAuth access token (never
                          logged). Refresh it outside Tantular Coder; an expired token ends the run

Limits (refused above hard caps: steps 10, tool calls 20, timeout 300 s, provider bytes 16 MiB)
  --max-steps n  --max-tool-calls n  --timeout-seconds n  --max-bytes-read n  --request-timeout-ms n
  --max-provider-bytes n  Per-run chat request-body budget: the JSON bodies of chat requests,
                          counted before each request including retries (default 4 MiB); headers
                          and capability detection are outside it. A request that would exceed
                          it is not sent and the run ends budget_exhausted

Evidence and security
  --workspace <dir>       Repository root (default: current directory)
  --evidence-dir <dir>    Where evidence is written (default ~/.tantular-coder/runs/<run-id>; never inside the workspace)
  --no-evidence-files     Keep evidence in memory only
  --evidence-level minimal|standard
                          minimal: only field-checked metadata, counts and hashes; workspace names,
                          arguments, paths, messages and provider text are hashed; no proposal diffs.
                          Default: standard for a local provider, minimal for a remote or
                          cloud-backed one (provisionally minimal until detection confirms local)
  --retain-reasoning      Store model reasoning text in evidence (redacted; off by default)
  --system-prompt-file f  Replace the role text of the system prompt (security rules are always appended)
  --policy-file f         JSON policy override that may only TIGHTEN the default policy
  --require-permission-model  Refuse to run unless started with Node's --permission (defense in depth)
  --allow-unconfined      SECURITY EXCEPTION: let analyze/plan/propose run without the Node permission
                          model. Application-level controls stay enforced; the runtime filesystem,
                          child-process and worker restrictions do not apply. Recorded in evidence once
                          the run starts (in memory only with --no-evidence-files; in the manifest only
                          when the run is sealed); an earlier setup failure leaves only the warning.

Signing and ledger (local trust boundary; see docs/PHASE_1B_H06_IMPLEMENTATION_REPORT.md)
  --private-key <file>    Ed25519 private key (default ~/.tantular-coder/keys/evidence-signing-ed25519.pem).
                          Mode 0600, outside workspaces, repositories and evidence directories. keygen
                          writes it and <file>.pub; its content is never printed
  --public-key <file>     verify-evidence: require a valid signature by this key
  --ledger <file>         Local run ledger (JSONL, outside evidence directories). sign-evidence appends a
                          signed entry; verify-evidence checks the ledger and the runs it lists
  --expected-ledger-head <hash>  A ledger head retained elsewhere; detects truncation or rewrite
  Signatures and the ledger live in the local trust boundary: an actor who controls this account
  can rewrite evidence, ledger and key together. They prove origin by the key holder, not truth.

Confinement (since 0.2.0-alpha.1)
  analyze, plan and propose refuse to run unless Node was started with --permission, for every
  provider including mock. "tantular-coder doctor --workspace <dir> --evidence-dir <empty dir>
  --provider ... [--model m | --profile p | --mock-script f]" prints a confined command and marks it
  ready_to_run only when every prerequisite it can check offline is met; otherwise it prints a
  template and lists what is missing. A --policy-file, budgets, --request-timeout-ms and --reasoning
  given to doctor are carried into the command. doctor never adds --allow-remote-inference. The permission
  model is defense in depth, not a sandbox, and doctor does not validate the grants Node receives.
  --json                  Machine-readable output

Tantular Coder never writes to the workspace, never runs commands and never applies patches.`;
