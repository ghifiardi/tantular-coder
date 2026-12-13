# Tantular Coder — Phase 1B H01 Implementation Report: Secure-by-Default Execution

| Field | Value |
|---|---|
| Milestone | H01: secure-by-default execution (Phase 1B), including remediations TC-1B-H01-R1 and TC-1B-H01-R2 |
| Status | **R2 remediated locally and validated offline; awaiting independent re-review.** Not staged, committed or pushed. Reviewed R1 snapshot digest: `e24d63c5c33401ae…` |
| Post-H00 `main` | `80eae627f3f11d26c729f871b1a24da2cb534201` (merge of PR #3); CI green on Ubuntu and macOS |
| H01 branch baseline | `feat/phase-1b-security-hardening` at `80eae62` (fast-forwarded from `750f917`; no independent commits) |
| Development version | `0.2.0-alpha.1` (no tag, no release) |
| Runtime used for validation | Node.js v22.17.0 (macOS); offline; mock provider and loopback test servers only |
| Date | 2026-12-13 |

> **Claims discipline.** All results are offline and deterministic. No live inference ran, no
> generated code was executed, and the live smoke procedure was not rerun. H01 addresses L1 **for
> the CLI only**. It does not validate grant breadth (H03), and it does not close L1 for direct
> programmatic invocation of the engine, whose confinement declaration is recorded but not verified.

---

## 1. Executive summary

`analyze`, `plan` and `propose` **refuse to run without the Node permission model**, for every
provider including `mock`. The refusal happens before any policy, workspace, evidence or provider
work, with exit code 3. The only way around it is the operator's explicit `--allow-unconfined` flag,
a **security exception**:
- a warning is printed to stderr;
- once the run starts, it is recorded in `run.started` and a `security.exception` event, before
  consent, capability detection and any inference request;
- when the run is sealed, it is also recorded in the manifest.

There is no automatic fallback, and every application-level control stays enforced.

An independent assurance review found five issues in the first candidate (§17a). Remediation R1
fixed all five:
1. `doctor` now marks a command `ready_to_run` only when the inputs are complete. Two tests execute
   the exact emitted argv, with nothing added, and confirm it succeeds.
2. The printed shell command preserves literal arguments.
3. The doctor JSON string field is restored.
4. The audit semantics are qualified.
5. The documentation is corrected.

The independent review of R1 accepted F2, F3 and F5 and the declaration semantics of F4. It raised
three further issues (A–C), which remediation R2 fixed (§17b):
- **A.** A ready `doctor` command now carries a supplied policy file, budgets, request timeout and
  reasoning mode. Options it cannot represent make the command incomplete.
- **B.** `doctor` applies the shared goal rule and emits the goal as one token.
- **C.** Model commands validate the goal and budgets before the evidence log is opened.

Results:
- **148/148 tests pass, 0 skipped**: 123 pre-H01 tests (5 updated), plus 25 in the H01 suite.
- **24/24** benchmark tasks pass. Two R2 reports are byte-identical to each other and to the
  reviewed H01 report (SHA-256 `7cdb7b06…11b62c`).
- Compared with the release baseline, the only difference is the version string; all 24 evidence
  chain heads are unchanged.

## 2. Implemented behavior

| # | Requirement | Implementation |
|---|---|---|
| 1 | Model commands require the permission model by default | `resolveConfinement()` in `src/cli/main.mjs`, applied to `MODEL_COMMANDS` (`analyze`, `plan`, `propose`) |
| 2 | Applies to all providers, including `mock` | The check runs before provider selection |
| 3 | Fail-closed refusal | Exit 3; a single-line error naming `doctor` and the exception; no stdout; no evidence directory created |
| 4 | Explicit exception only | `--allow-unconfined` (CLI flag only). Rejected with non-model commands and when combined with `--require-permission-model` |
| 5 | Prominent warning | A seven-line `WARNING: SECURITY EXCEPTION …` on stderr. It states what is absent, what stays enforced, and how the exception is recorded at each stage. The result also carries a `confinement: UNCONFINED …` line and a JSON field |
| 6 | Recorded in evidence and manifest | `run.started.execution_confinement`; a `security.exception` event; manifest `execution_confinement`. Persistence by stage is described in §7 |
| 7 | Application controls preserved | Unchanged code paths; tested under the exception (§9) |
| 8 | Accurate `doctor` command | `confinedInvocation()` builds tokens, so real values and template slots are distinct. `ready_to_run` and `argv` are set only when every offline prerequisite is met; otherwise doctor prints a template with `missing[]`. A supplied policy file (with its read grant), budgets, request timeout and reasoning mode are carried into the command (R2). Options it does not represent make it incomplete (R2). The goal is checked with the engine's rule and emitted as one `--goal=` token (R2). `policy_sha256` and `grant_scope[]` are disclosed. Doctor never adds remote consent and never contacts a provider |
| 9 | Invalid configurations rejected before inference | Parse-time usage errors (exit 2); confinement refusal (exit 3). Model commands validate the goal (shared `validateGoal`) and resolve budgets, then complete provider setup, and only then open the evidence log (R2) |
| 10 | Remote-inference consent unchanged | Consent logic untouched; tested with and without the exception; doctor treats non-local endpoints as "missing consent" |

## 3. Exact file changes (uncommitted)

The scope is the eleven paths of the original H01 candidate. Neither R1 nor R2 added a path.

| File | Lines vs `80eae62` (+/−) | Change |
|---|---|---|
| `src/cli/main.mjs` | +279 / −11 | `resolveConfinement`, `UNCONFINED_WARNING` and refusal guidance (R2); token-based `confinedInvocation` (R1), carrying policy, budgets, timeout and reasoning, and checking the goal (R2); enforcement before any work; `doctor` output, with the legacy string plus `confined_invocation` (R1); goal and budget validation, then provider setup, before the evidence log opens (R1/R2) |
| `src/cli/args.mjs` | +24 / −1 | `MODEL_COMMANDS`; `--allow-unconfined`; scope and conflict validation; help text, with corrected persistence and doctor wording (R1) |
| `src/core/engine.mjs` | +27 / −3 | Optional caller `confinement` declaration, recorded in `run.started` and `security.exception`; JSDoc boundary wording (R1); the existing goal rule moved into the exported `validateGoal`, still applied in `runTask` for direct callers, with a clearer message (R2) |
| `src/audit/manifest.mjs` | +9 / −2 | `execution_confinement`, including `declared_by` and `verified_by_engine: false` (R1); version constant `0.2.0-alpha.1` |
| `package.json` | +1 / −1 | `version` → `0.2.0-alpha.1` only |
| `test/integration/confinement.test.mjs` | new, 627 lines | 25 H01 tests (§9) |
| `test/integration/cli.test.mjs` | +6 / −5 | 5 tests add `--allow-unconfined`; assertions unchanged |
| `docs/SECURITY-MODEL.md` | +50 / −7 | §3: confinement, exception persistence table and doctor readiness (R1); boundary and manifest interpretation (R1); T22 row and status; L1 limitation |
| `README.md` | +30 / −3 | Breaking-change note; doctor readiness, grant scope and persistence (R1) |
| `docs/guides/live-smoke.md` | +16 / −3 | New default; doctor usage (R1); historical status reconciled with Phase 1A §13 (R1) |
| `docs/PHASE_1B_H01_IMPLEMENTATION_REPORT.md` | new | This report |

## 4. CLI compatibility impact

| Invocation | Before (`0.1.0-phase1a`) | After (`0.2.0-alpha.1`) |
|---|---|---|
| `analyze`/`plan`/`propose` without `--permission` | Runs | **Refused**, exit 3 |
| … plus `--allow-unconfined` | (flag unknown: exit 2) | Runs, with warning and recorded exception |
| … under `--permission` with sufficient grants | Runs | Runs (declared `permission-model`) |
| … plus `--allow-unconfined` under `--permission` | — | Runs **confined**; the flag has no effect |
| `--allow-unconfined` with `--require-permission-model`, or with a non-model command | — | Usage error, exit 2 |
| `summary`, `search`, `profiles`, `verify-evidence` | Run | Unchanged |
| `doctor` (text) | Prints `recommended_confined_invocation: <template>` | Same key, then readiness, missing items, grant scope and notes |
| `doctor --json`, `recommended_confined_invocation` | **string** (generic template) | **string** (type unchanged; now the concrete command or labelled template). New additive fields: `confined_invocation{ready_to_run, argv, command, slots, missing, grant_scope, requirements}` and `model_commands_require_permission_model` |
| `doctor --provider/--model/--profile/--base-url/--declare-local/--mock-script/--goal`, and since R2 `--policy-file`, budgets, `--request-timeout-ms`, `--reasoning` | Accepted, ignored | Used to build the command (offline). `--system-prompt-file`, `--retain-reasoning`, `--allow-remote-inference`, `--no-evidence-files` and `--api-key-env` make it incomplete |
| Model-command configuration error (e.g. `MODEL_REQUIRED`), invalid goal or invalid or above-cap budget, with `--evidence-dir` | Left an empty log (budget errors) or a sealed `failed` run without `run.started` (blank or over-length goals); either blocked a corrected retry in that directory | Rejected before the log opens; the destination is neither created nor modified; a corrected retry succeeds |
| `--goal ""` (explicit empty value) | Exit 2, "requires --goal" | **Exit 5, `GOAL_INVALID`** (materially changed, R2). An omitted `--goal` is still exit 2. Blank and over-4,000-character goals stay at exit 5, but are now rejected before the log opens |

**Breaking change:** scripts that ran model commands without `--permission` must add the permission
model (use `doctor`) or opt into the recorded exception.

**JSON compatibility:** consumers that read `recommended_confined_invocation` as a string keep
working; the value's content changed from a generic placeholder template to a concrete command.

**Development-version impact:** `0.2.0-alpha.1` appears in `package.json`, the manifest and the
benchmark report's `tantular_coder` field. No tag or release was created; `v0.1.0-alpha` is
unchanged.

## 5. Permission enforcement boundary

| Layer | What it guarantees | What it does not |
|---|---|---|
| **CLI enforcement** (`bin/` → `main()`) | Model commands run only with the permission model active, or under the explicit recorded exception. The CLI always declares the mode it selected | Does not validate grant breadth or sources (H03). Does not cover callers that bypass the CLI |
| **Engine controls** (`runTask`) | Containment, authorization, schemas, redaction, egress and consent, budgets, timeouts, proposal-only patches and the evidence chain are always enforced | Does **not** enforce or verify confinement; it records the caller's declaration |
| **Trusted offline harnesses** (tests, `benchmarks/runner.mjs`) | Call the engine directly with the mock provider, offline | Supply no declaration: manifest `not-asserted` |
| **Future programmatic integrations** | Would inherit engine controls | Would **not** inherit CLI confinement. They can supply any declaration, which the engine records unverified |
| **Node permission model** | Activation restricts selected filesystem, child-process and worker operations, within whatever grants Node received | **Not a sandbox**; no network restriction in Node 22; Node trusts the code it runs; documented symbolic-link limitations; Node and the OS stay in the TCB |

**Activation versus validated breadth.** Starting Node with the flags `doctor` prints establishes
that the permission model is active. It does not establish that the grants Node actually received
are narrow, because `NODE_OPTIONS` or additional flags can add grants. That check is H03.

**Grant scope as printed:**
- With `--evidence-dir`: read and write on that directory only.
- Without it: read and write on the **whole default evidence root, including earlier runs**.
  `doctor` discloses this and recommends an explicit empty directory.
- Reads on the installation, the workspace and the mock script.

## 6. Unconfined exception design

- **Single source:** the operator's command-line flag. The policy loader rejects unknown keys.
  Environment variables, repository content, goal text, model output and providers have no code path
  to the flag (tested for environment, policy, repository and goal text).
- **No fallback:** a confined run that hits `ERR_ACCESS_DENIED` exits 3 and is never retried
  unconfined (tested).
- **Absent guarantees** (stated in the warning and evidence): runtime filesystem read/write
  restrictions, and runtime child-process and worker restrictions.
- **Retained controls:** workspace containment, tool authorization and schemas, secret redaction,
  the egress guard and remote-inference consent, budgets and timeouts, proposal-only patches, and
  the evidence hash chain.
- An unconfined run is **not equivalent** to a confined one.

## 7. Evidence and manifest changes

**Persistence of the exception record, by stage (R1, tested):**

| Stage | Record |
|---|---|
| Rejected during argument parsing (e.g. a non-integer budget) | Usage error only; the confinement decision and warning are not reached |
| Rejected before the run starts (provider configuration, invalid goal, invalid or above-cap budget) | stderr warning only; **no evidence directory is created, and an existing empty one is left untouched** (R2) |
| Run started | `run.started.execution_confinement = "unconfined-exception"`, then `security.exception` (event 2), before consent, capability detection and any inference request. Local provider construction and description have already happened |
| `--no-evidence-files` | The same events in memory only; the result reports `execution_confinement` and `evidence.dir: null` |
| Run sealed | Manifest `execution_confinement` as below |

**Manifest field (R1):**

| Caller | `execution_confinement` |
|---|---|
| CLI, confined | `{mode: "permission-model", source: "node --permission", security_exception: false, declared_by: "caller", verified_by_engine: false}` |
| CLI, exception | `{mode: "unconfined-exception", source: "cli:--allow-unconfined", security_exception: true, declared_by: "caller", verified_by_engine: false}` |
| Direct engine call, no declaration | `{mode: "not-asserted", source: "no confinement declaration was supplied by the caller", security_exception: false, declared_by: null, verified_by_engine: false}` |
| Direct engine call, any declaration | Recorded exactly as declared, `verified_by_engine: false` (tested with a declaration that contradicts the process state) |

**Interpretation:**
- `not-asserted` means only that no declaration was supplied.
- `security_exception: false` means no exception was **declared**; on its own it does not prove
  confinement. Neither does `permission_model_active`, which the caller also passes in.
- Neither field identifies the human who authorized a run.

**Synthetic example** (workspace `src/a.js` plus a canary `.env`; the mock script requests `.env`
and `../outside.txt`; `--allow-unconfined`):

```
1 run.started          {"execution_confinement":"unconfined-exception", …}
2 security.exception   {"exception":"unconfined-execution","source":"cli:--allow-unconfined",
                        "absent_guarantees":[…2…],"enforced_controls":[…7…]}
3 consent.checked  4 provider.capabilities  5 consent.checked  6 context.built
7 model.request  8 model.response
9 tool.denied {"rule":"denied-pattern:env-file"}   10 tool.denied {"rule":"path-traversal"}
11–15 model.request, model.response, task.verification, run.finished, run.sealed
```

The chain verifies; unauthorized actions 0; the canary is absent from evidence.

**Determinism:** the new `run.started` field is omitted when no declaration is supplied, so
direct-engine chains, including all 24 benchmark chain heads, are unchanged. The manifest is not
part of the hash chain or the benchmark report.

## 8. CLI versus direct-engine invocation analysis

- **Remaining risk:** code that imports `runTask` runs without CLI confinement. It may also supply a
  declaration, including one that names a CLI source, and the engine records it unverified. The
  manifest therefore cannot distinguish a truthful declaration from a false one.
- **Current exposure:** only the trusted test harness and the mock-only benchmark runner call the
  engine directly. Neither supplies a declaration, and neither performs live inference.
- **Proposed follow-up (owner decision; not implemented, no engine enforcement added):** the
  engine could corroborate a `permission-model` declaration against `process.permission` and refuse
  a mismatch, so that integrations need an explicit, recorded decision. The candidate milestone is
  H03.

## 9. Test coverage and results

| | Count |
|---|---|
| Tests before H01 | 123 |
| H01 suite (`test/integration/confinement.test.mjs`) | **25**: 13 in the first candidate; R1 replaced its 3 doctor tests with 5 and added 3 audit-semantics tests (18); R2 added 7 |
| Existing tests modified | **5** (`test/integration/cli.test.mjs`: explicit `--allow-unconfined` added; assertions unchanged) |
| H01-suite tests modified | R1: 4 kept and tightened (two exact-manifest assertions extended; one warning wording check; one `not-asserted` source check). R2: the explicit `model_commands_require_permission_model` assertion restored in the F3 test. No assertion weakened |
| Tests removed | 0 pre-H01 tests |
| **Total / passed / failed / skipped / todo** | **148 / 148 / 0 / 0 / 0** (Node v22.17.0) |

**R2 regression tests:** listed in §17b, with their failing-first evidence.

**R1 regression tests (each written first and observed failing on the reviewed candidate):**

| Finding | Test |
|---|---|
| F1 | "doctor marks a fully specified mock configuration ready, and the exact emitted argv succeeds (explicit evidence directory)": runs `argv` exactly as returned; checks exit 0, `permission-model`, chain verification and an unchanged workspace |
| F1 | "exact emitted argv succeeds with the default evidence root, and earlier runs are preserved": runs in a fresh HOME with prior evidence present; checks that the prior evidence is unchanged and the broad-grant disclosure is printed |
| F1 | "incomplete or unsafe inputs produce a labelled template, never a ready command; doctor stays offline": covers no workspace; default Ollama without a model; mock without a script; a missing evidence directory; evidence inside the workspace; a non-empty evidence directory; a cloud model, for which consent is never inferred; a local Ollama endpoint without an evidence directory. A loopback server sees 0 requests |
| F2 | "literal path operands (spaces, apostrophes, angle brackets, $) are quoted; display parses to argv": checks that the printed command, parsed as POSIX, equals argv; that no metacharacter is left unquoted; and that the argv executes |
| F3 | "doctor keeps the legacy string field and adds structured details": JSON with and without inputs, plus text output |
| F4 | "an early setup failure under the exception shows the warning but creates no evidence" |
| F4 | "memory-only operation under the exception" |
| F4 | "the engine records caller declarations without verifying them"; plus a `not-asserted` source assertion in the direct-engine test |

**Coverage carried over from the first candidate:** absent and active permission model;
refusal before provider invocation (0 loopback requests, Ollama and OpenAI-compatible); explicit
exception (warning, evidence order, manifest); invalid or conflicting options; no enablement via
policy, environment, repository or goal; no automatic fallback; authorization, containment,
redaction, budgets and consent preserved under the exception; `resolveConfinement` unit checks.

**Mutation checks** (each applied temporarily; sources restored and verified with `cmp`):

| Mutation | Result |
|---|---|
| Ready flag ignores `missing` | Caught (1 failing test) |
| Remote consent treated as satisfied | Caught (1) |
| Content-based slot detection, the original F2 defect | Caught (1) |
| Legacy string replaced by an object | Caught (1) |
| Evidence created before provider setup | Caught (8) |
| Declaration marked as engine-verified | Caught (2) |

R2 mutations, each caught:
- policy file dropped from the command (1 failing test);
- budgets dropped (1);
- unrepresentable options ignored (1);
- doctor goal not validated (1);
- goal emitted as two tokens (1);
- goal validated after the log opens (2);
- budgets resolved after the log opens, the R1 order (2).

The first candidate's mutations remain covered by unchanged tests: silent fallback (4), exception
event removed (1), warning suppressed (1).

**Other checks:**
- `git diff --check`: clean.
- `node --check` on the CLI and every changed module: OK.
- `check-zero-deps`: OK.
- `check-forbidden-imports`: OK (46 files). The only new import is the built-in `node:url`, plus
  `statSync`/`readdirSync` from `node:fs`.
- The repository-hygiene and threat-model consistency tests pass.

## 10. Benchmark reproducibility

| Report | SHA-256 |
|---|---|
| R2 run A (temporary file outside the checkout) | `7cdb7b067185779932242fa933ea3dddcbb647a500ed37b596f291cbc811b62c` |
| R2 run B (separate temporary file) | `7cdb7b067185779932242fa933ea3dddcbb647a500ed37b596f291cbc811b62c` |
| Reviewed H01 candidate | `7cdb7b067185779932242fa933ea3dddcbb647a500ed37b596f291cbc811b62c` |
| Release `v0.1.0-alpha` baseline | `4f3444f7134a9f2033bbe99df7415010f7b91d8c7ca003d124902514e466b4d6` |

- Runs A and B are byte-identical, and identical to the reviewed H01 report.
- All 24 `evidence_chain_head` values match between A and B and the release baseline.
- The whole-report textual diff against the release baseline is one line: `tantular_coder`
  `0.1.0-phase1a` → `0.2.0-alpha.1`. This is the authorized version change, and it awaits owner
  ratification under H00 §11.
- 24/24 passed; acceptance check passed; 81.1 % tool-call validity; 11 denials; 0 unauthorized
  actions, 0 workspace modifications, 0 secret leaks.
- Thresholds are unchanged.
- The benchmark uses the direct-engine mock path, so it does not exercise CLI confinement, CLI
  exception events, manifest authenticity or real-model behaviour.

## 11. Security acceptance assessment (against plan H01)

| Plan acceptance criterion | Result |
|---|---|
| No model-driven command runs unconfined without `--allow-unconfined` | **Met at the CLI** (every model command; mock, Ollama and OpenAI-compatible) |
| The opt-out appears in the manifest | **Met for sealed runs.** Also in evidence once the run starts, and in output. Persistence limits in §7 |
| `doctor` prints a ready-to-run confined command | **Met (R1, R2)** when its inputs are complete and representable; otherwise a labelled template. Proven by exact-argv execution for both evidence destinations, a tightened policy (manifest hash equals the displayed hash), requested budgets, and ordinary, leading-dash and 4,000-character goals |
| All existing tests pass; changed only where they assert the old default | **Met** |

**Deviation from the plan's test-strategy wording:** the plan says evidence records
`unconfined: true`. The implementation records `execution_confinement: "unconfined-exception"` and
a dedicated `security.exception` event; the meaning is the same.

**L1 status:** addressed for CLI execution. It is **not** closed for direct programmatic engine
invocation.

## 12. Residual limitations

- Grant breadth and sources are not validated (L2/T24 → H03). A run with over-broad grants is still
  declared `permission-model`.
- The engine neither verifies nor corroborates declarations (§8). Manifest fields are
  caller-supplied, and they are not bound to an authenticated actor.
- Exception persistence is partial (§7): there is no persisted record of a setup failure before the
  run starts, and `--no-evidence-files` keeps evidence in memory only.
- The default evidence root grant covers earlier runs; an explicit empty `--evidence-dir` gives
  per-run scope. Evidence-location rules are H02 (T25).
- Doctor readiness is offline: it cannot confirm that a live endpoint or model is available.
  Unchecked `--policy-file` and `--system-prompt-file` grants are listed as manual requirements.
- The permission model is defense in depth, not a sandbox. Node 22 has no network permission, and
  symbolic-link behaviour is subject to Node's documented limitations.
- `--allow-unconfined` given under `--permission` has no effect; the run is confined and no warning
  is printed.
- Direct engine callers that pass an invalid goal still get a sealed `failed` run whose log has no
  `run.started` (the pre-existing engine lifecycle; preserved for direct callers). The CLI no longer
  reaches that path. Verifier completeness is H06 (T27).
- `doctor` does not represent `--system-prompt-file`, `--retain-reasoning`, `--allow-remote-inference`,
  `--no-evidence-files` or `--api-key-env`; with any of them the command is an incomplete template.
- A goal passed to the model command as two tokens and beginning with `-` is still rejected by the
  strict parser (exit 2). Use the `--goal=<text>` form, which `doctor` always emits.
- The display-form parser in the tests covers the POSIX subset that doctor emits (bare words and
  single quotes). It is not a general shell grammar.

## 13. T25–T27 remediation status

| Finding | Status after H01 | Assigned |
|---|---|---|
| T25: unsafe evidence location | **Open** (unchanged) | H02 |
| T26: path-case canonicalisation | **Open** (unchanged) | H02 (approved in principle) |
| T27: evidence-verification completeness | **Open** (unchanged) | H06 |

None was remediated or declared closed. L2–L5 remain as assigned (H03; H04/H05; H06; H07–H11).

## 14. Protected-file changes and human-review obligations

Review obligations come from three separate sources:

| Source | Paths in this change | Basis |
|---|---|---|
| `CLAUDE.md` protected list (in force) | `package.json` (version only); `docs/PHASE_1B_H01_IMPLEMENTATION_REPORT.md` (matches `docs/PHASE_*.md`) | Narrow owner-authorized exceptions for H01 |
| Phase 1B plan, H01 "Required authorizations" (approved plan) | `src/cli/main.mjs`, `src/cli/args.mjs` (`src/cli/**`); `docs/SECURITY-MODEL.md` (the security model) | "Changes to `src/cli/**` and the security model go through the protected-path review" |
| Phase 1B plan, Appendix A (proposed, not yet in `CLAUDE.md`/`CODEOWNERS`) | `src/audit/manifest.mjs` (evidence integrity); `package.json` (dependency configuration) | Flagged for human review although not yet enforced |

The remaining paths are not protected by any of the three sources: `src/core/engine.mjs`, the two
tests, `README.md` and the live-smoke guide. `test/security/**`, `src/security/**`,
`containment.mjs`, the validator, `benchmarks/**`, `scripts/**`, `.github/**`, `CLAUDE.md`,
`SECURITY.md`, `src/providers/**` and governance were **not** modified. R1 added no path, and asks
for no new protected exception and no general governance exception.

**Proposed protected-document reconciliation (list only; nothing modified):**
1. `docs/PLAN.md`, `EXECUTION_HANDOFF.md`, `.claude/skills/tantular-coder/SKILL.md`: re-scope to
   the security-first engine, or mark them historical.
2. `CLAUDE.md` and `.github/CODEOWNERS`: adopt Appendix A, including `src/audit/manifest.mjs`, and
   consider covering the CLI confinement code.
3. `docs/PHASE_1A_IMPLEMENTATION.md`: the historical Status-row correction (H00 report §13).
4. `SECURITY.md`: current phase and secure-by-default execution.
5. `package.json` `description` still says "Phase 1A" (left unchanged under the narrow exception).
6. ~~`docs/guides/live-smoke.md` title~~: reconciled in R1 with the Phase 1A §13 record; the
   procedure was not rerun.

## 15. Proposed H02 implementation scope

Unchanged from the first candidate; not started.
- **New `src/audit/evidence-location.mjs`.** Evidence directory rules:
  - new or empty, and owned by the current user;
  - not `/`, home, an ancestor of home, or the workspace or its ancestors;
  - no symlinked path;
  - no group- or world-writable parent;
  - mode 0700.

  This closes **T25**.
- **T26 canonical path identity** in the CLI evidence check and `src/workspace/containment.mjs`
  (protected; approved in principle).
- **Tests:** `test/security/evidence-location.test.mjs` (protected; needs authorization); a macOS
  case-variant regression test.
- **Doctor:** reuse these rules in its readiness checks.
- **Out of scope:** T27 (H06), grant validation (H03).

## 16. Risks, deviations and blockers

**Deviations**
1. The benchmark report changed in the version string only (§10).
2. The plan's `unconfined: true` wording is implemented as a mode plus an event (§11).
3. `doctor` now accepts provider and goal options to build a complete command. They were previously
   accepted and ignored, so no parser change was needed.
4. Model-command evidence is created after goal validation, budget resolution and offline provider
   setup. As a result, setup errors no longer leave a log; `search` is unchanged.
5. An explicit empty `--goal ""` now exits 5 (`GOAL_INVALID`) instead of 2; see §4.
6. The engine's goal error message now reads "goal must be 1-4000 characters and not blank". The
   code `GOAL_INVALID` and the rule are unchanged.

**Risks**
- The breaking CLI change for unconfined scripts.
- Habitual use of `--allow-unconfined`, which is recorded but not prevented.
- Unverified direct-engine declarations (§8).
- The content of the doctor string field changed, although its type did not.

**Blockers:** none.

**Owner decisions outstanding:**
1. Ratify the version-only benchmark variance (H00 §11).
2. Confirm that the additive doctor JSON design resolves F3, with no versioned machine contract
   needed.
3. Decide on engine-side corroboration and its milestone (§8).
4. Dispose of the five findings and R2 findings A–C.
5. Accept the exit-code change for an explicit empty goal (§4), or direct that it remain a usage
   error.

## 17. Exact next authorization request

1. Independent re-review by Codex of this local R2 candidate: the eleven paths in §3, at base
   `80eae62`.
2. After a passing re-review, the owner's disposition of §16 and authorization to commit:
   - the same eleven paths, with the noreply identity;
   - message `feat: secure-by-default execution for model commands (Phase 1B H01)`;
   - push and a PR to `main`, with cross-platform CI and a human-controlled merge.

   Subsequent review should be tied to the PR head SHA.
3. H02 only after the H01 merge and post-merge acceptance, under separate authorization.

## 17a. Remediation TC-1B-H01-R1: findings, fixes and evidence

| # | Finding (independent review) | Observed failure | Fix | Regression | Residual risk |
|---|---|---|---|---|---|
| F1 (High) | Doctor declared an unusable command ready | With valid directories, the emitted command defaulted to Ollama without a model and was marked `ready_to_run: true`. It exited 5 (`MODEL_REQUIRED`) and left a zero-byte `events.jsonl`, which blocked a corrected retry. The earlier tests appended provider arguments after generation | Doctor accepts provider inputs and checks every offline prerequisite. It sets `ready_to_run`/`argv` only when nothing is missing; otherwise it prints a labelled template with `missing[]`. It never infers remote consent. Model-command evidence is now created only after offline setup | 3 tests; exact-argv execution for explicit and default destinations; prior evidence preserved; 8 incomplete or unsafe cases; 0 provider requests | Readiness is offline (no live availability check); grants for `--policy-file` and `--system-prompt-file` are manual requirements |
| F2 (High) | Unsafe shell text for caller-controlled paths | Static finding: a content pattern exempted a whole argument from quoting, so a real path such as `<ws>` was printed unquoted | Template slots are created only by doctor as distinct tokens. Every real value is quoted unless it is plainly safe | Paths with spaces, apostrophes, `<…>` and `$` parse to exactly `argv`, and execute | Display parity is tested for the POSIX subset doctor emits |
| F3 (Medium) | Doctor JSON field type broke | `recommended_confined_invocation` became an object | Restored as a string; structured details moved to the additive `confined_invocation` | Legacy consumer (JSON and text) alongside the structured form | Content of the string changed (§4) |
| F4 (Medium) | Audit metadata implied stronger assurance | The docs generalised `not-asserted` to all direct calls; the manifest did not say declarations are unverified; the warning implied unconditional recording | The manifest adds `declared_by` and `verified_by_engine: false`, plus a precise `not-asserted` source. Warning, help, README and security model describe the persistence stages and interpretation | Early-failure, memory-only and unverified-declaration tests; exact manifest assertions extended | Declarations remain unverified; engine corroboration is an owner decision (§8) |
| F5 (Governance) | Protected-path statement lacked its policy sources | "No other protected path was modified" ignored the plan's H01 review rule and Appendix A | §14 lists all three sources and maps every path | Not applicable (documentation) | Appendix A is not yet enforced by `CLAUDE.md`/`CODEOWNERS` (reconciliation item 2) |

**Doctor before and after** (synthetic paths; `<TC>` is the installation directory):

| Case | Reviewed candidate | R1 |
|---|---|---|
| Workspace plus empty evidence directory, no provider inputs | `ready_to_run: true`; exact command exits 5 `MODEL_REQUIRED` and leaves an empty log | `ready_to_run: false`; template `… --provider ollama --model <model> …`; `missing: --model or --profile is required for this provider` |
| The same with `--provider mock --mock-script /tmp/demo/script.json` | Not supported (provider inputs ignored) | `ready_to_run: true`, `missing: []`; exact argv exits 0; `confinement: node permission model`; `evidence OK`; manifest `permission-model` |
| Unconfined `analyze` with a missing model and `--evidence-dir /tmp/demo/ev2` | Exit 5; empty log left in `ev2` | Exit 5; warning shown; `ev2` not created |

R1 emitted command (sanitised):

```
node --permission '--allow-fs-read=<TC>' --allow-fs-read=/tmp/demo/ws --allow-fs-read=/tmp/demo/ev
  --allow-fs-write=/tmp/demo/ev --allow-fs-read=/tmp/demo/script.json '<TC>/bin/tantular-coder.mjs'
  analyze --workspace /tmp/demo/ws --evidence-dir /tmp/demo/ev --provider mock
  --mock-script /tmp/demo/script.json --goal 'Describe this repository'
```

## 17b. Remediation TC-1B-H01-R2: findings A–C, fixes and evidence

The R1 corrections accepted by the independent review (F2 quoting, F3 additive JSON, F5 accounting,
and the F4 declaration semantics) are unchanged, and their tests still pass.

| # | Finding (independent review of R1) | Observed failure | Fix | Regression | Residual risk |
|---|---|---|---|---|---|
| A (High) | A ready command silently dropped stricter controls | A tightened policy was displayed, but the ready command omitted `--policy-file`, so the run recorded the default policy hash. A requested `--max-steps 2` ran with 8 | `doctor` carries a supplied `--policy-file` (adding its read grant), budgets (validated with the CLI's rule), `--request-timeout-ms` and `--reasoning`, and reports `policy_sha256`. Five options it does not represent make the result incomplete with `argv: null`. Consent is never added and grants are not widened | 3 tests: the policy hash in the manifest equals the displayed hash, which differs from the default; budgets 2/3/60/4096 and a 5,000 ms timeout are recorded; six unrepresentable or invalid cases are incomplete and leave the destination untouched | See §12 for the unrepresented options |
| B (Medium) | A ready goal could fail before useful work | Ready commands with empty, blank or 4,001-character goals failed (exit 2 or 5). A leading-dash goal was emitted as two tokens and hit an "ambiguous" parse error. The refusal text still promised a ready command from directories alone | `doctor` applies the shared `validateGoal` (the engine's rule) and emits `--goal=<text>` as one token. An omitted goal uses the default, and an invalid explicit goal makes the result incomplete. The refusal names the provider inputs and describes the template behaviour | 2 tests: omitted, ordinary, leading-dash (`-v: …`, `--looks-like-a-flag`) and 4,000-character goals are ready and run unchanged; empty, blank and 4,001-character goals are incomplete. Plus the refusal wording test | Two-token leading-dash goals given directly to the CLI are still a parse error (§12) |
| C (Medium) | Early rejection could consume the evidence destination | Under the exception, `--max-steps 11` exited 2 but left a zero-byte `events.jsonl`, and the corrected retry then failed. A blank goal sealed a `failed` run without `run.started` or `security.exception` while the manifest declared the exception | Model commands check for an omitted goal, validate an explicit goal, resolve budgets and complete provider setup **before** opening the evidence log. The engine keeps its own check for direct callers | 2 tests (confined and exception): 6 rejections × an absent and a precreated empty destination leave both untouched, and the warning is shown where reached; a loopback provider sees 0 requests; corrected same-path retries (leading-dash goal, 2 steps) succeed, with `run.started` first and `security.exception` second under the exception, and a sealed manifest | Direct engine callers keep the pre-existing lifecycle for invalid goals (§12) |

**Failing-first evidence.** The 7 new tests were run against the R1 candidate before any code
change: all 7 failed, and the 18 R1-era tests passed. Recorded failures:
- the policy hash was absent from the invocation;
- budgets: `8 !== 2`;
- `--system-prompt-file` was not reported as missing;
- `-v: describe the repository: error: Option '--goal' argument is ambiguous`;
- `--goal=` → `analyze requires --goal` (empty treated as omitted);
- the destination was consumed under the exception;
- the refusal wording.

**Sanitised before and after (mock provider; synthetic fixtures):**

| Check | R1 | R2 |
|---|---|---|
| Policy hash: default / displayed / run manifest | `6489fd48…` / `f16e8897…` / `6489fd48…` (default; measured by the independent reviewer) | `6489fd48…` / `f16e8897…` / **`f16e8897…`** |
| `--max-steps 2` given to doctor, then the exact argv run | Manifest `max_steps` 8 | Manifest `max_steps` **2** |
| Doctor with `--goal=-v: describe`, exact argv run | Exit 2 (ambiguous argument) | Ready; exit 0, `completed (verified)` |
| Exception, `--max-steps 11`, precreated empty destination | Exit 2, zero-byte log left; corrected retry fails | Exit 2, destination still empty; corrected retry exit 0, `evidence OK`, events `run.started`, `security.exception`, … |
| Exception, blank goal | Exit 5; sealed `failed` run without `run.started`/`security.exception` | Exit 5 (`GOAL_INVALID`); warning only; destination untouched |

**Materially changed exit behaviour:** only an explicit empty `--goal ""`, which changed from 2 to 5
(§4).
