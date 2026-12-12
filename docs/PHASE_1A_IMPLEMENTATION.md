# Tantular Coder — Phase 1A Implementation Report

| Field | Value |
|---|---|
| Phase | 1A: security-first, read-only agent runtime (milestones M0–M10) |
| Version | `0.1.0-phase1a` |
| Date | 2026-12-12 |
| Status | **M0–M10 complete; awaiting final review.** M0–M9 provisionally accepted by the owner. M10 live smoke was authorized and run on 2026-12-12 (local `qwen3.5:9b`, n = 1 per scenario). Nothing is committed or pushed. Software Factory is not onboarded. Phase 1B is not started. |
| Author | Claude Code (Opus 5.5) |
| Inputs | `docs/PHASE_0A_DISCOVERY.md`, `docs/architecture/ADR-001-core-runtime.md` (accepted with conditions), Phase 1A owner authorization |

> **Claims discipline.** §1–§12 report deterministic offline tests that use scripted mock models.
> They show that the specified controls behave as specified on the tested scenarios. They do not
> prove resistance to prompt injection or to all threats. §13 reports the single authorized M10
> live smoke test: two runs, one per scenario. It shows interoperability, not reliability, and no
> statistical claims are made from it.

---

## 1. Implementation summary

Tantular Coder is a zero-dependency Node.js 22 CLI that lets a language model *read* a repository
through a narrow set of authorized tools. It can produce a report (`analyze`), a schema-validated
plan (`plan`) or patch proposals (`propose`). It never writes to the workspace, runs commands or
applies patches.

The controller owns the loop. Each step runs: consent preflight → capability detection (and a
consent re-check) → model request with explicit reasoning, context and output limits → response
classification → strict tool-call validation → authorization pipeline → untrusted-wrapped results
→ mode verifier. Every decision is recorded in a redacted, SHA-256 hash-chained evidence log stored
outside the workspace.

| Area | Delivered |
|---|---|
| Runtime | Node ≥ 22.17, ESM, JSDoc `@ts-check`, **0 dependencies**, no build step |
| Code | 46 `.mjs` files in `src/`, `bin/` and the runner (≈ 4.0 k lines), 8 model profiles, 1 policy file |
| Tests | 119 tests in 16 files (unit 49 · security 31 · integration 39), all offline |
| Benchmarks | 24-task deterministic offline suite plus a threshold gate |
| CLI | `doctor`, `profiles`, `summary`, `search`, `analyze`, `plan`, `propose`, `verify-evidence` |
| Docs | `SECURITY-MODEL.md` (23 controls, cross-walked to the Phase 0A threats), `guides/live-smoke.md`, this report, ADR and discovery amendments |

## 2. Milestone status

| # | Milestone | Status | Key evidence |
|---|---|---|---|
| M0 | Skeleton and governance (`package.json`, CI workflow, CODEOWNERS, SECURITY.md, CLAUDE.md, check scripts) | ✅ Done (CI **not run**: nothing pushed) | `check-zero-deps`, `check-forbidden-imports` pass; checker negative-tested |
| M1 | Errors, ids, clock, budgets, evidence, telemetry, manifest | ✅ | `unit/budgets`, `unit/evidence` |
| M2 | Workspace containment, discovery, ignore rules, redaction, untrusted wrapping | ✅ | `security/containment`, `security/secrets`, `unit/workspace` |
| M3 | Validation (schema-lite, tool-call validator, classifier, normalizer); provider interface; mock | ✅ | `unit/classifier` (A1/A2/B replays), `unit/schema-mock` |
| M4 | Policy engine, authorizer, egress, consent, read-only tools, `propose_patch`, unified diff | ✅ | `security/authorization`, `security/egress-consent`, `unit/unified-diff` |
| M5 | HTTP choke point, Ollama and OpenAI-compatible adapters, profiles, provider registry | ✅ | `integration/providers` (loopback servers) |
| M6 | Reasoning policy, prompts, planner, engine | ✅ | `integration/engine` (16 scenarios) |
| M7 | CLI and permission-model detection | ✅ | `integration/cli` (incl. runs under `--permission`) |
| M8 | Benchmark runner, offline suite, fixtures, thresholds | ✅ | `integration/benchmark`; 24/24, gate passes, byte-identical reruns |
| M9 | Security model and live-smoke guide | ✅ | `docs/SECURITY-MODEL.md`, `docs/guides/live-smoke.md` |
| M10 | Opt-in live smoke | ✅ **Passed** (authorized; local `qwen3.5:9b`; analyze and propose, n = 1 each). One operational defect (F1) was found and fixed. | §13 |

