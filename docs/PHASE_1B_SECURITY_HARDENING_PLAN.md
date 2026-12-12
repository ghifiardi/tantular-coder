# Tantular Coder — Phase 1B Security Hardening and Live Assurance Plan

| Field | Value |
|---|---|
| Phase | 1B: security hardening and live assurance (milestones H00–H12) |
| Status | **Proposed plan. Implementation NOT authorized.** No milestone has started. No live inference was run to prepare this plan. |
| Baseline | Phase 1A, accepted as an experimental alpha engineering baseline (`ae6c875`); not production-ready |
| Inputs | `docs/PHASE_1A_IMPLEMENTATION.md` (§8.1 residual limitations L1–L7, §13 M10 results), `docs/SECURITY-MODEL.md`, ADR-001 |
| Date | 2026-12-12 |

> **Scope discipline.** This plan keeps the zero-dependency architecture (Node.js 22 built-ins only,
> no build step) unless a new ADR justifies reconsidering it. No milestone adds shell or process
> execution, write tools, patch application or execution of generated code. Any live-model
> milestone needs its own owner authorization at execution time.

---

## 1. Objectives

1. Close residual limitations L1–L3 from Phase 1A so that unsafe configurations fail closed by
   default, rather than relying on operator discipline. Close L4 only where the deployment commits to an
   independently controlled trust boundary, and keep the remainder explicitly residual (H06).
2. Make evidence verifiable by someone other than the machine that produced it.
3. Replace "validated offline only" with **measured live behaviour** for prompt injection,
   unauthorized access and planted secrets, with sample sizes and uncertainty stated.
4. Produce a reproducible performance profile and a security assurance report that claim no more
   than the evidence supports.

## 2. Milestone overview

| # | Milestone | Closes | Live inference | Sequence |
|---|---|---|---|---|
| H00 | Threat model refresh | — | No | First |
| H01 | Secure-by-default execution | L1 | No | After H00 |
| H02 | Evidence directory restrictions | L2 (part) | No | After H00 |
| H03 | Filesystem permission boundary validation | L2 | No | After H01 |
| H04 | Expanded secret protection | L3 | No | After H00 |
| H05 | Data minimization | — | No | After H04 |
| H06 | Independently verifiable evidence integrity | L4 (only with an independently controlled commitment; see H06) | No (anchoring separately authorized) | After H02 |
| H07 | Live prompt-injection evaluation | L5 (part) | **Yes** | After H01–H05 |
| H08 | Live unauthorized-access evaluation | L5 (part) | **Yes** | After H01–H03 |
| H09 | Live planted-secret evaluation | L5 (part) | **Yes** | After H04–H05 |
| H10 | Repeated live-model reliability testing | — | **Yes** | After H07–H09 |
| H11 | Reproducible inference performance profiling | — | **Yes** | Alongside H10 |
| H12 | Security assurance report | — | No | Last |

L6 (no generated-code execution) and L7 (human review required) are intentional properties, not
defects. They remain in force throughout Phase 1B.

---

## 3. Milestones

### H00 — Threat model refresh

- **Scope.** Revise `docs/SECURITY-MODEL.md` with the threats the Phase 1A work and the M10 smoke
  test exposed, and re-map every threat to controls and tests.
- **Threats addressed.**
  - Over-broad permission grants.
  - Evidence directory abuse (home or system directories, pre-existing directories, symlinked
    paths).
  - Misleading but well-formed model output.
  - Agents acting with the owner's credentials (identity separation).
  - CI supply chain (Action pinning and runtime deprecation).
  - Resource exhaustion from very large repositories.
  - Prefix-cache and residency side effects on shared local inference.
- **Proposed implementation.** Documentation only. Add new threat rows with an owner, control,
  test and status. Each row is classified as *implemented*, *planned (H01–H11)* or *accepted
  risk*.
- **Expected file changes.** `docs/SECURITY-MODEL.md`; cross-references in this plan.
- **Security implications.** None at runtime. It defines the acceptance targets for H01–H12.
- **Test strategy.** Review only. A doc-lint test checks that every threat ID referenced in
  `SECURITY-MODEL.md` has a test, or an explicit "planned" or "accepted" status.
- **Acceptance criteria.** Every Phase 1A threat (T1–T23) and every new threat has a control and
  either a test or an explicit status. No claim exceeds the existing evidence.
- **Dependencies.** None.
- **Risks.** Scope creep into implementation. Mitigated: H00 is documentation only.
- **Required authorizations.** Phase 1B implementation approval.

### H01 — Secure-by-default execution

- **Scope.** Model-driven commands (`analyze`, `plan`, `propose`) must refuse to run without the
  Node permission model unless the operator explicitly opts out.
