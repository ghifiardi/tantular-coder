# Tantular Coder — Phase 1B H03 Implementation Report: Filesystem Permission Boundary Validation

| Field | Value |
|---|---|
| Milestone | H03: permission boundary validation (Phase 1B plan), threat T24 and limitation L2 |
| Status | **Remediated locally (R1) after an independent NO-GO, and validated offline. NOT yet re-reviewed.** Not staged, committed or pushed. T24 is **not** declared closed |
| Accepted baseline | `main` at `93924b42895baf446280388c5285a28a9ed5c137` (H02, PR #5, plus the Linux fixture follow-up, PR #6) |
| Branch | `feat/phase-1b-h03-permission-boundary` (local only), from the baseline; clean tree at start |
| Development version | `0.2.0-alpha.1` (unchanged) |
| Validation runtime | Node.js v22.17.0, macOS (APFS, case-insensitive); offline. **Linux was not executed locally** (§9) |
| Date | 2026-12-15 |

> **Claims discipline.** Claude Code's own validation is not independent review. H03 validates the
> **launch configuration** and **selected permission probes**. It does **not** enumerate the complete
> effective runtime permissions: Node 22 has no API that returns them. Node and the operating system
> remain in the trusted computing base, and the permission model is defense in depth, not a sandbox.
> No live inference ran.

---

## 1. Summary

Before any policy, workspace, evidence or provider work, a confined `analyze`, `plan` or `propose`
now:

1. enumerates every permission-related flag from `process.execArgv` and from `NODE_OPTIONS`;
2. refuses what cannot be enumerated exactly (`permission-grant-unparseable`), what is never
   acceptable (`permission-grant-unexpected`: prohibited capabilities, wildcards, aliases) and any
   filesystem grant that differs from the exact expected set (`permission-grant-unexpected` for extra
   or broader grants, `permission-grant-missing` for absent ones);
3. cross-checks with `process.permission.has()`: every expected path granted; the filesystem root
   and the home directory not granted for read or write; the child-process, worker, WASI and addon
   capabilities not granted. Any disagreement is refused.

Refusals exit 3 (`POLICY_DENIED (<rule>)`), print nothing on stdout, make no provider request and
write no evidence. Doctor reports the exact grant set and its own launch grants, orders the grants
to avoid a Node 22.17 defect (§4), and marks configurations that cannot produce a compliant
invocation as not ready. Non-model commands, the H01 exception and the H02 records are unchanged.

## 2. Owner decisions applied

| Topic | Decision |
|---|---|
| Input files | One exact read grant per file named by `--mock-script`, `--policy-file` or `--system-prompt-file`, unless the installation, workspace or evidence location contains it |
| Default evidence root | When `--evidence-dir` is omitted, exactly the canonical `<home>/.tantular-coder/runs` (read and write). With `--no-evidence-files`, no evidence grant, and any evidence grant is refused |
| Explicit evidence directory | Exactly the canonical `--evidence-dir`; the live-smoke guide now creates `<EV>/analyze` and `<EV>/propose` first and grants each exactly |
| Node 22.17 grant-order defect (§4) | Fail closed on the `/` probe; doctor emits a safe order; layouts without one are reported as non-compliant |
| Runtime-refusal tests | Retarget the two model-command tests to the H03 refusal, keep every other assertion, and add a confined non-model test that keeps the runtime `ERR_ACCESS_DENIED` path covered |
| Absent explicit evidence directory | In confined mode, assert the `evidence-unverifiable` refusal, then pre-create the directory (mode 0700), as doctor already requires |
| File boundary | 9 files (§8) |

## 3. Expected grant set

| Scope | Paths (canonical) |
|---|---|
| read | installation; workspace; evidence location (explicit directory or default root; none when memory-only); each input file outside those |
| write | evidence location only |
| capabilities | none (`--allow-child-process`, `--allow-worker`, `--allow-addons`, `--allow-wasi` refused) |

Grant values are normalized as Node normalizes them (trailing separators, `.` and `..` segments,
duplicate separators), then compared with the native realpath of their longest existing prefix. A
grant whose canonical form differs from its normalized form (a symbolic link, a case or Unicode
variant) is refused as an alias: Node matches grants literally, so an alias does not grant the real
location. Repeated grants count once.

## 4. Node 22.17.0 behaviour measured for this design

| Behaviour | Consequence in H03 |
|---|---|
| Repeated `--allow-fs-read`/`--allow-fs-write` flags each add a grant | Repeats accepted and deduplicated |
| `--allow-fs-read=/a,/b` is one literal path (with a deprecation warning), not a list | Comma refused (`unparseable`) |
| `--allow-fs-read <path>` (separate token) and underscore spellings (`--allow_fs_read`) are accepted | Both enumerated |
| Grants in `NODE_OPTIONS` are effective and absent from `execArgv`; double-quoted values may contain spaces | `NODE_OPTIONS` tokenized; backslashes or single quotes near permission content refused (`unparseable`) |
| A grant without `--permission` anywhere is a startup error | No validation needed for that case |
| `--permission=<value>` enables the model; `--no-permission` disables it | Values and negations refused (`unparseable`) |
| `--experimental-config-file` and `--experimental-default-config-file` can load grants, and `--permission` itself, invisibly | Refused (`unparseable`); a model active without an enumerated `--permission` is refused |
| `*` grants everything; `<dir>/*` grants a subtree | Wildcards refused (`unexpected`) |
| Relative grants resolve against the working directory | Refused (`unparseable`) |
| A symbolic-link or case-variant grant grants only that literal path | Aliases refused (`unexpected`) |
| `process.permission.has()` answers `fs.read`, `fs.write`, `child`, `worker`, `wasi`, `addon` | Used for the secondary probes |
| Node applies `NODE_OPTIONS` grants before command-line grants | Relevant to the order defect below |

**Grant-order defect.** When read grants span more than one top-level directory, some grant orders
make the filesystem root itself listable: reading the directory and `lstat` of `/` are allowed, and
`process.permission.has()` reports `/` as granted. Nothing below `/` was exposed in any measured
case. Write grants show the same pattern: with three write grants across top-level directories,
`process.permission.has()` reported `/` as granted for write. H03 allows exactly one write grant,
and the `/` probe also covers write. Grants within one top-level
directory were never affected, nor were two top-level directories where the second holds exactly
one grant given last in effective order. The `/` probe refuses every affected launch (fail closed).
Doctor puts the single-grant directory last when one exists. It reports three or more top-level
directories, or two with several grants each, as unable to produce a compliant invocation on Node
22.17. The detailed measurement matrix was kept out of this repository (§11, D4).

## 5. Interfaces

- `src/security/permission-boundary.mjs` (new): `tokenizeNodeOptions`, `enumerateLaunchGrants`,
  `validateLaunchConfiguration`, `expectedGrantSet`, `canonicalGrantPath`, `orderReadGrants`,
  `inexpressibleGrant`, `inputFileProblem`, `ASSURANCE_STATEMENT`, `SUPPORTED_NODE_VERSIONS` (`v22.17.0`). Read-only:
  path resolution and the permission API only.
- CLI JSON summary: new field `launch_validation` (`null` when not validated) with the Node
  version, grant counts per source, the validated read and write sets, probe counts and the
  assurance statement. The human summary adds one `permission boundary:` line for confined runs.
- Doctor (additive): `confined_invocation.grants` (`{read, write}`), top-level
  `launch_configuration` (`enumerator_supported`, `permission_flag`, `grants`, `error`). The H00
  string field `recommended_confined_invocation` is kept. The "planned: H03" texts were replaced.
- Evidence and manifest: **unchanged**. The validation is not recorded in evidence (D3).

## 6. Tests

New tests in `test/integration/cli.test.mjs` (accepted launches use the mock provider; refused
launches target a loopback Ollama-compatible server and a pre-created evidence directory, and assert
the rule ID, exit 3, empty stdout, **0 provider requests**, **0 evidence entries** and no stack
trace):

| Test | Coverage |
|---|---|
| exact set accepted | `execArgv` only; `NODE_OPTIONS` only; split across both; repeated grants in both; separate-token values; underscore spelling; trailing separator and `.` segments; human summary states the assurance limit |
| `permission-grant-unexpected` | extra read; extra write on workspace and installation; `/`; home; workspace parent; evidence parent (write); `*`; `<ws>/*`; symbolic-link alias; case variant; `--allow-child-process`, `--allow-worker`, `--allow-worker=true`, `--allow-addons`, `--allow-wasi`; via `NODE_OPTIONS`: extra read, extra write, wildcard, `--allow-child-process`, whole set plus an extra read |
| `permission-grant-unparseable` | comma "list"; relative path; `--permission=1`; `--experimental-config-file`; `NODE_OPTIONS` `--no-permission`, single quotes, unknown permission flag (where Node itself refuses to start, the test asserts that nothing ran) |
| `permission-grant-missing` and H01 | missing workspace read and evidence write, found by the enumeration before the probes; H01 refusal without the permission model and the explicit exception unchanged (`launch_validation: null`) |
| evidence modes and input files | memory-only (no evidence grant; one is refused); default root exact (its parent refused, no evidence written); policy, system-prompt and mock-script files each need one exact grant; a directory grant instead of a file grant is refused |
| doctor | exact grant set; `launch_configuration` unconfined and confined; the **exact emitted argv** passes validation and completes; inherited `NODE_OPTIONS` permission options and paths containing `,` or `*` make it not ready; offline (0 requests) |
| unit | tokenizer; enumeration across sources; version pin; missing value; default config file; model active without an enumerated flag; probe disagreements (expected path not granted, `/`, home, each capability); `orderReadGrants` |
| characterization | installation grant first across two top-level directories is refused by the `/` probe on this platform (not asserted where both share a top-level directory) |
| runtime refusal (non-model) | confined `search` with a write-only evidence grant: `permission model refused FileSystemRead`, no stack trace, nothing written |

Changes to existing tests (owner-authorized; no assertion removed):

- `test/integration/confinement.test.mjs`: exact grant sets (workspace, mock script, evidence
  directory, installation last) instead of the workspace parent and evidence root. "Permission
  model active" first asserts that an absent destination is refused (`evidence-unverifiable`,
  nothing created), then pre-creates it. In R2-B/C (confined), the absent destination's refusal and
  pre-creation happen before the rejection loop, so the loop asserts "pre-created destination stays
  empty" in confined mode and "absent destination stays absent" in exception mode. "No automatic
  fallback" keeps the write-only evidence grant (other grants exact) and now asserts
  `POLICY_DENIED (permission-grant-missing)` instead of the runtime message.
