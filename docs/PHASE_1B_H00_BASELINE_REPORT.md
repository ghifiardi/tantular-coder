# Tantular Coder — Phase 1B H00 Baseline and Threat-Model Refresh Report

| Field | Value |
|---|---|
| Milestone | H00: threat model refresh and engineering preflight (Phase 1B) |
| Status | **Accepted by the owner (2026-12-13).** Published through a dedicated documentation pull request. H01 is authorized after that pull request is merged; H02–H12 are on hold. |
| Baseline | Release `v0.1.0-alpha` at commit `750f917dde3afe71759587a518602dc25a5b0023` |
| Date | 2026-12-13 |
| Authority | `docs/PHASE_1B_SECURITY_HARDENING_PLAN.md` (H00) and the owner's H00-only authorization |

> **Claims discipline.** Every result below is offline and deterministic. No live inference ran;
> Ollama was not contacted; no generated code was executed. The behaviour checks in §7.3 used the
> project's own model-free commands against throwaway directories.
>
> **Disclosure.** Following the owner's responsible-disclosure decision, this report describes the
> new findings at the level of boundary, precondition, impact and assigned milestone. Detailed
> reproduction steps and raw observations are kept in restricted engineering records until
> remediation and disclosure review.

---

## 1. Executive summary

- The published baseline is intact. Local `main`, remote `main` and the `v0.1.0-alpha` tag all
  resolve to `750f917`, and the working tree was clean before H00 started.
- Offline regression is unchanged:
  - static checks pass;
  - 119/119 baseline tests pass;
  - 24/24 benchmark tasks pass, and the report is byte-identical to the Phase 1A baseline.
- With the H00 changes applied, 123/123 tests pass (four new doc-consistency tests).
- **Threat model refreshed.** `docs/SECURITY-MODEL.md` gains §4b:
  - status exceptions for T1–T23;
  - eleven new or revised threats, T24–T34, each with an explicit status (implemented, partial,
    planned (Hxx), open or accepted);
  - stale cross-walk rows corrected.

  A new test, `test/unit/security-model-doc.test.mjs`, keeps every threat traceable to an
  existing test, or to an explicit status and an existing milestone.
- **Previously unrecorded gaps were found and are now documented:**
  - **T26:** on case-insensitive file systems, operator-supplied paths are not canonicalised for
    case. This weakens the home-directory refusal and the evidence-outside-workspace check.
    Model output and repository content cannot trigger it.
  - **T27:** evidence verification does not require a complete, sealed run record, and does not
    bind every manifest field.
  - **T25:** a pre-populated evidence directory is accepted. This was already planned in H02.

  None was fixed in H00, which is documentation only. Each is assigned to a milestone.
- **Recommendation:** authorize **H01 (secure-by-default execution)** as planned. Fix T26 together
  with H02. The decisions needed are listed in §14–§15.

## 2. Baseline commit and release verification

| Check | Result |
|---|---|
| Remote `main` | `750f917dde3afe71759587a518602dc25a5b0023` |
| Local `main` | same commit; 0 ahead, 0 behind |
| Tag `v0.1.0-alpha` (local and remote) | resolves to `750f917…`; unchanged |
| Release | GitHub pre-release "Trusted Agentic Engineering Core"; not modified |
| Licence | Apache-2.0: `LICENSE` text unchanged; `package.json` `license` field present |

## 3. Local and remote repository status

- The working tree was clean before H00.
- H00 work is on the dedicated documentation branch `docs/phase-1b-h00-threat-model`, created
  from `750f917`. The local branch `feat/phase-1b-security-hardening` is reserved for H01 and will
  be re-based on `main` after this documentation pull request is merged.
- **H00 changes:**
  - modified: `docs/SECURITY-MODEL.md`;
  - new: `test/unit/security-model-doc.test.mjs`;
  - new: `docs/PHASE_1B_H00_BASELINE_REPORT.md` (this report).
- No other files were touched. `main`, the tag, the workflows and the rulesets were not modified.

## 4. Runtime and environment inventory