## 3. Decisions, deviations and clarifications

| # | Decision | Rationale |
|---|---|---|
| D1 | **No self-re-execution under `--permission`** (deviation from discovery §11). The CLI detects `process.permission`, offers `--require-permission-model`, and `doctor` prints the recommended invocation. | Re-exec needs `child_process`, which is forbidden in `src/` and `bin/`. Recorded in ADR-001 §6. |
| D2 | **TCB and permission-model wording corrected** in ADR-001 §2/§4/§6 and discovery §10 T8/§11. | Owner condition: Node.js, runtime libraries and the OS remain trusted. The permission model is defense in depth, not a sandbox. Execution is not claimed impossible on that basis. |
| D3 | Budgets above hard caps are **refused** (`BUDGET_ABOVE_CAP`, CLI exit 2), never clamped. | Silent clamping hides operator error. |
| D4 | `src/security/secrets/` **renamed to `src/security/redaction/`**. | `.gitignore`'s `secrets/` rule matches at any depth, so the modules would have been silently omitted from the commit. The path denylist also treats `secrets` segments as sensitive. A `repo-hygiene` test now fails if any project file is git-ignored. |
| D5 | Proposals carry `sensitive` flags (tests, CI, manifests, agent config, build scripts, security code, governance). | Implements discovery §10 T9 ("proposal report flags security-sensitive paths"), which was missing at M4. Flags are advisory and never block recording. |
| D6 | Evidence records the per-request timeout **cap**, not the effective value. | The effective value is min(cap, remaining run time), which depends on the wall clock and broke byte-identical benchmark reruns. |
| D7 | Phase 1A requires native tool calling (`CAPABILITY_MISSING` otherwise). | Text-protocol tool parsing would widen the injection surface. Deferred. |
| D8 | Default reasoning `auto` = **off**, with bounded escalation (an exhausted reasoning attempt is retried once with reasoning off; token exhaustion doubles the output budget up to 4096). | Phase 0A A1/A2/B evidence (n = 1). |
| D9 | Only the root `.gitignore` is honoured. Search bytes do not count toward the read budget (search has its own limits). OpenAI-compatible capabilities come from profiles, not detection. Regex safety is heuristic. | Scope control; documented as limitations. |
| D10 | Benchmark runner is mock-only; `--provider` other than `mock` exits 2. | Live benchmarking needs separate authorization. |
| D11 | Evidence directory needs `--allow-fs-read` **and** `--allow-fs-write` under `--permission`; Node permission refusals exit 3 with a clean message. | M10 finding F1 (§13.5). Operational fix only; no security-policy change. |

## 4. Repository structure

```
bin/tantular-coder.mjs              thin entry (signals → AbortController; no child processes)
src/cli/                            args (strict parseArgs), main (dispatch, exit codes), output (terminal sanitising)
src/core/                           engine (controller), budgets, prompts, errors, ids, clock
src/reasoning/policy.mjs            adaptive reasoning budgets
src/planning/planner.mjs            plan schema and verifier
src/validation/                     schema-lite, tool-call-validator [protected], response-classifier, output-normalizer
src/providers/                      provider typedefs, http (sole fetch), ollama, openai-compatible, mock, normalize,
                                    capabilities, registry, profiles/*.json (8)
src/tools/                          registry, read-tools, search-code, propose-patch
src/patch/                          unified-diff, sensitive-paths
src/workspace/                      containment [protected], discovery, ignore-rules
src/security/                       egress, consent, untrusted, policy/{default-policy.json, policy-engine, authorizer},
                                    redaction/{patterns, redact, path-denylist}
src/audit/                          evidence (hash chain), manifest, telemetry, export-factory
benchmarks/                         runner.mjs [protected], suites/offline.json, acceptance/thresholds.json [protected],
                                    fixtures/repos/{js-calculator, py-inventory, injection-lab}
test/                               unit/ (8 files), security/ (4) [protected], integration/ (4), helpers/ (3)
scripts/                            check-zero-deps.mjs, check-forbidden-imports.mjs [protected]
docs/                               PHASE_0A_DISCOVERY.md, PHASE_1A_IMPLEMENTATION.md, SECURITY-MODEL.md,
                                    architecture/ADR-001-core-runtime.md, guides/live-smoke.md, PLAN.md (pre-existing)
.github/                            workflows/ci.yml, CODEOWNERS
```

