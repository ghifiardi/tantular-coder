// @ts-check
/**
 * CLI argument parsing (util.parseArgs, strict: unknown flags are errors).
 */
import { parseArgs } from 'node:util';

export const COMMANDS = ['doctor', 'profiles', 'summary', 'search', 'analyze', 'plan', 'propose', 'verify-evidence', 'help'];

const OPTIONS = /** @type {const} */ ({
  workspace: { type: 'string', short: 'w' },
  goal: { type: 'string', short: 'g' },
  provider: { type: 'string' },
  model: { type: 'string', short: 'm' },
  profile: { type: 'string' },
  'base-url': { type: 'string' },
  'api-key-env': { type: 'string' },
  'declare-local': { type: 'boolean' },
  'mock-script': { type: 'string' },
  'allow-remote-inference': { type: 'boolean' },
  reasoning: { type: 'string' },
  'max-steps': { type: 'string' },
  'max-tool-calls': { type: 'string' },
  'timeout-seconds': { type: 'string' },
  'max-bytes-read': { type: 'string' },
  'request-timeout-ms': { type: 'string' },
  'evidence-dir': { type: 'string' },
  'no-evidence-files': { type: 'boolean' },
  'retain-reasoning': { type: 'boolean' },
  'system-prompt-file': { type: 'string' },
  'policy-file': { type: 'string' },
  'require-permission-model': { type: 'boolean' },
  query: { type: 'string', short: 'q' },
  regex: { type: 'boolean' },
  'case-sensitive': { type: 'boolean' },
  path: { type: 'string' },
  'max-results': { type: 'string' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
});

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
  if (v.provider !== undefined && !['mock', 'ollama', 'openai-compatible'].includes(v.provider)) throw new UsageError('--provider must be mock, ollama or openai-compatible');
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
    maxResults: int(v['max-results'], '--max-results'),
  };
}

export const HELP = `Tantular Coder (Phase 1A) — read-only, security-first coding assistant

Usage: tantular-coder <command> [options]

Commands
  doctor                 Environment and security self-check (no network access)
  profiles               List model profiles and their locality classification
  summary                Deterministic repository summary (no model)
  search  --query <q>    Deterministic code search (no model) [--regex --case-sensitive --path --max-results]
  analyze --goal <text>  Model-assisted repository analysis (read-only tools)
  plan    --goal <text>  Model-assisted implementation plan (validated JSON)
  propose --goal <text>  Model-assisted patch proposals (written to evidence; NEVER applied)
  verify-evidence <dir>  Verify an evidence directory's hash chain

Model options
  --provider ollama|openai-compatible|mock   (default: ollama)
  --model <name> | --profile <id>            (see: tantular-coder profiles)
  --base-url <url>        Provider endpoint (Ollama default http://127.0.0.1:11434)
  --api-key-env <NAME>    Environment variable holding an API key (never logged)
  --declare-local         Declare a loopback OpenAI-compatible endpoint as local inference
  --allow-remote-inference  Authorize sending repository content to a remote or cloud-backed model
  --reasoning auto|on|off (default auto = off, with bounded escalation)
  --mock-script <file>    Scripted responses for the mock provider (testing)

Limits (refused above hard caps: steps 10, tool calls 20, timeout 300 s)
  --max-steps n  --max-tool-calls n  --timeout-seconds n  --max-bytes-read n  --request-timeout-ms n

Evidence and security
  --workspace <dir>       Repository root (default: current directory)
  --evidence-dir <dir>    Where evidence is written (default ~/.tantular-coder/runs/<run-id>; never inside the workspace)
  --no-evidence-files     Keep evidence in memory only
  --retain-reasoning      Store model reasoning text in evidence (redacted; off by default)
  --system-prompt-file f  Replace the role text of the system prompt (security rules are always appended)
  --policy-file f         JSON policy override that may only TIGHTEN the default policy
  --require-permission-model  Refuse to run unless started with Node's --permission (defense in depth)
  --json                  Machine-readable output

Tantular Coder never writes to the workspace, never runs commands and never applies patches.`;