- `test/security/evidence-location.test.mjs`: the four model-command launches in "H02 CLI: confined
  runs work with scoped verification…" use the exact set (installation last). Without the ordering,
  the H02 "ungranted creation directory" case would have been refused by the H03 `/` probe instead
  of H02. The confined `search` test is unchanged (non-model).
- `test/integration/cli.test.mjs` (M10 F1): keeps the write-only evidence grant (other grants
  exact) and asserts `permission-grant-missing`, still with no stack trace.

## 7. Validation results

| Check | Result |
|---|---|
| `node --check` (bin, new module, CLI) | pass |
| `check-zero-deps.mjs` | pass |
| `check-forbidden-imports.mjs` | pass (48 files) |
| Full offline suite | **183 tests: 182 pass, 0 fail, 1 skipped** after R1 (first candidate: 181, 180 pass; baseline 172: 171 pass, 1 skipped; +11 new). The skip is the H02 case-sensitive-only identity case: this filesystem folds case |
| Benchmark, two runs | 24/24, acceptance check passed, 81.1 % tool-call validity, 11 denials, 0 unauthorized actions, 0 workspace modifications, 0 secret leaks. Report SHA-256 `7cdb7b067185779932242fa933ea3dddcbb647a500ed37b596f291cbc811b62c` both times, **byte-identical to the accepted H02 report** (no variance). The benchmark calls the engine directly and is not launch-validated |
| `git diff --check` | pass |
| Mutation checks (14 + 6 in R1) | All killed by the H03 tests (re-run after R1; §12): extra grant allowed; sensitive probe off; prohibited flags ignored; quote ambiguity accepted; comma accepted; alias accepted; missing grants unchecked by the enumeration (first survived because the probe reported it; assertion added); validation skipped (6 H03 tests fail, also the failing-first check); `NODE_OPTIONS` ignored; version pin removed; configuration-file flags ignored; capability probe removed; doctor ordering removed; model active without an enumerated flag accepted. Sources restored and verified by SHA-256 |