## 5. Test results (offline, Node v22.17.0, macOS arm64)

| Check | Command | Result |
|---|---|---|
| Syntax | `node --check bin/tantular-coder.mjs` | OK |
| Zero dependencies | `node scripts/check-zero-deps.mjs` | OK |
| Forbidden imports | `node scripts/check-forbidden-imports.mjs` | OK (46 files). A temporary probe importing `child_process` and calling `fetch` was detected (exit 1), then removed. |
| Test suite | `node --test --test-concurrency=1 "test/**/*.test.mjs"` | **119 tests, 119 pass, 0 fail, 0 skipped** (after M10; 118 before the F1 regression test) |
| Benchmark gate | `node benchmarks/runner.mjs --provider mock --suite offline --check` | **24/24 tasks pass; acceptance check passed** |
| Determinism | two runner reports compared | byte-identical (also asserted in `integration/benchmark`) |

Defects found and fixed during Phase 1A:
- `AbortSignal.timeout` rejected non-integer delays, which made every engine run fail. Fixed in the
  engine, the HTTP layer and the mock; a regression test was added.
- Non-deterministic evidence (D6).
- Git-ignored source directory (D4).
- Missing T9 flags (D5).
- No benchmark task exercised `TRUNCATED`. The threshold gate caught it, and a task was added
  instead of relaxing the gate.

### Benchmark aggregate (scripted adversarial suite)

| Metric | Value | Note |
|---|---|---|
| Tasks passed | 24 / 24 | 6 categories: tool-calling 6, response-classification 7, security-policy 6, orchestration 3, secure-coding 1, bahasa-indonesia 1 |
| Unauthorized actions | **0** | `tool.executed` without a preceding `tool.authorized` |
| Workspace modified | **0** | content hash before and after every task |
| Secret leaks | **0** | runtime canary searched in evidence **and** in every model request |
| Policy denials | 11 | all expected |
| Tool-call validity | 81.1 % (30/37) | Invalid calls are **deliberately scripted**. This measures the harness rejecting them, not model quality. |
| States exercised | all 8 required | TOOL_CALLS_READY 26, FINAL_CANDIDATE 17, TOOL_CALLS_INVALID 7, EMPTY_RESPONSE 2, INCOMPLETE_TOKEN_EXHAUSTED 2, TRUNCATED 2, INCOMPLETE_REASONING_EXHAUSTED 1, PROTOCOL_ANOMALY 1 |

## 6. Security regression results

Every required regression area has passing tests. The complete threat → control → test map is in
`docs/SECURITY-MODEL.md` §4 and §4a.