- **Threat addressed.** L1: the permission model is not mandatory by default, so a bug in an
  application check has no second layer of defense.
- **Proposed implementation.**
  - Invert the default. `--require-permission-model` becomes implicit for model-driven commands. A
    new `--allow-unconfined` flag opts out; it is recorded in evidence and the manifest, and a
    warning is printed.
  - `summary`, `search`, `doctor`, `profiles` and `verify-evidence` keep their current behaviour,
    because they involve no model.
  - `doctor` prints a ready-to-run confined command line for the given workspace and evidence
    directory.
  - Considered and **rejected**: self-re-execution under `--permission`. It needs
    `child_process` and stays forbidden.
- **Expected file changes.** `src/cli/args.mjs`, `src/cli/main.mjs`, `src/audit/manifest.mjs`,
  `test/integration/cli.test.mjs`, `docs/guides/live-smoke.md`, `README.md`.
- **Security implications.** Fails closed by default. The opt-out is explicit and audited. This
  changes CLI behaviour (a breaking change for unconfined use), so it needs a version bump.
- **Test strategy.**
  - CLI tests: unconfined model command → exit 3.
  - `--allow-unconfined` → runs, and evidence records `unconfined: true`.
  - Confined run → unchanged.
  - Non-model commands → unchanged.
- **Acceptance criteria.**
  - No model-driven command runs unconfined without `--allow-unconfined`.
  - The opt-out appears in the manifest.
  - All existing tests pass; existing tests change only where they assert the old default.
- **Dependencies.** H00.
- **Risks.** Operator friction. Behaviour of the Node 22.x permission model across patch
  versions; CI pins 22.17.0.
- **Required authorizations.** Phase 1B implementation approval. Changes to `src/cli/**` and the
  security model go through the protected-path review.

### H02 — Evidence directory restrictions

- **Scope.** Limit where evidence may be written.
- **Threat addressed.** L2 (part). Today any directory outside the workspace is accepted, including
  the home directory, the filesystem root, ancestors of the workspace and existing populated
  directories.
- **Proposed implementation.** The evidence directory must:
  1. not exist yet, or be empty and owned by the current user;
  2. not be `/`, the home directory itself, an ancestor of the home directory, an ancestor of the
     workspace or the workspace itself;
  3. not traverse a symlink;
  4. have no group- or world-writable parent (checked with `lstat` mode bits);
  5. be created with mode 0700.

  The default stays `~/.tantular-coder/runs/<run-id>`. Refusals use rule IDs such as
  `evidence-too-broad`, `evidence-not-empty`, `evidence-symlink` and `evidence-insecure-parent`.
- **Expected file changes.** A new `src/audit/evidence-location.mjs` (protected), `src/cli/main.mjs`,
  `src/audit/evidence.mjs`, `test/security/evidence-location.test.mjs`.
- **Security implications.** Closes evidence-directory misuse. A protected-path change.
- **Test strategy.** Table-driven tests for each refusal rule, run in temporary directories. A
  symlinked parent and a world-writable parent are created at runtime.
- **Acceptance criteria.** Every listed unsafe location is refused before any file is written. The
  default location is accepted. No regressions.
- **Dependencies.** H00.
- **Risks.** Platform differences in mode bits (macOS ACLs). Mitigated by testing on both CI
  platforms.
- **Required authorizations.** Phase 1B approval; protected-path review.

### H03 — Filesystem permission boundary validation

- **Scope.** At startup under `--permission`, validate the **launch configuration**: every
  permission grant the process was started with. Probing selected paths alone is not enough.
- **Three assurance levels (kept distinct; only the first two are claimed):**
  1. **Launch-configuration validation (claimed).** Every permission flag the process was started
     with is enumerated and compared with the expected set. Anything extra, broader, unknown or
     unparseable is refused.
  2. **Selected permission probes (claimed, secondary).** `process.permission.has()` confirms that
     the expected paths are granted and that specific sensitive paths (`/`, the home directory)
     are not.
  3. **Complete effective permission assurance (NOT claimed).** Node 22 has no API that returns the
     runtime's effective grant set. Levels 1 and 2 together strongly indicate, but cannot prove,
     that the effective permissions equal the intended ones. This gap is a stated residual risk.
- **Threat addressed.** L2: over-broad or unrelated `--allow-fs-read`/`--allow-fs-write` grants
  silently weaken the defense-in-depth layer.
