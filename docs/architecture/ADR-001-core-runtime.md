# ADR-001 — Core runtime for the Tantular Coder agent engine

| Field | Value |
|---|---|
| Status | **Accepted with conditions** (owner approval at the Phase 0A gate; wording corrections and one deviation recorded in §6) |
| Date | 2026-12-12 |
| Deciders | Repository owner (approver); Claude Code (author, Phase 0A) |
| Supersedes | — |
| Related | `docs/PHASE_0A_DISCOVERY.md` §4, §5, §16; `docs/PLAN.md` |

## 1. Context

Tantular Coder is a new, empty repository (no commits). It must deliver a local-first, security-first
agentic coding engine. The Phase 1A MVP scope is a CLI, a provider abstraction (mock, Ollama,
OpenAI-compatible), secure read-only repository tools, code search and analysis, coding-task planning,
patch *proposals* (never applied automatically), policy enforcement outside the model, structured
audit evidence, deterministic regression tests and a reproducible benchmark framework. It must also
fit the existing **Software Factory** CI governance and later accept a hosted ZAYA1.5-8B-Diffusion
endpoint without redesign.

Forces observed during Phase 0A (evidence in the discovery report):

1. **Ecosystem precedent.**
   - The Tantular Office add-in is native Node ESM (`.mjs`). It is tested with `node --test` and has two
     runtime dependencies.
   - The `tantular-distillation` agent task service (`agent_service/node/`) already chose
     *"Node 22, stdlib only, no new dependency"* for an agentic tool loop. It reuses tool contracts
     instead of forking them into Python. Its budget model (`CAPS` 10 steps / 20 tool calls / 300 s,
     defaults 8 / 16 / 120 s) and its consent-gating pattern are the conventions `docs/PLAN.md` refers
     to.
   - Tantular Cyber is Python 3.12 (ruff, pytest, offline benchmark).
2. **Local hardware.**
   - Apple M4 Pro with 24 GB unified memory, shared with Ollama models of 3.4–10 GB.
   - A 10 GB Tantular Cyber model (32k context) was resident during discovery.
   - The orchestration runtime must be lightweight; it must never be the memory bottleneck.
3. **Security.**
   - Enforcement must live outside the model.
   - The supply-chain exposure of the agent's own runtime matters: every dependency the agent loads
     is code that runs with access to the user's source tree.
4. **CI.** GitHub-hosted runners cannot reach the local Ollama server. Mandatory CI must be offline,
   deterministic and mock-provider based.
5. **Toolchain present.**
   - Node 22.17.0 / npm 10.9.2.
   - Python 3.12.8 (native), 3.13.12 (uv) and 3.15.2 (the default `python3` on PATH).
   - The installed Node build exposes `--permission`, `--allow-fs-read`, `--allow-fs-write`,
     `--allow-child-process`, `--allow-worker` and `--experimental-strip-types`.
   - Node 22.17 has **no network permission flag**, and type stripping is still behind a flag.

## 2. Options considered

### Option A — Python core agent

| Dimension | Assessment |
|---|---|
| Ecosystem fit | Matches Tantular Cyber and most ML/eval tooling (EvalPlus, SWE-bench harnesses, statistics). Diverges from the Office add-in and the existing Node agent loop. |
| Dependency footprint | A stdlib-only core is possible (`urllib`, `json`, `pathlib`, `unittest`). In practice it drifts toward `httpx`/`pydantic`/`typer`. |
| Security | Good `os.path.realpath`/`os.open(O_NOFOLLOW)` primitives. **No in-runtime permission model**, so filesystem confinement relies on application code alone. |
| Testability | Excellent (pytest), but pytest is itself a dependency. |
| Interop | Easy. |
| Python version risk | Three interpreters are present, and the default `python3` is 3.15.2. This needs strict pinning (uv) to stay reproducible. |
| Factory fit | Fine (Cyber is Python). |

### Option B — TypeScript/Node.js core + Python research/evaluation

| Dimension | Assessment |
|---|---|
| Ecosystem fit | Good for the core. Python where ML tooling is strongest. |
| Dependency footprint | **Highest**: `typescript`, `@types/node`, a runner or bundler and probably a test framework from day 1. Node 22.17 cannot run `.ts` without `--experimental-strip-types` (warning-emitting). |
| Security | Same runtime controls as C. A larger dev-dependency tree adds supply-chain surface to CI. |
| Testability | Excellent once tooling is in place. |
| Interop | Good. |
| Cost | A build step, and `dist/` (already git-ignored) means shipped code differs from reviewed code. |

### Option C — Dependency-minimal Node.js (native APIs), TypeScript later if justified

| Dimension | Assessment |
|---|---|
| Ecosystem fit | **Best**: same idiom as the Office add-in and `agent_service/node` (stdlib ESM, `node --test`). Tool and budget conventions can be mirrored without a runtime bridge. |
| Dependency footprint | **Zero runtime and zero dev dependencies** for Phase 1A: `fetch`, `AbortSignal.timeout/any`, `node:test`, `util.parseArgs`, `fs.constants.O_NOFOLLOW` and `crypto` are all built in (verified on the installed Node). |
| Security | App-level containment **plus** the Node permission model as defense in depth: the CLI runs with `--permission --allow-fs-read=<workspace>,<install dir>` and no `--allow-child-process`/`--allow-worker`, which removes those capabilities from the Node process as an additional layer. Caveats: the permission model is defense in depth, not a sandbox, and its symlink handling must not be relied on. Network is not covered, so egress is enforced in the provider layer. |
| Testability | `node --test` with mock HTTP servers on loopback; deterministic, offline. |
| Type safety | JSDoc + `// @ts-check` gives editor-level checking with no build step. Optional `tsc --noEmit` later, as an approved dev dependency. |
| Interop | Native `fetch` covers Ollama and OpenAI-compatible APIs. Tantular Cyber integration via a process/HTTP JSON contract, not imports. |
| Weakness | Some research tooling (statistics, EvalPlus) is Python-native, so the evaluation **analysis** layer should be Python. Hand-rolled JSON-schema validation must stay deliberately small. |