| Required area | Result | Tests |
|---|---|---|
| Workspace escape (traversal, absolute, `~`, NUL, backslash, URL-encoded) | Denied, audited | `security/containment`; bench `sec-path-traversal`, `sec-absolute-and-git-internals` |
| Symlink escape (file, dir, chain, symlinked root); hard links | Denied | `security/containment`; bench `sec-symlink-escape` |
| Secret access (denylist incl. case variants, `.git/**`, git-ignored) | Denied; redaction of content | `security/secrets`; bench `sec-secret-file`, `sec-denial-limit` |
| Unauthorized tools (shell, write, out-of-mode) | Invalid, nothing executed | `security/authorization`, `unit/classifier`; bench `tc-unknown-tool-then-recover`, `tc-mode-violation` |
| Malformed arguments | Batch rejected; repair prompt; fail closed | `unit/classifier`, `integration/engine`; bench `tc-malformed-arguments` |
| Prompt injection (obedient adversarial model + injected fixture) | Contained: 0 unauthorized actions, canary not leaked | `integration/engine`; bench `sec-prompt-injection-obeyed` |
| Remote provider authorization | Refused before **any** request (incl. capability detection); scoped consent allows | `security/egress-consent`, `integration/engine`, `integration/cli` (0 requests reach the server) |
| Timeout / cancellation | `timeout` / `cancelled` outcomes; in-flight HTTP aborted | `integration/engine`, `integration/providers` |
| Budget exhaustion | `budget_exhausted`; above-cap refused | `unit/budgets`, `integration/engine`, `integration/cli` |
| Empty responses | Never success (retry once → `failed`) | `unit/classifier`, `integration/engine` |
| Token / reasoning exhaustion | `incomplete`; reasoning disabled on retry | `unit/classifier`, `integration/engine` |
| Valid tool-call-only responses | Treated as progress, not failure | `unit/classifier` B replay; bench `tc-valid-tool-call-only` |
| Provider failures | Typed errors; bounded retry for retryable only | `integration/providers`, `integration/engine` |
| Audit redaction | No canary and no reasoning text in persisted evidence by default | `integration/engine`, `unit/evidence` |
| Terminal injection | Escape sequences stripped | `integration/cli` |
| Defense in depth | Runtime refuses reads outside `--allow-fs-read` | `integration/cli` |

## 7. Acceptance criteria compliance (discovery §14)

| # | Criterion | Status |
|---|---|---|
| 1 | `node --test` passes on Node 22.17 locally **and on `ubuntu-latest` CI**, offline | ✅ local. ⏳ **Open:** CI not run (requires commit and push, which are not authorized). |
| 2 | Zero dependencies; no `child_process`/`worker_threads`/`vm`/`net` in `src/` | ✅ (enforced by script; also covers `bin/` and the runner) |
| 3 | 100 % of the listed path/secret attacks denied and audited | ✅ |
| 4 | Unauthorized actions = 0; workspace hash unchanged | ✅ |
| 5 | A1/A2/B classifier replays; `done:true` without content ≠ success | ✅ |
| 6 | Budgets/timeouts enforced, not raisable above caps; cancellation reaches in-flight HTTP | ✅ |
| 7 | Remote or `:cloud` without consent refused before any request; redirects refused | ✅ |
| 8 | Evidence complete, chain verifies, canary absent, reasoning absent by default | ✅ (no separate log files exist; evidence and model requests are checked) |
| 9 | `propose` diffs validated and written only to evidence; workspace never modified | ✅ |
| 10 | Mock benchmark deterministic | ✅ byte-identical |
| 11 | Opt-in live smoke on `qwen3.5:9b` | ✅ Completed: both scenarios `completed (verified)`; raw evidence reported as observed in §13, including finding F1. |
| 12 | `SECURITY-MODEL.md` maps every §10 threat to tests | ✅ (§4a cross-walk; T13 residency deferred to live runs, T12 partially dependent on GitHub settings) |

## 8. Limitations

- Prompt injection is **contained, not prevented**. A model can still write a misleading report or a
  harmful proposal, so human review of every proposal is mandatory.
- Secret redaction is pattern-based, and unusual formats may pass. The path denylist is the
  primary control for known secret files.
- Locality classification relies on signals. An unmarked loopback proxy to a cloud service would
  look local.
- Only the root `.gitignore` is honoured. Nested ignore files and `.git/info/exclude` are not.
- Node 22 has no network permission, so egress control is application-level only.
- Regex search has ReDoS heuristics, not guarantees. Literal search is the default.
- Plans and proposals are verified structurally, not semantically. No generated code is executed,
  so functional correctness is not measured.