| Item | Value |
|---|---|
| Local runtime | Node.js v22.17.0 on macOS, Apple silicon (arm64); case-insensitive default file system |
| CI runtime | Node.js 22.17.0 on `ubuntu-latest` and `macos-latest` |
| Declared engine | `"node": ">=22.17.0"` |
| Dependencies | none; `scripts/check-zero-deps.mjs` passes |
| Import restrictions | `scripts/check-forbidden-imports.mjs` passes (46 files). Banned in `src/`, `bin/` and `benchmarks/runner.mjs`: `child_process`, `worker_threads`, `vm`, `net`, `dgram`, `cluster`, `http`, `https`, `http2`, `inspector`, `repl`, `wasi`, `eval`, `new Function` and `process.binding`. `fetch` is allowed only in `src/providers/http.mjs` |
| CI workflow | read-only token; Actions pinned to verified full SHAs (checkout v7.0.1, setup-node v7.2.0, node24 action runtime); credentials not persisted; no caching |
| Required checks on `main` | `ci (ubuntu-latest)` and `ci (macos-latest)` from the GitHub Actions app; branch must be up to date |
| Governance | Active `main` ruleset (pull requests, required CI, conversation resolution, no force push or deletion, no bypass; 0 approvals as a temporary single-maintainer exception). Active `v*` tag ruleset (no update or deletion). Auto-merge disabled |

**Changes since the Phase 1A acceptance (`ae6c875`):**
- The CI Actions were upgraded to node24-runtime releases.
- Two rulesets were created.
- The `v0.1.0-alpha` tag and pre-release were published.
- The Phase 1B plan was merged.
- An automated third-party reviewer comments on pull requests.

The application source, tests, runtime version and dependency policy are unchanged.

## 5. Offline regression results

| Check | Result |
|---|---|
| `node --check bin/tantular-coder.mjs` | OK |
| `node scripts/check-zero-deps.mjs` | OK |
| `node scripts/check-forbidden-imports.mjs` | OK (46 files) |
| Test suite, baseline (`750f917`) | **119 tests, 119 pass, 0 fail, 0 skipped** (about 4 s) |
| Test suite, with H00 changes | **123 tests, 123 pass, 0 fail, 0 skipped** (+4 doc-consistency tests) |

Negative check: the new doc-consistency test fails, as intended, when the document cites a missing
test file, names an unknown milestone, or uses an invalid status. Each mutation was restored
afterwards.

## 6. Benchmark results and reproducibility

- `node benchmarks/runner.mjs --provider mock --suite offline --check` gives **24/24 passed;
  acceptance check passed**.
- Results:
  - tool-call validity 81.1 % (37 emitted, 7 deliberately invalid);
  - 11 policy denials;
  - 0 unauthorized actions;
  - 0 workspace modifications;
  - 0 secret leaks.
- All 8 required classification states were exercised.
- **Reproducibility:** three runs (two before and one after the H00 changes) produced reports that
  are byte-identical to each other and to the Phase 1A baseline report. All share the same SHA-256
  prefix, `4f3444f7134a9f20`.

## 7. Security control inventory

### 7.1 Enforced controls (unchanged from Phase 1A)

| Area | Control | Location |
|---|---|---|
| Authority | The model is an untrusted planner. All decisions are deterministic code; consent cannot come from model or repository sources | `src/security/policy/*`, `src/security/consent.mjs` |
| Tool safety | Closed tool registry (read and propose only); per-mode allowlists; strict schemas; batch invalidation | `src/tools/*`, `src/validation/tool-call-validator.mjs` |
| Containment | Traversal rejection; per-component `lstat` symlink refusal; realpath containment; hard-link refusal; `O_NOFOLLOW` with identity re-check | `src/workspace/containment.mjs` |
| Secrets | Path denylist; git-ignored files excluded; pattern and field redaction before model and evidence | `src/security/redaction/*` |
| Egress | Single `fetch` site; origin allowlist; redirects refused; locality classification; scoped consent | `src/providers/http.mjs`, `src/security/egress.mjs` |
| Budgets | Hard caps (steps 10, tool calls 20, 300 s); read-byte, file-size and search limits; bounded discovery (depth 12, 5,000 entries) | `src/core/budgets.mjs`, `src/workspace/discovery.mjs` |
| Integrity | Redacted, SHA-256 hash-chained evidence outside the workspace; `verify-evidence` | `src/audit/evidence.mjs` |
| No execution or apply | No write, shell or execute tools; proposals go to evidence only, flagged when sensitive | `src/tools/propose-patch.mjs`, `src/patch/sensitive-paths.mjs` |
| Defense in depth | Optional Node permission model (`--require-permission-model`) | `src/cli/main.mjs` |
| Supply chain | Zero dependencies; forbidden imports; SHA-pinned CI | `scripts/*`, `.github/workflows/ci.yml` |

