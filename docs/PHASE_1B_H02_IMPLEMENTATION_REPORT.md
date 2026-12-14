# Tantular Coder — Phase 1B H02 Implementation Report: Filesystem and Evidence Containment Hardening

| Field | Value |
|---|---|
| Milestone | H02: evidence-directory restrictions (Phase 1B plan), with T25 (evidence freshness and reuse) and T26 (filesystem identity) |
| Work package | TC-P1B-H02-WP01, plus remediation R1 after the independent review (§21a) and the R1 search-manifest follow-up (§21b) |
| Status | **Remediated locally and validated offline. NOT yet re-reviewed.** Not staged, committed or pushed. T25 and T26 are **not** declared closed |
| Accepted baseline | `main` at `88fa61104356e40e5b405c1fc5364ff1b90c085e` (merge of PR #4, H01) |
| Branch | `feat/phase-1b-h02-filesystem-containment` (local only), from the baseline |
| Development version | `0.2.0-alpha.1` (unchanged) |
| Validation runtime | Node.js v22.17.0, macOS (APFS, case- and normalization-insensitive); offline. **Linux was not executed** (see §16) |
| Date | 2026-12-14 |

> **Claims discipline.** Claude Code's own validation is not independent review. All results are
> offline and deterministic. The checks are point-in-time: they do not provide comprehensive
> filesystem security or protection against every race (TOCTOU) (§17). No live inference ran.

---

## 1. Executive summary

Evidence is now written only to a directory that:
- is **new or empty** and **owned by the current user**;
- is not the filesystem root, the home directory or an ancestor of it, or the workspace, an ancestor
  of it or a location inside it;
- has **no symbolic link anywhere in its path** and is given in its on-disk (canonical) form;
- has **no group- or world-writable ancestor** (the sticky bit is not an exception) and no ancestor
  owned by another user.

The rules are enforced in the CLI before any provider work, with stable rule IDs. Every check is
mandatory and fails closed. The one exception was approved by the owner: under the Node permission
model, ancestors outside the grants are out of scope (**scoped verification**). Scoped verification
is disclosed on stderr before any provider work and recorded in the evidence log and the manifest.

The evidence writer re-checks the directory and creates `events.jsonl` and `manifest.json`
exclusively. Among cooperating writers, exactly one initializes a directory, as exercised by
synchronized independent processes (T25). Workspace and evidence paths are compared by on-disk
identity. No case or Unicode folding is applied (T26).

The first candidate (snapshot `a0e09b60…`) received an independent **NO-GO** with three findings.
All three are addressed in §21a.

| Result | Value |
|---|---|
| Tests | **168**: 148 accepted + 20 new; **167 pass, 0 fail, 1 skipped** (case-sensitive-only case; this filesystem folds case) |
| Benchmark | **24/24**; byte-identical to the accepted H01 report (`7cdb7b06…11b62c`) |

## 2. Accepted H01 baseline (Stage A)

| Check | Result |
|---|---|
| PR #4 | Merged by the owner, 2026-12-13 07:14:58Z, as `88fa6110…`. Its second parent is the reviewed head `868e13b1…`, and its **tree equals the reviewed tree** (`f8c6acdb…`) |
| Codex automated review | Code review completed on `868e13b`, with `has_any_findings: false` and `has_unresolved_findings: false`. No reviews, inline comments or review threads. The Codex **security review did not run** (`null`). The owner's independent R2 review remained the assurance gate |
| `main` CI (run 49080796933) | Ubuntu and macOS success; Node v22.17.0; 148/148, 0 skipped; 24/24 |
| Local | `main` synced with `origin/main`; clean tree; 148/148; benchmark ×2 = `7cdb7b06…` (reproducible) |
| Governance | Both rulesets semantically identical to the recorded snapshots (`updated_at` unchanged since application). Tag `v0.1.0-alpha` → `750f917`; one release, unchanged |

The independent review of the first H02 candidate re-verified this baseline.

## 3. Authoritative references

- Phase 1B plan: H02, §4 and Appendix A.
- H00 baseline report: T25 and T26, D3, and the file map.
- H01 implementation report.
- `docs/SECURITY-MODEL.md`.
- `CLAUDE.md`.
- TC-P1B-H02-WP01.
- The independent H02 review (NO-GO, three findings, answers to the seven questions).
- The restricted H00 engineering record. It was read locally and its checksum verified; no details
  are reproduced here.

**Plan versus work package.** There was no conflict. The work package refers to an "existing
evidence-location module"; none existed, and the plan names it as a **new** file. The plan also
names `src/audit/evidence.mjs`, which the work package did not list; the owner authorized it (§9).

## 4. H02 objectives

1. **T25.** Prevent unsafe reuse of evidence directories and the mixing of evidence from separate
   runs.
2. **T26.** Base containment decisions on filesystem identity, not spelling, on both case-sensitive
   and case-insensitive filesystems.
3. Keep the workspace, evidence and runtime-permission boundaries distinct. Application-level
   controls stay active under `--allow-unconfined`.

## 5. Threats addressed

| Threat | Before H02 | After H02 (pending review) |
|---|---|---|
| T25 | Only "outside the workspace" was checked. A pre-populated directory was accepted, and evidence was written beside unrelated files. A directory holding a previous `events.jsonl` crashed the CLI (exit 1) | Every location rule of plan H02 is enforced without exceptions, with rule IDs, before provider work (exit 3). The writer re-checks the directory and creates its files exclusively |
| T26 | The evidence-outside-workspace check and the home/ancestor workspace refusal compared spellings produced by the JS realpath, which preserves the case as typed | On-disk identity is used in the CLI evidence check, `doctor` and `Workspace.open`. A non-canonical evidence path is refused rather than guessed |
| T3, T10 (related) | partial (T26) | Still **partial**, with the reasons updated in the security model |

## 6. Existing control assessment

- **`Workspace.open`.** It refused `/`, home and home's ancestors by string comparison of JS
  realpaths, so a case variant could pass on case-insensitive filesystems. Model-supplied paths were
  already well protected (lstat walk, no symlinks, `O_NOFOLLOW` with dev/ino check), and none of
  that was changed.
- **The CLI's `assertEvidenceOutsideWorkspace`.** It made the same spelling comparison, and checked
  nothing else.
- **`EvidenceLog`.** It created the directory recursively, refused only an existing `events.jsonl`,
  using `existsSync` then a write (a race), and wrote `manifest.json` without exclusivity.
- **`doctor` (H01).** It checked existence, emptiness and "outside the workspace" by JS-realpath
  spelling.

## 7. Architecture and design decisions

| # | Decision | Rationale |
|---|---|---|
| D1 | A new, **read-only** policy module `src/audit/evidence-location.mjs`, separate from the writer | The decision happens before provider work, and setup failure never creates the destination (preserving H01 R2). The writer re-checks at creation time |
| D2 | Identity = native realpath of the longest existing prefix, plus device and inode comparison where readable | The native realpath returns on-disk case and Unicode form on APFS (measured). Inode comparison does not depend on name folding. **No lowercase or Unicode folding** |
| D3 | The requested location is checked for being a symlink **before** canonicalisation; missing components are checked for **dangling** symlinks | Canonicalisation would resolve a link away, and a later `mkdir` would follow a dangling one |
| D4 (revised) | **No symbolic-link traversal, no exceptions**: the requested path must equal its canonical form. Where metadata is readable the link is named (`evidence-symlink`); otherwise the difference is `evidence-not-canonical` | Owner decision R1-2 (§21a). The comparison needs no metadata access, so it also holds under the permission model. It also refuses case and Unicode variants of a safe location rather than guessing |
| D5 (revised) | **No group- or world-writable ancestor, sticky or not.** Ancestors must be owned by root or the current user | Owner decision R1-2. The ownership rule is stricter than the plan: a portability decision for review (§20) |
| D6 (revised) | **Scoped verification.** Every check is mandatory and fails closed, except ancestor checks that the permission model blocks when the caller declares it active. The evidence directory, and the directory a new one is created in, are always mandatory. Scope is disclosed on stderr before provider work and recorded as event `evidence.location` and manifest `evidence_location` | Owner decision R1-1. Grants are not widened. Denials are not assumed contiguous: Node 22 was observed to allow inspecting `/` while intermediate ancestors were denied |
| D7 | The writer refuses any non-empty, non-owned, symlinked or non-directory location and creates `events.jsonl` and `manifest.json` with `wx`; `EEXIST` becomes a `PolicyError`. The claim is scoped to **cooperating writers in a stable directory** | Finding 3: later events re-open the log by path, so substitution after initialization is not excluded |
| D8 | "Evidence inside the workspace" keeps **exit 2** and its wording, with the rule ID appended. Other location refusals are policy denials (exit 3) | Preserves the existing exit-code contract; confirmed by the independent review |
| D9 | No automatic deletion or cleanup of any directory | Required by the work package |
| D10 | The engine and manifest record the scope **only when the caller supplies it**; direct callers get `not-asserted` in the manifest and no event | Keeps the benchmark (a direct caller) byte-identical; mirrors the H01 confinement declaration |

## 8. Exact file-level changes (uncommitted)

| File | +/− | Change |
|---|---|---|
| `src/audit/evidence-location.mjs` | new, 242 lines | `checkEvidenceLocation`, `canonicalPath` |
| `src/audit/evidence.mjs` | +31 / −4 | Writer freshness and ownership checks; exclusive `events.jsonl` and `manifest.json`; scoped claim |
| `src/workspace/containment.mjs` | +35 / −2 | Native realpath for the root and home; device and inode ancestor check for home |
| `src/cli/main.mjs` | +56 / −18 | Location policy for model commands and `search` before provider work; scoped-verification disclosure; scope passed to the engine and recorded by `search` (event and sealed manifest); `evidence_location` in JSON and text output; `doctor` reports violations as missing prerequisites |
| `src/core/engine.mjs` | +14 / −1 | Records `evidence.location` before any provider request when supplied; passes it to the manifest |
| `src/audit/manifest.mjs` | +17 / −1 | `evidence_location` (`full`, `scoped` or `not-asserted`; no paths), built by the exported `evidenceLocationRecord`, which model commands and `search` share |
| `test/helpers/fs.mjs` | +41 / −2 | Fixture base whose ancestry satisfies the strict rule (§16) |
| `test/security/evidence-location.test.mjs` | new, 636 lines | 20 tests (§13) |
| `docs/SECURITY-MODEL.md` | +32 / −8 | §3 evidence-location paragraphs; T3, T10, T25 and T26 rows (status **partial**, pending review); §5 limitation |
| `README.md` | +9 | Operator note on evidence location |
| `docs/PHASE_1B_H02_IMPLEMENTATION_REPORT.md` | new | This report |

`package.json`, the version, benchmarks, acceptance criteria, scripts, CI and governance are
unchanged.

## 9. Protected-file exceptions and authorization boundary

| Path | Basis | Authorization |
|---|---|---|
| `src/workspace/containment.mjs` | `CLAUDE.md` protected | WP01 exception 1 (H02 containment only) |
| `test/security/evidence-location.test.mjs` | `CLAUDE.md` protected (`test/security/**`) | WP01 exception 2 |
| `docs/PHASE_1B_H02_IMPLEMENTATION_REPORT.md` | `CLAUDE.md` protected (`docs/PHASE_*.md`) | WP01 exception 3 |
| `src/audit/evidence.mjs` | Plan Appendix A (proposed) | Owner authorization during WP01 |
| `src/core/engine.mjs`, `src/audit/manifest.mjs` | Not protected; outside the original eight files | **Owner decision R1-1** (scoped verification, recorded in evidence and manifest) |
| `test/helpers/fs.mjs` | Not protected; outside the original eight files | **Owner decision R1-2** (strict rule; secure fixture roots) |
| `src/audit/evidence-location.mjs` | Plan H02 marks it protected; Appendix A (proposed) | New file named by the plan; flag for protected review |
| `src/cli/main.mjs`, `docs/SECURITY-MODEL.md` | CLI and security-model changes | Flag for human review |

The boundary grew from eight to **eleven** files, by the owner's decisions above. No other path,
protected or not, was modified.

## 10. Evidence-directory lifecycle behaviour

| Situation | Outcome |
|---|---|
| New location (absent) | Accepted; created at write time with mode 0700. Nothing is created during checking |
| Existing empty directory owned by the user | Accepted; set to mode 0700 |
| Any entry, including hidden files, an earlier complete or incomplete run, a lone manifest or event log, or subdirectories | `evidence-not-empty`, exit 3; contents unchanged |
| A file, or a path below a file | `evidence-not-directory` |
| Owned by another user | `evidence-not-owned` (code path present; not executable without a second account, §16) |
| The location, any component of the path, or a dangling link among missing components, is a symlink (system links included) | `evidence-symlink` |
| A case or Unicode variant of a location, or an unidentified link | `evidence-not-canonical`, with the canonical path in the message |
| A group- or world-writable ancestor (sticky or not), or one owned by another user | `evidence-insecure-parent` |
| Inaccessible parent (OS permissions), or a mandatory check blocked by the permission model | `evidence-unverifiable` or the permission-model refusal, exit 3 |
| Confined run with ancestors outside the grants | Accepted with **scoped verification**: stderr notice before provider work; `evidence.location` event and manifest `evidence_location` |
| Independent writers on the same empty directory | Exactly one wins. Every loser is refused (`evidence-not-empty`) and writes nothing |
| Manifest appears before sealing | `evidence-manifest-exists`; the existing manifest is not overwritten |
| Default destination `~/.tantular-coder/runs/<run-id>` | A fresh directory per run; earlier runs untouched |

## 11. Filesystem identity and containment behaviour

| Case | Behaviour |
|---|---|
| Absolute, relative and normalised forms (`./`, `..`, `//`, trailing `/`) | Resolved to the same decision |
| Similar prefixes (`<ws>2-evidence`, `<home>-runs`) | Distinct (segment-aware comparison) |
| Evidence equal to or inside the workspace, including via traversal or a case variant | `evidence-inside-workspace`, exit 2 |
| Evidence that is the workspace's ancestor, home, home's ancestor, or `/` | `evidence-too-broad` |
| Workspace that is home, home's ancestor or `/`, including case variants | `workspace-too-broad` (canonical comparison plus inode comparison) |
| Case or Unicode variant of an unrelated location on a folding filesystem | `evidence-not-canonical` (refused, not guessed) |
| Directories differing only in case on a case-sensitive filesystem | Distinct (test present; skipped here) |
| Nonexistent destination | Canonicalised through its longest existing prefix; missing components checked for dangling links |

## 12. H01 compatibility assessment

All 148 accepted tests pass unchanged. That covers:
- permission-model refusal for every provider, before any provider request;
- the explicit exception, its warning, `security.exception` evidence and manifest confinement
  metadata;
- remote consent;
- `doctor` generation and its JSON contract, including exact-argv execution;
- empty-goal handling (exit 5) and the other exit codes.

Confined runs work, without broader grants, with:
- an explicit pre-created evidence directory;
- the default evidence root.

Both run under scoped verification, disclosed and recorded. Exit-code changes:
- an evidence directory containing a previous `events.jsonl` now gives exit 3 with a rule ID,
  instead of exit 1 (an uncaught error);
- other new refusals give exit 3.

**Operator-visible change from the strict rule:** evidence directories under shared temporary
directories (macOS `/tmp`, Linux `/tmp`) are refused. The default location under the home directory
is unaffected.

## 13. Security regression test matrix (`test/security/evidence-location.test.mjs`, 20 tests)

| Category | Tests |
|---|---|
| Lifecycle | fresh and empty accepted; six non-empty variants refused, at both the policy and the writer, and left unmodified; a real earlier run never reused; sequential contention and manifest exclusivity; **synchronized independent writers** (6 processes × 4 rounds: one winner, its log intact, losers write nothing); invalid destinations; symlinks (location, parent, dangling, system `/tmp`); parent modes 777, 775, 757, **1777, 1775** refused, 1755, 755 and 700 accepted |
| Containment | too-broad and overlapping locations; similar prefixes; workspace root, home and ancestors |
| Identity | relative and normalised forms; case-insensitive case variants, including non-canonical refusal (**ran**); case-sensitive distinct paths (**skipped**: the filesystem folds case); Unicode NFC and NFD, including non-canonical refusal (**ran**, folding branch) |
| Scope | blocked ancestor checks are out of scope **only** when the caller declares the permission model (run in a confined child process, both ways) |
| CLI and provider isolation | six unsafe locations × two providers (mock, and loopback Ollama), plus `search`: refused with the right exit code and rule, **0 provider requests**, workspace hash unchanged, evidence tree unchanged, planted secret absent |
| CLI identity | a case variant of the workspace as the evidence location (exit 2, nothing written inside); a case variant of home as the workspace (`workspace-too-broad`) |
| Confined runs | explicit and default runs succeed under scoped verification; stderr notice; `evidence.location` before `consent.checked` and `provider.capabilities`; manifest scope, no paths; a mandatory check blocked by the permission model refuses (exit 3, nothing created); a populated destination is refused and left unchanged; unconfined runs report `full` |
| Confined `search` | scoped run: stderr notice; `evidence.location` event; the sealed manifest's `evidence_location` equals the event's scope and count with `declared_by: 'caller'`; chain verifies, `chain_head` and `event_count` match; no paths. Unconfined `search` records `full` in the same shape |
| `doctor` | symlink, insecure parent and home locations are reported as missing, never ready |
| Existing controls | covered by the 148 accepted tests, all passing |

**Failing-first.** The original suite was run against a stub reproducing the H01 behaviour: 13
failed, 3 passed, 1 skipped. For R1, the revised 19-test suite was run against the **first
candidate's** sources (restored temporarily, then restored back and verified with `cmp`): **6
failed, 12 passed, 1 skipped**. The failures were symlinks (system and dangling links), sticky
parents, case and Unicode non-canonical refusal, scoped-verification recording, and scope
declaration. The independent-writer race test **passed** on the first candidate, which already
created its files exclusively. It adds evidence for the contention claim; it did not detect a defect
there.

**Controlled negative validation.** Each mutation was applied alone and the sources were restored;
restoration was verified with `cmp` against copies taken before the run. Counts are failing tests.

| Mutation (first candidate) | Result |
|---|---|
| Policy accepts non-empty | Caught (1) |
| Writer accepts non-empty | Caught (1) |
| Writer non-exclusive | Caught (1) |
| Insecure parent accepted | Caught (3) |
| JS realpath only, inode walk kept | Caught (1): the inode walk still refuses case variants |
| JS realpath and no inode walk | Caught (3) |
| Workspace root back to spelling comparison | Caught (2) |
| Inside-workspace exit code changed | Caught (3) |

| Mutation (R1) | Result |
|---|---|
| Sticky exemption reintroduced | Caught (1) |
| Symlink traversal allowed (no canonical check) | Caught (3) |
| Only symlinks refused; non-canonical accepted | Caught (2) |
| Dangling-link check removed | Caught (1) |
| Creation directory optional under scope | Caught (1) |
| Engine does not record `evidence.location` | Caught (1) |
| Manifest omits scope | Caught (1) |
| CLI disclosure removed | Caught (1) |
| Scoped reported as full | Caught (1) |
| Permission-model declaration ignored | Caught (1), by the scope test added for it. It survived the first R1 matrix |
| Writer non-exclusive and no emptiness check | Caught (4), including the independent-writer race |

**Process note.** The first R1 mutation run used a shell variable that zsh did not word-split. The
backups and restores silently failed, and the mutations accumulated in the working files. They were
reversed exactly, checked against the pre-remediation copies (`containment.mjs` identical;
`evidence.mjs` and `main.mjs` differing only by the intended changes) and by the full suite. The
matrix was then re-run under `bash` with an array, and every restore was verified.

## 14. Full regression results

| | Count |
|---|---|
| Accepted baseline (H01) | 148 |
| Added | 20 (`test/security/evidence-location.test.mjs`) |
| Modified or removed existing tests | 0. `test/helpers/fs.mjs` changes the fixture base only (§16) |
| **Total / pass / fail / skipped / todo** | **168 / 167 / 0 / 1 / 0** |

The skip: "case-sensitive filesystem: legitimately distinct case-differing paths stay distinct", with
the reason "test filesystem folds case". It is **not** counted as a pass.

**Static and policy checks:**
- `git diff --check`: clean.
- `node --check` on the CLI and every changed module: OK.
- Zero dependencies: OK.
- Forbidden imports: OK (the new module uses only `node:fs`, `node:os` and `node:path`).
- Repository hygiene (no git-ignored project files, no absolute home paths): pass.
- Threat-model consistency (4 tests): pass.

## 15. Benchmark results and reproducibility

| Item | Value |
|---|---|
| Result | 24/24, acceptance check passed, 81.1 % tool-call validity, 11 denials, 0 unauthorized actions, 0 workspace modifications, 0 secret leaks |
| SHA-256, two runs (separate temporary files) | `7cdb7b067185779932242fa933ea3dddcbb647a500ed37b596f291cbc811b62c`, byte-identical to each other and to the accepted-`main` report |
| Thresholds | Unchanged |

The benchmark calls the engine directly without an evidence-location declaration (D10), so it
records no new event and its chain heads are unchanged.

## 16. Cross-platform validation and limitations

- **Executed:** macOS, APFS (case-insensitive and normalization-insensitive), Node v22.17.0.
- **Not executed:**
  - **Linux.** No push or CI is authorized at this gate, and Docker is prohibited. Unverified on
    Linux:
    - the case-sensitive distinct-path test;
    - the Unicode distinct branch;
    - the refusal of `/tmp` as a 1777 directory;
    - **the secure fixture base.** Under the strict rule, Linux `/tmp` cannot hold test evidence.
      `test/helpers/fs.mjs` uses the first base with a secure ancestry: the OS temporary directory,
      then `RUNNER_TEMP`, then `XDG_RUNTIME_DIR`. If none qualifies, the suite stops with a message
      asking for a secure `TMPDIR`. Whether the CI runner provides one is **unverified**; Ubuntu CI
      will be the first execution.
  - Case-folding directories on Linux (ext4 `casefold`) and other filesystems (network, FAT/exFAT)
    were not tested. The inode comparison is a backstop where metadata is readable; coverage there
    is unproven.
  - `evidence-not-owned`, and ownership of system ancestors by other users, cannot be exercised
    without a second account or root.
- The inaccessible-parent case is skipped automatically when running as root, with a diagnostic.

## 17. TOCTOU and concurrency limitations

- All location checks are **point-in-time**. A local attacker who can modify ancestors between the
  check and the write is not excluded. The ownership and permission rules narrow who that can be.
- The writer's guarantee covers **cooperating writers in a stable directory**. It was exercised with
  synchronized independent processes (6 × 4 rounds). That shows the outcome under contention; it
  does not prove that every interleaving was hit. Later events re-open `events.jsonl` by path, so a
  process that substitutes files after initialization is not excluded. A stable open handle was not
  adopted in this remediation (§20).
- Under the permission model, ancestors outside the grants are not inspected (scoped verification,
  disclosed and recorded). The permission model restricts writes to the granted evidence path, but
  it is not a sandbox and has documented symlink limitations.
- The native realpath is not restricted by the Node 22.17 permission model for ungranted paths
  (measured). H02 uses it to canonicalise names and to detect non-canonical paths. If a future Node
  version gates it, the CLI fails closed (exit 3).

## 18. Remaining security risks

- Under scoped verification, an unsafe ancestor outside the grants (for example a world-writable
  directory above the evidence root) is not detected. It is disclosed and recorded, not prevented.
  Grant design is H03.
- Direct engine callers get writer-level freshness only, not the location policy (the CLI boundary,
  as in H01). Their manifest says `not-asserted`.
- File substitution after initialization (§17).
- Exotic filesystems (§16).
- Restrictive umask, ACLs and extended attributes are not evaluated; mode bits only, as in the plan.

## 19. Deferred findings

- **T27** (verification completeness) and independent anchoring: H06.
- **T24 and L2** grant breadth: H03.
- Engine-level confinement enforcement and verified security-context assertions: H03 scope decision.
- L3 (H04/H05) and L5 (H07–H11) are unchanged.

T25 and T26 are **partial (implemented, pending independent review)**, not closed.

## 20. Independent review questions (re-review)

1. Does scoped verification (D6) meet owner decision R1-1, including the mandatory creation
   directory and the non-contiguous treatment of denials?
2. Is `evidence-not-canonical` an acceptable fail-closed answer where a link cannot be identified
   under the permission model, given that it also refuses case and Unicode variants?
3. Is the ancestor-ownership rule (root or current user) acceptable as a stricter-than-plan
   portability decision?
4. Is the secure fixture base in `test/helpers/fs.mjs` acceptable, and is its fail-stop behaviour
   on CI runners without a secure base the right failure mode?
5. Is the cooperating-writer claim, now exercised with independent processes, sufficient, or should
   a stable open handle be required before publication?

## 21. Proposed next engineering actions

1. Codex independent re-review of this snapshot against the baseline `88fa611`.
2. After owner authorization: commit, push and open a draft PR. Ubuntu CI provides the first Linux
   execution, including the secure fixture base (§16).
3. Fold scoped verification and grant coverage into H03 planning.
4. Do not start H03 without separate authorization.

## 21a. Remediation R1: independent review findings and owner decisions

The independent review of snapshot `a0e09b60…` returned **NO-GO** with three findings. The owner
decided two policy questions before remediation:
- **R1-1, confinement design: scoped verification.** Enforce every check possible without widening
  grants. Disclose the out-of-scope parents before any provider work, and record them in a run
  event and the manifest. `engine.mjs` and `manifest.mjs` were added to the boundary.
- **R1-2, policy exceptions: strict rule, no exceptions.** No symbolic link anywhere in the path; no
  writable parent, sticky or not. `test/helpers/fs.mjs` was added to the boundary.

| Finding | Remediation | Evidence |
|---|---|---|
| 1. Required checks could be skipped; the scope was reported only after the run | Every check is mandatory and fails closed, except ancestors blocked by a declared permission model (R1-1). The evidence directory and its creation directory are always mandatory. Scope is disclosed on stderr before provider work and recorded as `evidence.location` (before consent and capability detection) and manifest `evidence_location`. The `doctor`-based mitigation was removed from the claims | §13 confined-run, scope and mandatory-refusal tests; mutations "creation directory optional", "engine does not record", "manifest omits scope", "CLI disclosure removed", "scoped reported as full", "declaration ignored" |
| 2. Root-owned symlink and sticky-directory exceptions changed the policy | Both exceptions removed (R1-2). The canonical-path comparison refuses traversal without metadata access; dangling links are refused; non-canonical spellings are refused. Fixtures use a secure base | §13 symlink (including system `/tmp`), parent-mode (1777 and 1775 refused) and non-canonical tests; mutations "sticky exemption", "traversal allowed", "non-canonical accepted", "dangling check removed" |
| 3. The writer claim exceeded the guarantee | Claim scoped to cooperating writers in a stable directory, in the code, the security model and this report. Synchronized independent writers added | §13 race test; mutation "writer non-exclusive and no emptiness check" (4 failures) |

Answers adopted from the review: exit 2 for workspace overlap and exit 3 for the new refusals are
kept (Q5). The inode backstop is described as a backstop, with Linux `casefold` coverage unproven
(Q6). The contention claim is limited to what the independent-writer test shows (Q7).

## 21b. R1 follow-up: `search` manifest scope

Requested before the focused re-review. A persistent `search` already recorded the
`evidence.location` event, but its sealed manifest lacked `evidence_location`. Changes, within the
eleven-file boundary:
- `src/audit/manifest.mjs` exports `evidenceLocationRecord`, the one builder of the manifest
  record. `buildManifest` (model commands) uses it, so the model-command manifest is unchanged.
- `src/cli/main.mjs` seals the `search` manifest with `evidenceLocationRecord(evidenceLocation)`:
  the same scope, count and caller attribution as the model-command manifest.
- New regression: confined `search` (§13), which compares the event with the manifest and verifies
  the evidence chain.

| Check | Result |
|---|---|
| Failing-first: `search` sealed without `evidence_location` | New test fails (1) |
| Mutation: `search` manifest drops the ancestor count | Caught (1) |
| Mutation: shared record loses caller attribution | Caught (2: model-command and `search` tests) |
| Restoration | Verified with `cmp` |