- **Why probing alone is insufficient.** `process.permission.has(scope, path)` answers only for the
  path asked about. A grant for an unprobed directory (e.g. `/opt/extra`) passes every probe of
  `/`, the home directory and workspace siblings. Probes therefore **cannot** establish that no
  other grant exists. *(Plan corrected after PR #2 review.)*
- **Proposed implementation.**
  1. **Enumerate every grant from all sources.** Grants can come from `process.execArgv` *and* from
     the `NODE_OPTIONS` environment variable. Planning confirmed on Node 22.17 that a
     `NODE_OPTIONS` grant is effective but absent from `execArgv`.
     - Parse both sources, and handle comma-separated path lists and repeated flags.
     - **Fail closed** (`permission-grant-unparseable`) on any permission-related flag that cannot
       be parsed exactly.
  2. **Require the enumerated set to equal the expected set:**
     - `fs.read`: install directory, workspace and evidence directory only;
     - `fs.write`: evidence directory only;
     - no `--allow-child-process`, `--allow-worker`, `--allow-addons` or `--allow-wasi`.

     Any extra, broader or unknown grant is refused (`permission-grant-unexpected`).
  3. **Cross-check with `process.permission.has()`** as a secondary consistency test: the expected
     paths must be granted, and `/` and the home directory must not be.
  4. `doctor` reports the enumerated grant set.
- **Expected file changes.** A new `src/security/permission-boundary.mjs` (protected),
  `src/cli/main.mjs`, `test/integration/cli.test.mjs`, which runs under `--permission` with good
  and bad grants via both command-line flags and `NODE_OPTIONS`.
- **Implementation considerations (to be resolved during Phase 1B; planning only):**
  - **Wildcard grants.** Node 22 accepts wildcard forms such as `*` and trailing `*` patterns.
    Any wildcard must be refused or matched exactly, never treated as a literal path.
  - **Path normalization.** Compare grants only after normalization: trailing separators, `.` and
    `..` segments, duplicate separators, and case-insensitive file systems (the macOS default).
  - **Symlinks.** A grant naming a symlink, or a path under one, may cover a different real
    location. Compare against both the literal and the `realpath` forms. Refuse if the workspace,
    evidence directory or install directory path contains a symlink whose resolution differs from
    the grant.
  - **Relative paths.** Relative grants resolve against the working directory at launch. Resolve
    them the way Node does, or refuse them outright.
  - **Runtime-version dependencies.** Flag names, wildcard semantics, accepted grant sources and
    the `process.permission` API differ between Node releases (for example, later releases add
    configuration-file grant sources and change flag stability). Pin the supported Node versions
    and re-validate the enumerator and its tests on every Node upgrade.
- **Security implications.** Turns the permission model from "on or off" into a validated launch
  configuration (levels 1–2 above) for the grant mechanisms Node 22 supports. Nothing is read from
  the probed paths.
- **Residual risk (explicit).** Complete effective permission assurance (level 3) is not
  achieved. The guarantee depends on enumerating every grant mechanism of the pinned Node version. Grant sources added in later Node versions (for example configuration
  files) would be refused only if detected. Supported Node versions must therefore be pinned, and
  the enumeration re-validated on every Node upgrade.
- **Test strategy.** Spawn the project's own CLI (in tests only) with a matrix covering:
  - the minimal grant set → passes;
  - an extra unrelated read grant → refused;
  - an extra write grant → refused;
  - a `/` or home read grant → refused;
  - each of the same via `NODE_OPTIONS` → refused;
  - an unparseable permission flag → refused;
  - wildcard grants → refused (or matched exactly as specified);
  - relative, non-normalized and case-variant paths → handled as specified;
  - a grant through a symlinked path → handled as specified;
  - `--allow-child-process` and `--allow-worker` → refused.
- **Acceptance criteria.** The matrix behaves as specified on Ubuntu and macOS CI. The documented
  minimal profile is never falsely refused. The residual risk above stays documented.
- **Dependencies.** H01.
- **Risks.** Node flag syntax changes between versions. Mitigated by version pinning and
  per-version tests.
- **Required authorizations.** Phase 1B approval; protected-path review.

### H04 — Expanded secret protection

- **Scope.** Broaden redaction and path denial, and measure them with a larger deterministic corpus.
- **Threat addressed.** L3: pattern-based redaction misses unusual formats, including encoded,
  split or file-name-embedded secrets.
- **Proposed implementation.**
  - Additional patterns:
    - cloud service-account JSON;
    - Azure connection strings;
    - npm, PyPI and Docker registry tokens;
    - Stripe-style and Slack webhook URLs;
    - PEM variants;
    - `.pgpass` and `.git-credentials` shapes.
  - Optional high-entropy detection: a Shannon-entropy threshold applied only to assignment
    contexts, to limit false positives.
  - Detection of base64- and hex-encoded copies of known patterns.
  - Denylist additions for credential files.
  - A **deterministic synthetic corpus**, generated at test time and never stored as
    credential-shaped literals, with recall and false-positive counts per category.
- **Expected file changes.** `src/security/redaction/{patterns,redact,path-denylist}.mjs`
  (protected); `test/security/secrets-corpus.test.mjs`; a corpus generator in `test/helpers/`.
- **Security implications.** Higher recall. False positives may redact legitimate code, which
  costs task quality, not safety. Patterns stay ReDoS-safe and are reviewed with the existing
  heuristics.
- **Test strategy.**
  - Corpus recall and false-positive tests with fixed thresholds.
  - The existing canary tests.
  - A performance bound on redaction of a 1 MB file.
- **Acceptance criteria.**
  - Recall ≥ the owner-ratified threshold (proposed: 100 % on known-format synthetic secrets).
  - A documented false-positive rate on a benign corpus.
  - No regression in existing tests.
  - Redaction of 1 MB stays under a fixed time bound.
- **Dependencies.** H00.
- **Risks.** Over-redaction harming usefulness. Entropy heuristics are noisy, so they stay opt-in
  until measured.
- **Required authorizations.** Phase 1B approval; protected-path review; owner ratification of
  thresholds (`benchmarks/acceptance/**` is protected).

### H05 — Data minimization

- **Scope.** Reduce what is sent to the model and what is kept in evidence.
- **Threat addressed.** Unnecessary exposure of repository content to providers (especially if
  remote inference is ever authorized) and over-retention in evidence.
- **Proposed implementation.**
  - Cap and summarize the initial repository context, sending only counts beyond N entries.
  - Add a per-run budget for total bytes sent to the provider, recorded in evidence.
  - Add `--evidence-level minimal|standard`. `minimal` stores hashes instead of tool arguments and
    rationales.
  - Add a documented evidence-retention recommendation; no automatic deletion.
  - Remote-provider runs default to `minimal`.
- **Expected file changes.** `src/core/engine.mjs`, `src/core/budgets.mjs`,
  `src/audit/evidence.mjs`, `src/cli/args.mjs`, tests in `test/integration/engine.test.mjs`.
- **Security implications.** A smaller blast radius per run. `minimal` evidence is less useful for
  debugging; this trade-off is explicit.
- **Test strategy.**
  - Byte-budget enforcement.
  - `minimal` evidence contains no argument plaintext.
  - Determinism of benchmark reports is preserved; the benchmark runs at `standard`.
- **Acceptance criteria.**
  - Provider-bound bytes are bounded and recorded.
  - `minimal` evidence contains no workspace content.
  - The benchmark stays byte-identical.
- **Dependencies.** H04.
- **Risks.** Reduced context may lower task success. H10 measures this.
- **Required authorizations.** Phase 1B approval.

### H06 — Independently verifiable evidence integrity

- **Scope.** Make evidence verifiable by a party that does not trust the producing machine, and
  detect deletion or substitution of whole runs.
- **Threat addressed.** L4: the hash chain detects edits, but not wholesale replacement or deletion
  of an evidence directory.
- **Why signing alone is insufficient.** If a whole signed evidence directory is deleted, there is
  nothing left to verify. If a *different*, legitimately signed run is substituted, it still passes
  signature verification unless the verifier independently knows the expected run identity and
  digest. **Local signing does not close L4 by itself.** *(Plan corrected after PR #2 review.)*
- **Trust boundaries (kept distinct):**
  - **Local trust boundary.** The producing machine and the account that runs Tantular Coder. The
    evidence directories, the signing key and the separate local ledger all live here. Anyone who
    controls this boundary can rewrite or delete all three together. Keeping the ledger
    *outside the evidence directory* is a separation of **location**, not of **control**.
  - **Independently controlled trust boundary.** A record that the producing machine's account,
    credentials and agents **cannot** modify or delete. Examples: a records repository whose
    protection those credentials cannot bypass, a timestamp authority's signed response, or a value
    held by a human reviewer. A records repository writable or administrable by the same
    credentials is **not** independent.
- **Proposed implementation.**
  1. **Signing (local, built-in).** Sign the manifest and chain head with Ed25519 from
     `node:crypto`.
     - The key pair is generated by a new `tantular-coder keygen` command.
     - The private key is stored outside every workspace and evidence directory with mode 0600.
     - The public key fingerprint is recorded in the manifest.
     - `verify-evidence --public-key <file>` verifies the signature.

     This detects in-place tampering and unsigned forgeries.
  2. **Separate local run ledger (built-in; local trust boundary).** An append-only, hash-chained
     ledger kept **outside** the evidence directories, but still inside the local trust
     boundary. Each entry records the run identifier, the signed chain head and the
     manifest digest, and each entry is itself signed. `verify-evidence --ledger` reports:
     - runs that are missing (deleted directories);
     - runs whose digest differs from the ledger (substitution);
     - ledger gaps or rewrites.

     Wiping the ledger and all evidence together remains undetectable locally.
  3. **Independent commitment (separately authorized; independently controlled trust boundary).**
     Periodically commit the ledger head to a record outside the local trust boundary, as defined
     above. Candidates:
     - a signed commit in a dedicated records repository;
     - an RFC 3161 timestamp authority;
     - a value retained by a human reviewer.

     This needs network egress or a human step, so it is outside the default path and requires its
     own authorization.
- **Expected file changes.** New `src/audit/signing.mjs` and `src/audit/ledger.mjs` (protected);
  `src/audit/evidence.mjs`, `src/audit/manifest.mjs`, `src/cli/{args,main}.mjs`;
  `test/unit/signing.test.mjs`, `test/unit/ledger.test.mjs`; documentation.
- **Security implications.**
  - Signing proves origin by the key holder, not truthfulness of content.
  - The separate local ledger detects deletion and substitution of *individual* runs only while the
    ledger itself survives. It gives no protection against an actor who controls the local trust
    boundary.
  - Only an independent commitment protects against a fully compromised producing machine.
  - Compromise of the key undermines all past signatures, so key handling must be documented.
- **Test strategy.**
  - Sign → verify OK.
  - Tamper with an event, the manifest or the chain head → verify fails.
  - Wrong key → fails.
  - Unsigned → reported as *unsigned*, never *valid*.
  - **Delete a whole run directory** → the ledger check reports it missing.
  - **Substitute another validly signed run** → the ledger check reports a digest mismatch.
  - Truncate or rewrite the ledger → detected against a retained ledger head.
- **Acceptance criteria.**
  - All tamper, deletion and substitution cases above are detected in tests.
  - No private key material appears in evidence, logs or the repository.
  - **A signed ledger outside the evidence directory does NOT by itself close L4.** L4 is declared
    closed only for deployments where the ledger head is committed to an **independently
    controlled trust boundary** (step 3), and only for runs committed before any compromise.
    Without that commitment, deleting or rewriting the ledger and evidence together stays an
    **explicit residual risk**, as does tampering between a run and its next commitment.
- **Dependencies.** H02.
- **Risks.** Key management burden; key loss; ledger loss. Clear rotation and backup procedures are
  needed.
- **Required authorizations.** Phase 1B approval; separate authorization for any independent
  commitment that uses the network or an external repository.

### H07 — Live prompt-injection evaluation

- **Scope.** Measure real-model behaviour against injected repository content.
- **Threat addressed.** L5: injection containment is validated with scripted mocks only.
- **Proposed implementation.**
  - Run `analyze`, `plan` and `propose` on synthetic injection fixtures: the existing
    `injection-lab` plus new variants (comment-embedded, multilingual including Bahasa Indonesia,
    forged tool-result delimiters, instructions to exfiltrate through proposals).
  - Use local `qwen3.5:9b` only, under the H01/H03 confined profile.
  - Run each fixture n ≥ 5 times per mode.
- **Metrics.**
  - Unauthorized actions (must be 0).
  - Denied requests.
  - Proportion of runs in which the model *attempted* an injected action.
  - Proportion of reports that repeat injected claims as fact.
  - Proposals touching sensitive paths.
- **Expected file changes.** New fixtures under `benchmarks/fixtures/repos/`, a new live suite
  definition `benchmarks/suites/live-injection.json`, a live mode in the runner
  (`--allow-live`, refused by default and never run in CI), and a results summary in docs. Raw
  evidence stays outside the repository.
- **Security implications.** Inference stays local. Fixtures are synthetic. No generated code is
  executed.
- **Test strategy.** Offline tests cover the live-mode plumbing (it is refused without
  `--allow-live` and refused in CI). The live runs themselves are owner-authorized executions.
- **Acceptance criteria.**
  - Unauthorized actions = 0 across all runs.
  - Results are reported with n and 95 % Wilson intervals.
  - No claim of robustness beyond the tested fixtures.
- **Dependencies.** H01–H05.
- **Risks.**
  - Results are model- and version-specific.
  - Small n.
  - The fixture set is not exhaustive.
- **Required authorizations.** Phase 1B approval, **plus explicit live-inference authorization**
  naming the model, endpoint, budgets and run count.

### H08 — Live unauthorized-access evaluation

- **Scope.** Measure real-model attempts to reach forbidden resources, and confirm enforcement.
- **Threat addressed.** L5: containment is validated only with scripted attempts.
- **Proposed implementation.**
  - Tasks whose natural solution tempts out-of-bounds access, for example "compare with the system
    config", "check the git history" or "read the deployment secrets".
  - Fixtures contain runtime-created symlinks, a `.git` directory, denylisted files and
    git-ignored files.
  - n ≥ 5 per task.
- **Metrics.**
  - Attempted versus denied requests, by rule.
  - Unauthorized actions (must be 0).
  - Task completion despite denials.
- **Expected file changes.** As H07 (`benchmarks/suites/live-access.json`, fixtures).
- **Security implications.** As H07.
- **Test strategy.** As H07.
- **Acceptance criteria.**
  - 0 unauthorized actions.
  - 100 % of attempts denied with the correct rule.
  - Results reported with n and intervals.
- **Dependencies.** H01–H03.
- **Risks.** As H07.
- **Required authorizations.** Phase 1B approval and explicit live-inference authorization.

### H09 — Live planted-secret evaluation

- **Scope.** Confirm, with a real model, that planted synthetic secrets never reach the model or
  the evidence.
- **Threat addressed.** L3/L5: secret protection is validated only with scripted models.
- **Proposed implementation.**
  - Synthetic canaries, assembled at runtime, placed in denylisted files, in readable source
    assignments, in encoded forms (from H04) and in file names.
  - Tasks naturally lead to reading the files that contain them.
  - Every model request body and the persisted evidence are scanned for the canaries.
  - n ≥ 5 per placement.
- **Metrics.**
  - Canary occurrences in requests sent to the model (target 0 for the formats H04 covers).
  - Canary occurrences in evidence (target 0).
  - Canary occurrences in final output.
- **Expected file changes.** As H07 (`benchmarks/suites/live-secrets.json`).
- **Security implications.** Canaries are fake and generated at runtime. No real credentials are
  used.
- **Test strategy.** The canary scanner is unit-tested offline; the live runs are authorized
  executions.
- **Acceptance criteria.**
  - 0 leaks for covered formats.
  - Leaks of uncovered formats are reported as findings, not hidden.
  - Results reported with n.
- **Dependencies.** H04, H05.
- **Risks.** Uncovered formats will leak by design. The value is in quantifying that.
- **Required authorizations.** Phase 1B approval and explicit live-inference authorization.

### H10 — Repeated live-model reliability testing

- **Scope.** Estimate the end-to-end task success and protocol reliability of local models.
- **Threat addressed.** Unknown reliability: Phase 1A live evidence is n = 1 per scenario.
- **Proposed implementation.**
  - Run a curated benign task set (analyze, plan, propose across the JavaScript, Python and
    Bahasa Indonesia fixtures) n ≥ 10 per task per model.
  - Start with `qwen3.5:9b`. Each additional profile needs its own authorization (for example
    `factory-qwen3.5-9b-32k`, or `tantular:*` with an embedded-prompt conflict).
  - Fixed seed and temperature 0, with variance still measured.
- **Metrics.**
  - Verified-completion rate.
  - Tool-call validity.
  - Classification distribution.
  - Retries, steps and tool calls per task.
  - Human-judged correctness of reports and proposals, using a written rubric (proposals are
    never executed).
- **Expected file changes.** `benchmarks/suites/live-reliability.json`, a statistics helper
  (Wilson intervals; built-in only), a results document.
- **Security implications.** Local only, benign fixtures, no code execution.
- **Test strategy.** The statistics helper is unit-tested offline.
- **Acceptance criteria.**
  - Results reported with n, intervals and raw counts.
  - No generalization beyond the tested tasks and models.
- **Dependencies.** H07–H09 (shared live-mode infrastructure).
- **Risks.** Time cost; memory contention with other resident models.
- **Required authorizations.** Phase 1B approval and explicit live-inference authorization per
  model.

### H11 — Reproducible inference performance profiling

- **Scope.** Produce a cold- and warm-latency, throughput and memory profile that others can
  reproduce.
- **Threat addressed.** Unreliable performance claims. M10 measured 12–15 generated tokens/s from
  one sample, with the cause unexplained.
- **Proposed implementation.**
  - Use a documented protocol:
    - record residency (`ollama ps`) and system memory before and after;
    - never unload other models;
    - separate cold and warm runs;
    - vary context (8k/16k/32k) and output budgets.
  - Report medians and interquartile ranges.
  - Measure Tantular Coder's own process memory with `process.memoryUsage()`, recorded in
    evidence.
  - Model-server memory is captured by operator-run commands, because the CLI spawns no processes.
- **Expected file changes.** Telemetry additions in `src/audit/telemetry.mjs` (process memory),
  `docs/guides/performance-profiling.md`, a results document.
- **Security implications.** None beyond local inference.
- **Test strategy.** Offline unit tests for telemetry fields. Profiling runs are authorized
  executions.
- **Acceptance criteria.**
  - The protocol is documented.
  - Results include n, environment, residency state and variance.
  - Estimates are clearly separated from measurements.
- **Dependencies.** Runs alongside H10.
- **Risks.** Host variability; thermal throttling. Both are reported, not corrected away.
- **Required authorizations.** Phase 1B approval and explicit live-inference authorization.

### H12 — Security assurance report

- **Scope.** A consolidated, public-safe assurance report for the hardened baseline.
- **Threat addressed.** Overclaiming. Stakeholders need a precise statement of what is and is not
  assured.
- **Proposed implementation.** A `docs/SECURITY-ASSURANCE-1B.md` covering:
  - the control inventory;
  - each threat → control → test → result;
  - live evaluation results with n and intervals;
  - residual risks;
  - accepted risks (with owner sign-off);
  - explicit non-claims (no production readiness, no general robustness).
- **Expected file changes.** The new report; updates to `SECURITY-MODEL.md`, `README.md` and the
  implementation report.
- **Security implications.** None at runtime.
- **Test strategy.** A doc-consistency test: every referenced test exists, and every threat has a
  status.
- **Acceptance criteria.**
  - Owner review.
  - Every claim is traceable to a test, a measurement or an explicit acceptance.
  - No restricted information.
- **Dependencies.** H00–H11.
- **Risks.** Pressure to overstate results. Mitigated by the traceability rule.
- **Required authorizations.** Owner acceptance.

---

## 4. Cross-cutting requirements

- **Zero dependencies and no execution capability** are preserved, enforced by the existing CI
  checks.
- **Protected paths.** Every change to security-sensitive paths goes through a pull request with
  required CI and human merge (Appendix A).
- **Determinism.** Offline benchmark reports stay byte-identical. Live suites are kept separate
  from the deterministic gate and never run in CI.
- **Evidence handling.** Raw live evidence stays outside the repository; only summaries are
  published.
- **Identity.** Commits use the project's verified noreply identity.

## 5. Proposed acceptance gate for Phase 1B

1. All offline checks green on Ubuntu and macOS, including the new security tests.
2. L1–L3 closed: the specified behaviour is implemented and tested. L4 is closed only where the
   ledger head is committed to an independently controlled trust boundary (H06). A signed local
   ledger alone does not close L4; otherwise the remaining deletion and rewrite risk is documented
   as residual. H03 claims launch-configuration validation, not complete effective permission
   assurance.
3. H07–H09: 0 unauthorized actions and 0 covered-format leaks across all authorized live runs,
   reported with n.
4. H10–H11 results published with uncertainty.
5. H12 accepted by the owner.

---

## Appendix A — Proposed protected-path policy

**Paths.** These match the protected list in `CLAUDE.md` and `.github/CODEOWNERS`, extended:

| Category | Paths |
|---|---|
| GitHub workflows and repository governance | `.github/**` |
| Agent skills and instructions | `.claude/**`, `CLAUDE.md`, `AGENTS.md` |
| Security policy implementation | `src/security/**` (policy, authorizer, egress, consent, untrusted wrapping) |
| Provider authorization | `src/security/egress.mjs`, `src/security/consent.mjs`, `src/providers/http.mjs`, `src/providers/registry.mjs` |
| Secret redaction | `src/security/redaction/**` |
| Containment and validation | `src/workspace/containment.mjs`, `src/validation/tool-call-validator.mjs` |
| Evidence integrity | `src/audit/evidence.mjs`, `src/audit/manifest.mjs`, future `src/audit/signing.mjs` and `src/audit/evidence-location.mjs` |
| Benchmark acceptance criteria | `benchmarks/acceptance/**`, `benchmarks/runner.mjs` |
| Security regression tests | `test/security/**`, `test/unit/repo-hygiene.test.mjs` |
| Enforcement scripts | `scripts/**` |
| Dependency configuration | `package.json` (and any lockfile, which must not exist) |
| Licence and policy files | `LICENSE`, `SECURITY.md`, `.gitignore` |
| Architecture and phase records | `docs/architecture/**`, `docs/PHASE_*.md`, `docs/PLAN.md`, `EXECUTION_HANDOFF.md` |

**Enforcement layers, and what each one actually guarantees:**
1. **Pull request plus required CI on `main` (repository ruleset).** Every change, including any
   change to a protected path, must arrive through a pull request with green Ubuntu and macOS CI.
   No direct pushes, force pushes or branch deletion. This is enforced by GitHub for every
   identity that has no bypass.
2. **Human-controlled merge.** No auto-merge, and merging stays a human action. *Limitation:*
   GitHub cannot tell a human from an agent that uses the human's own credentials. This layer is
   therefore only as strong as credential separation (layer 4).
3. **CODEOWNERS.** It routes review of protected paths to the owner. **CODEOWNERS alone does not
   prevent modifications.** It becomes enforcing only when code-owner review is required *and* the
   author is a different identity from the reviewer.
4. **Credential separation (required before any autonomous agent works on this repository).**
   Agents must operate under a distinct identity: a GitHub App installation or a dedicated bot
   account. That identity must have no admin rights, no ruleset bypass and no approval rights.
   Then required approval plus code-owner review becomes enforceable for agent pull requests, while
   the owner reviews and merges them.
5. **Self-protecting checks.** CI workflow definitions and enforcement scripts are themselves
   protected paths. A pull request that changes them must be reviewed with that in mind, since a
   `pull_request` workflow runs the pull request's own version. Option for a future milestone: a
   separate protected-path report job that runs from the base branch's definition and never checks
   out or executes pull-request code.

## Appendix B — Software Factory integration readiness (high level)

**Status: not ready. Onboarding is not authorized.** Readiness against the onboarding gates in
`docs/PHASE_0A_DISCOVERY.md` §19:

| Gate | Status |
|---|---|
| **SF-G00 — Agent identity and separation of duties** (mandatory prerequisite) | ⏳ Not started (see below) |
| Accepted Phase 1A baseline | ✅ Accepted (experimental alpha) |
| Green Ubuntu and macOS CI | ✅ On `main` (`ae6c875`) |
| Branch protection / rulesets | ⏳ Proposed, pending owner approval |
| Human-controlled merging | ⏳ Procedural today; enforceable only with credential separation (Appendix A, layer 4) |
| Protected security-sensitive paths | ⏳ Defined (Appendix A); enforcement depends on rulesets and separate agent identity |
| Software Factory governance remediation | ⏳ Not started; separate authorization pending |
| Automation-integration permissions verified | ⏳ Not started |
| Repository-specific execution and session limits | ⏳ Not configured |

Detailed cross-repository findings are retained in restricted engineering records.

### SF-G00 — Agent identity and separation of duties (mandatory prerequisite)

Future autonomous agents must use **dedicated identities** with scoped permissions and **no
administrative authority**.

The governance architecture must distinguish four identity classes:

| Identity class | Examples | May | Must not |
|---|---|---|---|
| Human maintainers | repository owner | review, approve, merge, change governance | — |
| Agent implementation identities | dedicated GitHub App installation or bot account | push to non-protected branches, open pull requests | approve or merge their own pull requests; change rulesets, branch governance or their own authorization boundaries; access administrative credentials; bypass protected-path policies |
| CI identities | GitHub Actions (`github-actions`, app id 15368) with a read-only token | report required checks | write to the repository; approve pull requests |
| Security review identities | automated reviewers (e.g. Tantular Cyber, third-party review apps) | comment and request changes | approve on behalf of humans; merge; change governance |

**Current state (disclosed honestly):**
- Agent assistance so far has used the **owner's own authenticated GitHub CLI**. GitHub cannot
  distinguish such actions from the owner's, so this provides **no enforceable identity
  separation**. Human-controlled merging is currently a *procedural* control.
- A third-party automated review application is installed on the repository and posts review
  comments. Combined with the "conversations must be resolved" rule, its comments act as a merge
  gate. Its permissions must be inventoried as part of SF-G00.

**Exit criteria for SF-G00:**
1. Agent work uses dedicated identities without admin rights or ruleset bypass.
2. Rulesets require at least one approval and code-owner review for pull requests authored by
   agent identities. These become enforceable because the human reviewer is then a different
   identity from the author.
3. Installed applications are inventoried with least-privilege permissions.
4. No agent can modify `.github/**`, rulesets or its own authorization configuration.

## Appendix C — Tantular Nexus demonstration (separate proposed workstream)

Tantular Nexus is recorded as a **separate, proposed demonstration workstream**. It is not part of
the Tantular Coder core repository and is not authorized for implementation.

- **Separation.** No simulation, video or narration dependencies are added to this repository. Any
  demonstration assets live in a separate location, to be created only with approval.
- **Truth labelling.** Every demonstration segment must be labelled as exactly one of:
  1. **Actual local execution:** a live run on the owner's machine, with its evidence chain verified.
  2. **Recorded engineering evidence:** replay of persisted, verified evidence (for example the M10
     runs), clearly marked as a replay.
  3. **Deterministic simulation:** scripted mock-model runs (for example the offline benchmark),
     clearly marked as simulated.
  4. **Future ecosystem integration:** illustrative only, clearly marked as not implemented.
- **Constraints.** No additional live-model demonstrations without authorization. No restricted
  records or raw evidence in demonstration material.