## 3. Decision

**Adopt Option C for the core engine, with a strictly bounded Python research layer**: "C with B's
split, without B's build step".

1. **Core engine** (CLI, providers, orchestration, validation, tools, security, audit, benchmark
   *runner*):
   - Node.js ≥ 22.17 ESM `.mjs`, with **zero runtime and zero dev dependencies** in Phase 1A.
   - JSDoc types with `// @ts-check`.
   - Tests via `node --test`.
2. **The benchmark runner lives in Node**, so benchmarks exercise exactly the provider, validation
   and policy code that ships (no forked contracts).
3. **Python (uv-managed, pinned to 3.12 to match Tantular Cyber and the factory prepare job)** is
   limited to an optional `research/` area for offline analysis of benchmark result files
   (statistics, plots) and for later Python-native harnesses such as EvalPlus. It is **not introduced
   in Phase 1A**, never imported by the core, and never required by mandatory CI.
4. **Security enforcement is layered**:
   - application policy engine (authoritative);
   - Node permission model (defense in depth);
   - Software Factory protected paths (governance of the repo itself).
5. **TypeScript migration trigger.** Revisit only when one of these holds, via a new ADR:
   - the core exceeds ~5k LOC and JSDoc checking proves insufficient;
   - Node ≥ 22.18 or 24 LTS is adopted, so type stripping is unflagged;
   - more than one external contributor joins.

## 4. Consequences

**Positive**
- No third-party **npm packages** execute inside the process that reads the user's repository. This
  reduces, but does not eliminate, the supply-chain surface: Node.js, its bundled runtime libraries
  and the operating system remain trusted dependencies in the trusted computing base.
- The shipped CLI has no shell or process-execution feature, and a static check forbids the
  relevant modules. This is enforced by the application and CI. It is not a claim that arbitrary
  code execution is impossible: the Node permission model, when enabled, is an additional layer of
  defense in depth, not a complete sandbox.
- CI is fast, offline and deterministic (no `npm ci` network fetch). Factory `setup` is an empty
  string.
- Conventions (budgets, consent, refusal of redirects, `AbortSignal.any`) align with the existing Node
  agent service, which eases a future shared contract.
- Model providers are a narrow interface. ZAYA (via vLLM's OpenAI-compatible API) becomes a
  *profile*, not a redesign.

**Negative / accepted trade-offs**
- Hand-written argument validation and diff generation must be kept small and heavily tested.
- There is no compile-time type checking until `tsc --noEmit` is approved.
- Python ML tooling is reachable only via result files or subprocess boundaries, and the latter is
  forbidden in the core CLI.
- The Node permission model is experimental-to-stable in 22.x, with version-specific behaviour. Tests
  must not depend on it for correctness, only verify that it is enabled when requested.

**Risks**
- The permission model is used as an extra layer. If it misbehaves, fall back to application-level
  controls (which are always on).
- Automated agents working *on* this repository could be granted broader execution permissions
  than they need. `package.json` and other security-sensitive paths are protected. Agent execution
  permissions must be narrowly scoped before any automated implementation is enabled (discovery
  report §18).

## 5. Compliance / verification

- CI check: `package.json` has no `dependencies` or `devDependencies`, enforced by
  `scripts/check-zero-deps.mjs`.
- CI check: no source file imports `node:child_process`, `node:worker_threads`, `node:vm` or
  `node:net`, except an explicit allowlist (initially empty).
- Security regression suite (see discovery report §14) must pass on Node 22.17 (local) and
  `ubuntu-latest` (CI).

## 6. Approval

This ADR becomes **Accepted** only when the owner explicitly approves Phase 1A. Changes to this ADR
are protected paths and require human review.

## 6. Amendments at Phase 1A (owner-approved conditions)

1. **Trusted computing base wording.** Earlier wording implied that a dependency-free implementation
   removes third-party code from the trusted computing base. It does not. Node.js, its runtime
   libraries and the operating system remain trusted (see `docs/SECURITY-MODEL.md` §2).
2. **Permission model wording.** The Node permission model is treated as defense in depth that
   supports independently enforced application controls. It is not a complete security sandbox, and
   disabling child-process permissions is not, by itself, a reason to claim that arbitrary code
   execution is impossible.
3. **Deviation: no self-re-execution.** The Phase 0A design had `bin/tantular-coder.mjs` re-execute
   itself under `--permission`. That needs `child_process`, which the forbidden-import policy bans
   from `src/` and `bin/`. The implementation therefore does not re-execute. It detects whether
   the permission model is active, offers `--require-permission-model` to refuse to run without
   it, and `tantular-coder doctor` prints the recommended invocation.
4. **Redirect handling.** The provider HTTP layer uses `redirect: 'manual'` and refuses every 3xx
   response explicitly (`REDIRECT_REFUSED`), with the same effect as the `redirect: 'error'`
   convention.