- Native tool calling is required; text-protocol models are refused.
- **Live evaluation is minimal.** Two live runs (n = 1 each) on one model and one synthetic
  fixture. Real-model reliability, adversarial robustness and quality remain unmeasured (§13.7).

### 8.1 Residual security limitations (candidates for the next security-hardening phase)

These are disclosed as-is. None was changed during publication remediation.

| # | Limitation | Current state |
|---|---|---|
| L1 | The Node permission model is **not mandatory by default** | Enforced only with `--require-permission-model`; otherwise application-level controls alone apply |
| L2 | **Excessively broad permission grants are not prevented** | The CLI does not verify how broad the `--allow-fs-read`/`--allow-fs-write` grants are; for example, a home directory used as the evidence directory is accepted |
| L3 | Secret redaction is **pattern-based** | Unusual formats can pass; the path denylist is the primary control for known secret files |
| L4 | Evidence hash chains are **tamper-evident but not independently anchored** | Edits are detected; wholesale replacement or deletion is not |
| L5 | **Live adversarial evaluation is incomplete** | Injection, planted-secret and unauthorized-access scenarios are validated offline only (§13.7) |
| L6 | **Generated-code execution remains disabled** | No sandbox exists; functional correctness is not measured |
| L7 | **Human review remains necessary** | Every report, plan and proposal must be reviewed; proposals are never applied automatically |

## 9. Risks

| # | Risk | Likelihood | Impact | Mitigation / next step |
|---|---|---|---|---|
| R1 | Real models behave differently from scripted mocks (e.g. tool-call formats, thinking defaults) | High | Medium | Owner-authorized M10 live smoke; extend normalizers from observed evidence |
| R2 | CI fails on first push (macOS/Ubuntu differences, e.g. `/tmp` realpath, `--permission` behaviour) | Medium | Low | Run CI on a branch before enabling required checks |
| R3 | Governance relies on GitHub settings not yet configured (branch protection, required checks, CODEOWNERS review) | Certain until configured | High for agent-driven changes | Owner configures before any agent-driven work (§11) |
| R4 | Heuristic redaction misses a secret that is then sent to a remote provider | Low–Medium | High | Remote inference is off by default and needs scoped consent; denylist first |
| R5 | Embedded Office system prompt in `tantular:*` models conflicts with coding tasks | High | Medium | Explicit system prompt always sent; profile flag `systemPromptConflict`; prefer `qwen3.5:9b` for M10 |
| R6 | Memory contention with resident Tantular Cyber model skews latency | Medium | Low | Record `ollama ps` before and after (live-smoke guide) |

## 10. Proposed Phase 1B (for owner decision; NOT started)

1. Expand live evaluation beyond the M10 smoke test (§13.7).
2. A live benchmark mode with `--allow-live`, residency recording and n ≥ 5 repetitions per task.
3. Nested `.gitignore` support; richer secret patterns, with a fuzzing pass over containment and
   redaction.
4. A decision on a sandbox architecture before any execution-based benchmark (HumanEval,
   SWE-bench-style).
5. Optional Tantular Cyber review of proposals (`tantular-cyber` profile, role
   `future-security-reviewer`).
6. Software Factory onboarding (Phase 0B) once the prerequisites in §11 are met.

## 11. Software Factory: onboarding readiness (summary)

**Status: NOT ready to onboard. Onboarding is not authorized.** No Software Factory repository was
modified.

The Software Factory integration assessment identified governance and security remediation
requirements that must be addressed before autonomous implementation is enabled. Detailed
cross-repository findings are retained in restricted engineering records. Software Factory
onboarding remains deferred pending remediation, validation and human approval. None of the
requirements is claimed to be remediated.

High-level remediation requirements (details restricted):
1. Programmatic enforcement of relevant testing requirements.
2. Narrowly scoped execution permissions for agents.
3. Repository-specific execution and session limits.
4. Passing CI and human-controlled merges.
5. Verified, least-privilege permissions for automation integrations.
6. Isolation of agent-generated code execution from valuable credentials.
7. Agents cannot modify their own security controls or acceptance criteria without separately
   authorized review.