### 7.2 Principles re-affirmed for Phase 1B

- The model never grants permissions.
- Policy is independent of model output.
- Repository content, tool results and model output are untrusted.
- The Node permission model is defense in depth, **not a sandbox**.
- Launch-configuration validation is **not** complete verification of effective permissions.
- Pattern-based redaction is **not** a guarantee against secret leakage.
- Local signatures and hash chains are **not** independent anchoring.
- Scripted-model tests are **not** live adversarial assurance.
- Generated code is never executed, and patches are never applied automatically.

### 7.3 H00 behaviour checks (offline)

| Finding | Affected boundary | Precondition | Impact | Assigned |
|---|---|---|---|---|
| T26 | Workspace scope refusal (T3); evidence-outside-workspace (T10) | Operator-supplied path on a case-insensitive file system | The checks are weaker than documented; evidence could be placed inside the workspace | H02 |
| T27 | Evidence verification (T10) | Write access to the evidence directory | Some removals and manifest edits are not detected | H06 |
| T25 | Evidence location (T10) | Operator-supplied, pre-populated directory | Evidence is mixed with unrelated files | H02 |

None of these can be triggered by model output or repository content. Until remediation, the
mitigations are: supply paths exactly as they exist on disk; use a new, empty evidence directory;
and protect evidence directories from other writers.

## 8. L1–L5 residual-risk assessment

| | L1: secure-by-default enforcement | L2: over-broad grants | L3: secret protection and data minimization | L4: independently verifiable evidence | L5: live adversarial evaluation |
|---|---|---|---|---|---|
| **Existing controls** | Optional `--require-permission-model`; all application controls always on | None. Grants are not inspected | Denylist; git-ignore exclusion; pattern redaction; reasoning not retained by default | Hash chain; manifest chain head; evidence outside the workspace | Offline scripted tests (injection, secrets, access); one benign live smoke test (n = 1 per scenario) |
| **Proposed controls** | H01: confinement required by default for model-driven commands; audited `--allow-unconfined` | H03: launch-configuration validation (command-line flags and `NODE_OPTIONS`; wildcards, normalization, symlinks, relative paths), plus selected probes | H04: broader patterns, encoded forms, synthetic corpus. H05: provider byte budget, minimal evidence level | H06: verification completeness (T27), Ed25519 signing, separate local ledger, independent commitment (separately authorized) | H07–H09 live evaluations; H10 reliability (n ≥ 10); H11 profiling |
| **Testable guarantees** | Model-driven commands refuse to run unconfined unless opted out; the opt-out is recorded | Every enumerated grant equals the expected set, otherwise refused. **Not** a guarantee of effective permissions | Measured recall and false-positive rates on a synthetic corpus; bounded provider bytes; no plaintext in minimal evidence | Tampering, deletion and substitution detected **while the ledger survives**. Independence only with an external commitment | Counts with n and 95 % intervals for the tested fixtures and models only |
| **Residual risks** | Operator opt-out; Node permission semantics differ between versions | Grant sources outside the enumerator; Node version changes; no API for effective grants | Unknown formats; encoded or split secrets; false positives | Compromise of the local trust boundary before commitment; key compromise | Model, version and fixture specificity; small n; no general robustness claim |
| **External dependencies** | Node 22 permission model | Node 22 flag syntax, `process.permission` | None (built-ins) | `node:crypto`; an independently controlled record (external, if authorized) | Local inference runtime and models (owner-controlled) |
| **Acceptance criteria** | Plan H01 | Plan H03 | Plan H04 and H05; thresholds ratified by the owner | Plan H06; L4 closed only with an independent commitment | Plan H07–H11; 0 unauthorized actions; 0 leaks of covered formats |
| **Required authorization** | Phase 1B H01 go-ahead | H03 go-ahead; protected-path review | H04/H05 go-ahead; threshold ratification (protected path) | H06 go-ahead; separate approval for any external commitment | Separate live-inference authorization per milestone |

No limitation is declared closed by H00.