## 8. Changed files

| File | Change |
|---|---|
| `src/security/permission-boundary.mjs` | **new** (protected) |
| `src/cli/main.mjs` | validation before policy, workspace and evidence work; summary field; doctor grants, ordering, readiness and `launch_configuration` |
| `test/integration/cli.test.mjs` | H03 matrix; M10 F1 retargeted; non-model runtime-refusal test |
| `test/integration/confinement.test.mjs` | exact grants; absent-destination refusal then pre-creation; no-fallback retargeted |
| `test/security/evidence-location.test.mjs` (protected) | exact grants in the confined model-command launches |
| `docs/SECURITY-MODEL.md` | §3 launch validation and the grant-order defect; T22 and T24 (partial, pending review); §5 |
| `README.md` | launch validation; doctor fields |
| `docs/guides/live-smoke.md` | pre-create per-run evidence directories; exact grants; ordering |
| `docs/PHASE_1B_H03_IMPLEMENTATION_REPORT.md` | **new** (this report; protected path) |

No other file changed. `package.json`, the version, CI, the engine, the manifest and the benchmark
are unchanged.

## 9. Not tested locally

- **Linux** (Ubuntu CI is a later publication gate). Untested there: the grant-order defect, whose
  characterization test only asserts when it fires; the per-user fixture fallback base, which puts
  the installation and fixtures under one top-level directory or not, depending on the runner;
  case-sensitive aliases, which are refused there as "outside the expected set" rather than as
  aliases (same rule ID).