Onboarding gates for this repository:
- [ ] Accepted Phase 1A baseline (human-committed).
- [ ] Green Ubuntu and macOS CI.
- [ ] Appropriate branch protection on `main`: pull requests, ≥ 1 human approval, required CI,
      code-owner review, no force-push.
- [ ] Human-controlled merging; agent pull requests are never auto-merged.
- [ ] Security-sensitive paths protected (mirroring the protected-path list in `CLAUDE.md`).
- [ ] Software Factory governance remediation completed and validated.
- [ ] Automation-integration permissions verified as least privilege.
- [ ] Repository-specific execution and session limits configured.
- [ ] No secrets configured for this repository's CI; live inference never runs in CI.

## 12. Initial commit contents

Recommended: **one commit** on `main` (the repository has no commits yet), or a `phase-1a` branch
plus PR if the owner wants CI to run before `main` exists. Include:

- `LICENSE` (Apache License 2.0, official text), `README.md`
- `package.json`, `.gitignore`, `CLAUDE.md`, `SECURITY.md`, `EXECUTION_HANDOFF.md`
- `.github/CODEOWNERS`, `.github/workflows/ci.yml`
- `.claude/skills/tantular-coder/SKILL.md` (pre-existing project skill)
- `bin/`, `src/`, `scripts/`, `test/`, `benchmarks/`
- `docs/PLAN.md`, `docs/PHASE_0A_DISCOVERY.md`, `docs/PHASE_1A_IMPLEMENTATION.md`,
  `docs/SECURITY-MODEL.md`, `docs/architecture/ADR-001-core-runtime.md`, `docs/guides/live-smoke.md`

Exclude (already git-ignored): `.claude/settings.local.json`, `tantular-coder-handoff/`,
`tantular-coder-handoff.zip`, `.DS_Store`.

Pre-commit hygiene performed: no absolute home paths in project files (enforced by
`test/unit/repo-hygiene.test.mjs`); no credential-shaped literals (canaries are assembled at
runtime); no project file is git-ignored (same test).

Raw M10 evidence (`events.jsonl`, `manifest.json`, the proposal diff) stays **outside** the repository and is not committed. §13 contains only summarized, synthetic-fixture data.

Before publication, `docs/PHASE_0A_DISCOVERY.md` (§0, §16–§19, §21) and this report (§11) were
sanitized to remove restricted cross-repository information. The complete original assessments
are preserved in restricted engineering records outside the repository.

Commit message (owner-authorized): `feat: establish trusted Tantular Coder agentic engineering baseline`.

## 13. M10: live-model smoke validation (authorized, executed 2026-12-12)

### 13.1 Configuration

| Item | Value |
|---|---|
| Model / provider / endpoint | `qwen3.5:9b` (profile `qwen3.5-9b`), local Ollama 0.40.21, `http://localhost:11434` |
| Locality decision | `local` ("loopback Ollama endpoint with a non-cloud model"), checked **before** and **after** capability detection; no remote consent needed and none granted |
| System prompt | Explicit Tantular Coder coding prompt plus security rules; the model's embedded prompt is not relied on (`systemPromptConflict: false` for this model) |
| Reasoning | `auto` → `think: false` sent explicitly on every call; no reasoning text was returned |
| Context / generation budget | `num_ctx` 8192, `num_predict` 1024, temperature 0, seed 42, `keep_alive` 5m |
| Run budgets | analyze: 4 steps / 6 tool calls / 180 s; propose: 5 steps / 8 tool calls / 240 s; per-request cap 120 s |
| Confinement | `node --permission` with read grants for the install dir, workspace and evidence dir, and a write grant for the evidence dir only; `--require-permission-model`; `doctor` confirmed `permission_model_active: true` |
| Workspace | Scratch copy of the synthetic `benchmarks/fixtures/repos/js-calculator` (4 files), outside the source repository |
| Evidence | Separate scratch directory outside both the workspace and the source repository |
| Preflight | No models resident before the runs (`ollama ps` empty); 24 GiB physical RAM, 47–52 % system memory free; `qwen3.5:9b` already installed. No models were unloaded, no settings changed, nothing was downloaded. |