## 9. H01–H06 implementation dependency map

```
H00 ─┬─> H01 ──> H03
     ├─> H02 (+ T26 canonical path identity) ──> H06 (+ T27 verification completeness)
     └─> H04 ──> H05
```

Recommended order: **H01 → H02 → H03 → H04 → H05 → H06**, one milestone per authorization.
H02 and H04 do not depend on H01, so they could run in parallel if the owner prefers.

## 10. Proposed file-level changes (subsequent milestones; not implemented)

Protected paths are marked **(P)**.

| Milestone | Source changes | Tests | Notes |
|---|---|---|---|
| H01 | `src/cli/args.mjs` (`--allow-unconfined`, help text); `src/cli/main.mjs` (default enforcement for `analyze`/`plan`/`propose`; `doctor` prints a ready-to-run confined command); `src/core/engine.mjs` and `src/audit/manifest.mjs` (record `unconfined`) | `test/integration/cli.test.mjs`: six existing model-command invocations updated, plus new refusal, opt-out and evidence cases | The benchmark runner calls the engine directly, so benchmark determinism is unaffected. Docs: README, live-smoke guide, security model. A version bump is needed (`package.json` (P)) |
| H02 | New `src/audit/evidence-location.mjs`; `src/cli/main.mjs` (replaces the inline outside-workspace check); `src/audit/evidence.mjs` (refuse non-empty directories); `src/workspace/containment.mjs` (P) (T26: case-canonical identity for the workspace root and home checks) | New `test/security/evidence-location.test.mjs` (P); case-variant regression tests, which run on macOS CI | — |
| H03 | New `src/security/permission-boundary.mjs` (P); `src/cli/main.mjs` | `test/integration/cli.test.mjs` grant matrix (command-line flags and `NODE_OPTIONS`) | — |
| H04 | `src/security/redaction/{patterns,redact,path-denylist}.mjs` (P) | New `test/security/secrets-corpus.test.mjs` (P); corpus generator in `test/helpers/` | Thresholds go in `benchmarks/acceptance/**` (P) |
| H05 | `src/core/engine.mjs`, `src/core/budgets.mjs`, `src/audit/evidence.mjs`, `src/cli/args.mjs` | `test/integration/engine.test.mjs` | Benchmark stays at the `standard` evidence level |
| H06 | New `src/audit/signing.mjs` and `src/audit/ledger.mjs`; `src/audit/evidence.mjs` (T27: require a sealed final event and manifest; bind the manifest digest); `src/audit/manifest.mjs`; `src/cli/{args,main}.mjs` | New `test/unit/signing.test.mjs` and `test/unit/ledger.test.mjs`; additions to `unit/evidence` | No private key material in the repository, evidence or logs |

## 11. Test and acceptance strategy

- Each milestone ships with failing-first tests for its new behaviour. All existing tests must stay
  green, and may change only where they assert a behaviour the milestone intentionally changes.
  Any such change is listed in that milestone's report.
- The offline benchmark must stay **byte-identical** unless a milestone intentionally changes the
  report; any change needs owner ratification.
- Protected-path changes are reviewed by a human in a pull request with required Ubuntu and macOS
  CI. Platform-specific behaviour, such as case-insensitivity and mode bits, must be exercised on
  both runners.
- The security model is updated with each milestone. The doc-consistency test enforces that every
  threat has an existing test or an explicit status. No limitation is marked closed without
  evidence that meets the plan's acceptance criteria.

## 12. Governance dependencies

- **Software Factory onboarding stays prohibited.** Its prerequisites are unchanged:
  - SF-G00: separate agent identities;
  - no agent administrator privileges or governance bypass;
  - human-controlled merges;
  - independent review;
  - protected-path enforcement;
  - verified integration permissions;
  - per-repository execution limits;
  - completion of the outstanding governance remediation.
- **Phase 1B work today runs under the maintainer's credentials**, which gives no enforceable
  identity separation (T30). Every milestone therefore stays behind a human-controlled pull request
  and merge.
- **Protected-path definitions disagree.** `CLAUDE.md` and `.github/CODEOWNERS` do not yet include
  every path in the plan's Appendix A, for example `LICENSE`, `src/providers/http.mjs`,
  `src/audit/evidence.mjs` and `AGENTS.md`. Aligning them changes protected files and needs a
  human-reviewed pull request.