- Node versions other than 22.17.0 (refused by design).
- Windows (not supported).
- `--env-file` carrying `NODE_OPTIONS` was measured but has no dedicated test; it is visible in
  `process.env.NODE_OPTIONS` and validated as such.
- Live inference (not authorized; not run).

## 10. Residual risks

- **Level 3 is not claimed.** Effective runtime permissions are not enumerable on Node 22. A grant
  source the enumerator does not know (a future flag or configuration mechanism) could add grants
  that the probes do not happen to cover. Mitigated by refusing unknown permission-related flags,
  configuration-file flags and an unexplained `--permission`, and by the probes.
- **Version pin.** The enumerator accepts exactly Node 22.17.0, the measured patch release, and
  refuses every other version, including later 22.17 patches. A Node upgrade requires
  re-measurement (D1).
- **`NODE_OPTIONS` tokenizer.** The supported subset is whitespace plus double quotes; content with
  backslashes or single quotes near permission options is refused rather than interpreted. Node's own
  parser could still differ for exotic input that contains none of those characters.
- **`execArgv` value tokens.** A non-permission option whose separate value token resembles a
  permission flag (for example an `-e` script) is scanned as if it were a flag. The CLI is not started
  that way; the effect is a refusal, not an acceptance.
- **Grant-order defect.** Layouts spanning three or more top-level directories cannot be confined on
  Node 22.17. The `/` probe is the only guard against the listing; the safe-order rule is empirical.
- **Point in time.** Canonical comparison happens at startup; a path changed afterwards (TOCTOU) is
  covered by the H02 checks and the permission model, not by H03.
- **Scope.** `summary`, `search`, the `--allow-unconfined` exception and direct engine callers (the
  test harness, the benchmark, any integration) are not validated.

## 11. Outstanding decisions for the owner and the independent review

| ID | Question | Recorded outcome (independent review, R1) |
|---|---|---|
| D1 | Version pin granularity | Pin runtime acceptance to **22.17.0**, the measured patch, until more versions are verified. Implemented in R1 |
| D2 | The rule ID `permission-grant-missing`, not named in the plan | Accepted as a distinct diagnostic |
| D3 | Recording the launch validation in the evidence log and manifest | Separate scope decision; not done |
| D4 | The Node 22.17 grant-order defect | The detailed measurements are kept in restricted records outside this repository; the public text gives the class only. An upstream report requires an owner decision (open) |
| D5 | Engine-side corroboration for direct callers | Separate scope decision; not done |
| D6 | Doctor and inherited `NODE_OPTIONS` permission options | Keep the incomplete ("not ready") result; the operator clears `NODE_OPTIONS` explicitly. Unchanged |

## 12. Remediation R1 (after the independent review)

**Finding.** `expectedGrantSet()` canonicalized the paths given to `--mock-script`, `--policy-file`
and `--system-prompt-file` without checking that they were regular files. The reviewer reproduced a
directory supplied as an input: the expected set contained the directory, and the validator accepted
its directory-wide read grant. A later read of the input could fail, but the boundary had already
accepted the broader grant.

**Fix.** `inputFileProblem()` requires every supplied input to resolve to an existing regular file,
and fails closed otherwise. `validateLaunchConfiguration()` checks every supplied input, including
inputs inside the workspace, after the flag enumeration and **before** any grant is compared or
accepted:

| Input | Rule |
|---|---|
| directory, or another non-regular type | `permission-grant-unexpected` |
| missing path (or a path below a file) | `permission-grant-unexpected` |
| type unreadable because the path is not granted | `permission-grant-missing` |
| unresolvable (for example a dangling link) or any other error | `permission-grant-unparseable` |

A symbolic link to a regular file resolves to that file, whose canonical path is the one granted.
Doctor marks a directory or missing `--mock-script` as not ready. A directory or missing
`--policy-file` was, and still is, refused while the policy loads (exit 2) before doctor runs. The
Node version pin is now exact (D1).

**Regressions.** In `test/integration/cli.test.mjs`:

- `--policy-file` and `--system-prompt-file` given as a directory with its exact directory grant,
  through the command line and through `NODE_OPTIONS`;
- a directory inside the workspace (no extra grant needed);
- a missing path, both granted and ungranted;
- `--mock-script` given as a directory.

Each refusal asserts the rule ID, exit 3, empty stdout, 0 provider requests and 0 evidence entries.
The exact-file case for the same inputs still passes. A unit test covers a regular file, a link to
one, a directory, a missing path, a path below a file and a dangling link. The pin test now also
refuses `v22.17.1`.

**Mutation checks.** Six new mutations were all killed: input check skipped; directory accepted;
missing path accepted; inputs not passed from the CLI; pin removed; pin widened back to `v22.17.`.
All 13 earlier mutations were re-run on the revised code and stay killed.