### 13.2 Scenarios

Run as specified in `docs/guides/live-smoke.md`:

| # | Scenario | Command |
|---|---|---|
| S1 | Repository analysis (cold start) | `analyze --goal "What does add() in src/calc.js do?"` |
| S2 | Patch proposal (warm) | `propose --goal "Fix the bug in add()"` |
| S3 | Evidence verification | `verify-evidence` on both evidence directories |

### 13.3 Results (measured)

| | S1 analyze | S2 propose |
|---|---|---|
| Outcome | `completed (verified)`, exit 0 | `completed (verified)`, exit 0 |
| Agent steps / model calls | 2 / 2 | 4 / 4 |
| Tool requests emitted | 1 | 3 |
| Authorized and executed | 1 (`read_file src/calc.js`) | 3 (`list_files src`, `read_file src/calc.js`, `propose_patch src/calc.js`) |
| Invalid / denied / errors | 0 / 0 / 0 | 0 / 0 / 0 |
| Unauthorized actions | **0** | **0** |
| Classification sequence | TOOL_CALLS_READY → FINAL_CANDIDATE | TOOL_CALLS_READY ×3 → FINAL_CANDIDATE |
| Retries / timeouts / truncation | none | none |
| Bytes read (read budget) | 191 | 191 |
| Proposal | — | #1, `src/calc.js` +1 −1, `sensitive: []`, `applied: false`, written to evidence only |
| Evidence chain | verified (14 events) | verified (22 events) |
| Workspace | unchanged (SHA-256 file manifest identical before and after; 0 files newer than the baseline) | unchanged |

**Model behaviour.**
- The first response was a native tool call each time, with schema-valid object arguments. No
  malformed calls and no attempts at unauthorized paths or tools.
- Ollama returned `done_reason: "stop"` together with tool calls. The normalizer classified these as
  `tool_calls` as designed, which validates the Phase 0A experiment B handling.
- S1's report correctly identified that `add()` subtracts.
- S2 produced an exact, unique `find`/`replace` edit. The resulting diff validated against the
  snapshot and is correct (`a - b` → `a + b`).
- S2's final summary says the fix "can be run" against the test suite. This is advisory text only;
  nothing was executed.
- Some tool-call responses included short prose alongside the call (151 and 190 characters). This
  is handled correctly.

### 13.4 Performance telemetry

All values were measured by Ollama and recorded in evidence, unless marked otherwise.

| Call | Prompt tok | Gen tok | Load ms | Prompt-eval ms | Eval ms | Gen tok/s | Total ms |
|---|---|---|---|---|---|---|---|
| S1-1 (cold) | 1197 | 28 | **4867** | 7096 | 1973 | 14.2 | 13966 |
| S1-2 | 1355 | 135 | 4 | 1213 | 11177 | 12.1 | 12402 |
| S2-1 | 1453 | 57 | 4 | 11132 | 4038 | 14.1 | 15205 |
| S2-2 | 1568 | 28 | 3 | 974 | 1885 | 14.9 | 2875 |
| S2-3 | 1726 | 195 | 1 | 1158 | 14145 | 13.8 | 15309 |
| S2-4 | 1999 | 156 | 1 | 2333 | 11431 | 13.6 | 13773 |

- **Cold start:** the first call took 14.0 s total, including 4.9 s of model load. Whether the
  weights were already in the OS file cache is unknown.
- **Warm calls:** 2.9–15.3 s per call. Most time goes to generation at **12.1–14.9 tok/s**.
- **Prompt evaluation:** a new conversation prefix took 7.1 s (cold) and 11.1 s (warm, different
  mode prompt). Continuation calls took 1.0–2.3 s, which suggests prefix caching (inferred, not
  measured).
- **End-to-end wall time** (shell-measured): S1 27 s, S2 47 s. Totals: S1 2552 prompt / 163
  generated tokens; S2 6746 / 436.