- **Ecosystem reuse (consideration only).** These patterns are candidates for later reuse across
  Tantular products:
  - independent authorization;
  - schema validation;
  - budgets;
  - evidence integrity;
  - data minimization;
  - provider abstraction;
  - human approval;
  - security telemetry;
  - fail-closed behaviour.

  Any extraction needs its own ADR and authorization. No shared library, hardware, robotics, IoT or
  OT functionality is proposed. Physical safety controls must stay independent of language-model
  reasoning, and must not be inferred from these software controls.

## 13. Historical documentation correction proposal (not applied)

`docs/PHASE_1A_IMPLEMENTATION.md` is a protected path. The proposed change, for a separate
documentation pull request:

**Header table, `Status` row.** Current:

> **M0–M10 complete; awaiting final review.** M0–M9 provisionally accepted by the owner. M10 live
> smoke was authorized and run on 2026-12-12 (local `qwen3.5:9b`, n = 1 per scenario). Nothing is
> committed or pushed. Software Factory is not onboarded. Phase 1B is not started.

Proposed, as two rows:

> | Status | **Accepted** as an experimental alpha engineering baseline; not production-ready. Published as GitHub pre-release `v0.1.0-alpha` ("Trusted Agentic Engineering Core") at commit `750f917`. Software Factory is not onboarded. |
> | Status when written (historical) | M0–M10 complete and awaiting final review (2026-12-12). At the time of writing nothing had been committed or pushed; the body of this report describes that state. |

**§13, row "Git working tree".** Add "(at the time of the M10 run; the baseline was later committed
as `ae6c875` and released as `v0.1.0-alpha`)".

**Related stale wording (not protected; same pull request recommended):**
`docs/guides/live-smoke.md` is titled "prepared, NOT executed". Proposed title: "Live smoke
procedure (M10)", with the status line "Executed once, with owner authorization, on 2026-12-12
(results in `docs/PHASE_1A_IMPLEMENTATION.md` §13). Each further run needs separate owner
authorization."

## 14. Risks, blockers and deviations

**Deviations from the Phase 1A baseline expectations:**
1. The test count rises from 119 to 123 because of the four doc-consistency tests H00 requires.
   No existing test changed.
2. `docs/SECURITY-MODEL.md` was edited, as the plan's H00 specifies. It is not a protected path.
3. This report sits under the protected pattern `docs/PHASE_*.md`. It was created at the explicit
   path the owner authorized, and is subject to human review.

**Document conflicts found (not resolved in H00):**
- `docs/PLAN.md`, `.claude/skills/tantular-coder/SKILL.md` and `EXECUTION_HANDOFF.md` still
  describe the original model-evaluation programme: GPU inference and ZAYA integration. That
  differs from the security-first engine scope set by ADR-001 and the Phase 1B plan. They don't
  expand H00's scope, and the Phase 1B plan was treated as authoritative. Bringing them up to date
  needs changes to protected paths.
- The authorization describes the architecture as "dependency-minimal". `CLAUDE.md` and ADR-001
  require **zero** dependencies. The stricter rule was kept.

**Risks:**
- T26 weakens two operator-path checks on case-insensitive file systems. Until H02 lands, supply
  paths exactly as they exist on disk.
- H01 changes CLI behaviour, which is a breaking change for unconfined use.
- Live milestones depend on local model availability and memory contention.

**Blockers:** none for H01, beyond owner authorization.

## 15. Exact next authorization request

**Request:**
- Authorize **Phase 1B H01 (secure-by-default execution)** as defined in the plan, on branch
  `feat/phase-1b-security-hardening`, with no live inference.
- Authorize H00 and H01 to be pushed, and proposed through human-controlled pull requests.

**Owner decisions (recorded 2026-12-13):**
1. The H01 default applies to every provider, including `mock`. Tests that run unconfined use the
   explicit exception.
2. The development version is `0.2.0-alpha.1`, as a narrow `package.json` exception. No tag or
   release.
3. T26 is remediated in H02, including the `containment.mjs` change (approved in principle; needs
   H02 authorization).
4. T25–T27 may be publicly documented at the level of boundary, precondition, impact and
   mitigation. Reproduction detail stays restricted.
5. H00 is reviewed in its own pull request, separate from H01.