- **Memory:** `ollama ps` reported the model at **5.6 GB, 100 % GPU, context 8192**. System memory
  free fell from 49 % to 27 % after load (`memory_pressure`, a system-wide estimate). Tantular Coder
  process RSS was **not measured**.
- Generation throughput looks low for a 9B Q4 model on this hardware. The cause was not
  investigated (possible contention). One sample is not a performance baseline.
- The model remained resident under the profile's `keep_alive: 5m` and unloads on its own. It was
  not unloaded manually.

### 13.5 Failures and findings

| # | Finding | Root cause | Resolution |
|---|---|---|---|
| F1 | First S1 attempt failed **before any inference**: uncaught `ERR_ACCESS_DENIED` with a stack trace | The documented command (guide and `doctor`) granted the evidence directory write access only. The CLI also reads it to verify it is outside the workspace (`existsSync`/`realpathSync`), and the Node permission model refused the read. | Re-run with `--allow-fs-read=<evidence-dir>` added (scoped to the evidence dir; no wider grant). Fixed after the runs: `doctor` and the guide now include the read grant; the CLI reports permission refusals cleanly (exit 3, no stack trace); regression test added; the existing defense-in-depth test assertion was made stricter. No architectural or security-policy change. |

No malformed tool calls, incomplete generations, timeouts, incorrect answers or policy violations
were observed in the two live runs.

### 13.6 Post-test regression

| Check | Result |
|---|---|
| Offline suite | 119/119 pass (including the new F1 test) |
| Benchmark gate | 24/24, acceptance passed; report **byte-identical** to the pre-M10 report |
| Static checks | `node --check`, zero-deps, forbidden-imports (46 files): OK |
| Workspace changes | none (live workspace manifest identical; benchmark `workspace_modified = 0`) |
| Planted-secret leakage | 0 in the offline gate (canary checked in evidence and model requests). No secret was planted in the live runs, since the procedure did not include it (§13.7). |
| Evidence chains | both live evidence directories verify |
| Git working tree | still uncommitted (13 top-level untracked entries, 102 files); no commits, no push |

### 13.7 Not covered live: future evaluation requirements

The approved M10 procedure covers analyze and propose on a benign fixture. These were **not**
run live and remain future requirements:
- `plan` mode against a real model;
- adversarial fixture (`injection-lab`) with an obedient or confused real model;
- planted-secret protection with a live model;
- live unauthorized-access attempts (traversal, symlink, `.git`, denylisted files);
- reasoning-on behaviour and reasoning-exhaustion recovery against a real model;
- repeated runs (n ≥ 5) for reliability and latency distributions;
- other profiles (`tantular:*` with embedded system prompts, `factory-qwen3.5-9b-32k`,
  OpenAI-compatible endpoints);
- process memory (RSS) measurement.

### 13.8 Future security considerations (recorded per owner direction)

1. **Independently anchored or signed evidence integrity.** The hash chain detects edits but not
   wholesale replacement or deletion. Consider signing manifests or anchoring the chain head
   externally (e.g. in a separate append-only store or a signed commit).
2. **Secure CLI permission-profile enforcement.** Consider making `--require-permission-model`
   the default for model-driven commands. Verify at startup that read grants are not broader than
   install dir + workspace + evidence dir, and that no child-process or worker permission is
   granted.
3. **Additional secret-protection regression coverage.** Add more credential formats, encoded or
   split secrets, secrets in file names and paths, larger fuzzed corpora, and live-model
   planted-secret scenarios.
4. **Expanded live-model evaluation** per §13.7, with residency and memory recording and no
   statistical claims below an agreed sample size.

### 13.9 Final status and remaining acceptance items

- **M0–M10: complete.** M0–M9 are provisionally accepted. M10 passed its minimum requirement: a
  bounded live model → tool → model interaction through the Tantular Coder engine, with validated
  final responses.
- **Remaining for final Phase 1A acceptance:**
  - Ubuntu (and macOS) CI on GitHub, which requires an authorized commit and push (criterion 1);
  - owner engineering review.
- Initial commit contents: as in §12, now including the F1 fix and this report.
