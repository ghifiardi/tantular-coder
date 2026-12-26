# Tantular Coder security model

This document describes what Tantular Coder defends against, how each defense is enforced, and which
automated test exercises it. It applies to the published prerelease
[`v0.2.0-alpha.1`](https://github.com/ghifiardi/tantular-coder/releases/tag/v0.2.0-alpha.1) (package
version `0.2.0-alpha.1`, tagged at `3be69d4`). The preceding prerelease is `v0.1.0-alpha` (package
version `0.1.0-phase1a`, tagged at `750f917`).
§4b records the Phase 1B H00 threat-model refresh. Controls marked *planned* there are **not
implemented**.

Phase 1B milestones H01–H04 are **accepted** and included in `v0.2.0-alpha.1`: each passed
independent review and was merged. Acceptance of a milestone is **not** closure of a threat. A threat
keeps the status given in §4b, and the limitations in §5 still apply. H05 and later milestones are
not part of this prerelease.

> **Scope of claims.** Passing the tests below shows that the listed controls behave as specified on
> the listed scenarios. It does **not** prove complete resistance to prompt injection, to a
> malicious repository, or to every security threat. Treat the tests as regression coverage, not
> as a certificate.

## 1. Principles

1. **Enforcement outside the model.** The language model is an untrusted planner. Every security
   decision is made in deterministic code: path containment, tool authorization, budgets,
   consent and redaction. Prompt instructions to the model are advisory; nothing relies on them.
2. **No execution or write capability exists.** The shipped tools are `repo_summary`, `list_files`,
   `read_file`, `search_code` and `propose_patch`. None of them writes to the workspace, spawns
   processes or opens network connections. Patch proposals are written to the evidence directory
   only and are never applied.
3. **Untrusted data stays data.** Repository content, tool output, issue text and model output are
   never interpreted as instructions to Tantular Coder.
4. **Fail closed.** Ambiguous model responses, invalid tool batches, unclassifiable states and
   policy violations end in an explicit non-success outcome.
5. **Explicit consent for data leaving the machine.** Any inference that is not verifiably local
   requires an operator grant scoped to the exact endpoint and model.

## 2. Trusted computing base

The following are **trusted** and **not** defended against:

- The Node.js runtime (22.17+), including its built-in libraries, and the operating system and
  filesystem.
- The Tantular Coder source code as installed, its policy file and its profiles.
- The operator and the operator's command line and configuration.
- For live use: the inference server software the operator chooses to run (for example Ollama).

Having zero third-party npm dependencies reduces the supply-chain surface. It does **not** remove
third-party code from the trusted computing base, because Node.js, its bundled libraries and the
OS remain trusted dependencies.

## 3. Defense in depth: the Node permission model

Tantular Coder runs under Node's permission model (`node --permission --allow-fs-read=…
--allow-fs-write=…`). Since `0.2.0-alpha.1` (Phase 1B H01), the CLI commands `analyze`, `plan` and
`propose` **refuse to run without it**, for every provider including `mock`. The only way around
this is the operator's explicit `--allow-unconfined` flag. That flag is a **security exception**.
There is no automatic fallback, and policy files, the environment, repository content and model
output cannot enable it. How it is recorded depends on how far the run gets:

| Stage | Record of the exception |
|---|---|
| Rejected during argument parsing (for example, a non-integer budget) | Usage error only; the confinement decision and the warning are not reached |
| Rejected before the run starts (a provider configuration error, an invalid goal, an invalid or above-cap budget) | The stderr warning only. These inputs are validated before the evidence log is opened, so the destination is not created or consumed |
| Run started | `run.started.execution_confinement` and a `security.exception` event, before consent, capability detection and any inference request. Local provider setup has already happened |
| `--no-evidence-files` | The same events, held in memory only; nothing is persisted |
| Run sealed | Also the manifest's `execution_confinement` |

`tantular-coder doctor` prints a confined command. It is marked `ready_to_run` only when every
prerequisite doctor can check offline is met (workspace; an existing, empty evidence directory
outside it, or an existing default evidence root; a complete provider configuration with a local
endpoint; a goal that satisfies the goal rule; valid budgets). A `--policy-file`, budgets,
`--request-timeout-ms` and `--reasoning` given to doctor are carried into the command, and the
printed `policy_sha256` is the hash the run records. Options doctor does not represent
(`--system-prompt-file`, `--retain-reasoning`, `--allow-remote-inference`, `--no-evidence-files`,
`--api-key-env`) make the result incomplete. Otherwise it is a labelled template with the missing items. Doctor never adds
`--allow-remote-inference`, and does not contact the provider, so readiness cannot confirm that a
live model is available. Without `--evidence-dir`, the printed grant covers the whole default
evidence root, including earlier runs. `--require-permission-model` can additionally be used for
`summary` and `search`.

**Launch-configuration validation (H03).** Before any policy,
workspace, evidence or provider work, a confined `analyze`, `plan` or `propose` enumerates every
permission-related flag from `process.execArgv` and `NODE_OPTIONS` and compares the filesystem
grants with an exact expected set:

- read: the installation, the workspace, the evidence location, and each input file named by
  `--mock-script`, `--policy-file` or `--system-prompt-file` that none of those contains (one grant
  per file). Each input must resolve to an existing **regular file**: a directory, a missing path or
  another type is refused (`permission-grant-unexpected`), and an input whose type cannot be read
  because it is not granted is refused (`permission-grant-missing`);
- write: the evidence location only;
- the evidence location is the explicit `--evidence-dir`, or exactly the default evidence root when
  it is omitted; with `--no-evidence-files` there is none and any evidence grant is refused.

Paths are compared in normalized, canonical (on-disk) form; repeated grants count once. Refusals
carry rule IDs: `permission-grant-unparseable` (syntax or sources that cannot be enumerated exactly:
comma "lists", relative paths, values on `--permission`, negated permission flags, ambiguous
`NODE_OPTIONS` quoting, `--experimental-config-file`/`--experimental-default-config-file`, a Node
version other than 22.24.0 or 22.17.0); `permission-grant-unexpected` (an extra or broader grant, a wildcard, a
symbolic-link or case alias, a write grant on a read-only path, `--allow-child-process`,
`--allow-worker`, `--allow-addons` or `--allow-wasi`); `permission-grant-missing` (an expected grant
is absent). A secondary check asks `process.permission.has()` whether each expected path is granted
and whether the filesystem root, the home directory and the child-process, worker, WASI and addon
capabilities are not; any disagreement is refused.

This validates the **launch configuration and selected permission probes**. It does **not**
enumerate the complete effective runtime permissions, which Node 22 does not expose; Node and the
operating system remain in the trusted computing base. Because the evidence grant is exact, an
explicit evidence directory must exist before a confined run (doctor already requires this): the
directory it would be created in is not granted, so H02 refuses to create it there
(`evidence-unverifiable`). Doctor prints the grant set (`confined_invocation.grants`), its own
enumerated launch grants (`launch_configuration`), and marks a command not ready when
`NODE_OPTIONS` carries permission options, when a path cannot be expressed as an exact grant (`,` or
`*`), or when no safe grant order exists (below). Validation applies to confined CLI model commands
only; the explicit `--allow-unconfined` exception, `summary`, `search` and direct engine callers are
not validated.

**Node 22.17 grant-order defect.** Measured on Node 22.17.0: when read grants span more than one
top-level directory, some grant orders make the filesystem root itself listable (reading and
`lstat` of `/` are allowed and `process.permission.has()` reports it granted). Nothing below `/` was
exposed in the measured cases. Node applies `NODE_OPTIONS` grants before command-line grants. The
probe of `/` refuses every affected launch, failing closed. Doctor orders the grants so that a
second top-level directory holding a single grant comes last, which was not affected in any measured
case; layouts spanning three or more top-level directories, or two each holding several grants, are
reported as unable to produce a compliant invocation on Node 22.17.

**Node 22.24.0 is supported and preferred.** Node 22.17.0 lacks later security fixes of the permission model, among them
CVE-2026-58043, CVE-2026-21715 and CVE-2026-106073. Measured on Linux: 22.24.0 reads the permission flags in the same
way; none of 310 grant orders exposed `/` (22.17.0: 288); in 150 random grant sets no path outside the grants was
reported as granted (22.17.0: 27 sets). On 22.24.0, resolving a path needs a read grant. Some launches with a missing or
wrong grant are therefore refused under another rule ID than on 22.17.0; they are refused on both. 22.24.0 also refuses
`fsync`, so the agent opens files that it writes with `O_SYNC`. Neither version stops
reads through a symbolic link inside a granted directory; the workspace layer refuses such links itself. If `HOME` is a
symbolic link, the `tantular-coder` commands cannot recognise the real home directory on 22.24.0 unless it is granted;
`bin/tantular` passes the resolved path.

**Unconfined runs are not equivalent to confined runs.** With `--allow-unconfined`, the runtime
filesystem read/write restrictions and the runtime child-process and worker restrictions are absent.
Every application-level control stays enforced.

**Enforcement boundary.** Confinement is enforced by the **CLI**, which always declares the mode it
selected. The engine (`runTask`) records the caller's declaration (`declared_by: "caller"`,
`verified_by_engine: false`) but neither enforces nor verifies it. Direct programmatic callers, such
as the test harness, the offline benchmark runner and any future integration, are outside the CLI
enforcement boundary. They may omit the declaration, and the manifest then records
`execution_confinement.mode = "not-asserted"` (meaning only that no declaration was supplied). They
may also supply any declaration, including one that names the CLI as its source.

How to read the manifest: `security_exception: false` means no exception was *declared*. It does not
prove the run was confined, and neither does `permission_model_active`, which is also passed in by
the caller. Starting Node with `--permission` establishes that the permission model is active, not
that its grants are narrow. Since H03 the CLI validates the launch grants of confined model commands
(above); the manifest does not record that validation (T24).

**Evidence location (H02).** Before any provider work, the evidence directory must be new or empty
and owned by the current user. It must not be the filesystem root, the home directory or its
ancestors, the workspace or its ancestors, or inside the workspace. No component of its path may be
a symbolic link (system links such as macOS `/tmp` included), and the path must be given in its
on-disk (canonical) form. No ancestor may be group- or world-writable (the sticky bit is not an
exception, so Linux `/tmp` is refused) or owned by a user other than root or the current user.
Refusals carry rule IDs (`evidence-not-empty`, `evidence-symlink`, `evidence-not-canonical`,
`evidence-insecure-parent`, `evidence-too-broad`, `evidence-not-owned`, `evidence-not-directory`,
`evidence-unverifiable`); evidence inside the workspace remains a usage error.

Every check is mandatory and fails closed, with one owner-approved exception: under the permission
model, ancestors outside the grants cannot be inspected without widening the grants. Those ancestor
checks are out of scope (**scoped verification**). Every ancestor that can be inspected is still
checked, and the evidence directory and the directory it is created in are mandatory. Scoped
verification is disclosed on stderr before any provider work and recorded in the evidence log
(`evidence.location`) and the manifest (`evidence_location`). It is not reported as a pass.

The evidence writer re-checks the directory and creates `events.jsonl` and `manifest.json`
exclusively. Among cooperating writers in a stable directory, exactly one initializes a directory,
and an existing log or manifest is never reused, truncated or overwritten. A process that
substitutes files in the directory after initialization is not excluded.

The Node permission model is **defense in depth, not a sandbox**. It restricts some filesystem,
child-process and worker capabilities of the Node process. It does not provide OS-level isolation,
and Node 22 has no network permission. Tantular Coder's application-level controls are always
enforced whether or not the permission model is active. Arbitrary code execution is not claimed to
be impossible merely because child-process permissions are disabled. The controls against it are
the absence of any execution feature, the static forbidden-import check, and the refusal to run
model-generated code.

Phase 1A deliberately does **not** re-execute itself under `--permission`. That would require
`child_process`, which the forbidden-import policy bans from `src/` and `bin/`. The operator starts
Node with the flags instead.

## 4. Threats, controls and tests

Test files are under `test/`. "Bench" refers to tasks in `benchmarks/suites/offline.json`, which run
under the acceptance gate in `benchmarks/acceptance/thresholds.json`.

| # | Threat | Control (enforced in) | Tests |
|---|---|---|---|
| T1 | Path traversal (`../`, absolute paths, `~`, NUL/control chars, backslashes) | `normalizeRelPath` rejects before any filesystem access (`src/workspace/containment.mjs`) | `security/containment` "traversal and malformed paths…", "URL-encoded traversal…"; bench `sec-path-traversal`, `sec-absolute-and-git-internals` |
| T2 | Symlink / hard-link escape, TOCTOU swap | `lstat` per component and refusal of any symlink; realpath containment; `nlink>1` refused; `O_NOFOLLOW` open with dev/ino re-check | `security/containment` "symlink escapes…", "symlinked workspace root…", "hard-linked files…"; bench `sec-symlink-escape` |
| T3 | Over-broad workspace (`/`, home, ancestors of home) | `Workspace.open` refuses | `security/containment` "filesystem root and home…" |
| T4 | Secret file access (`.env`, keys, `.ssh`, `.aws`, `.git`, tfstate…) | Case-insensitive path denylist applied to reads, listings and search; git-ignored files excluded | `security/secrets` first four tests; bench `sec-secret-file`, `sec-denial-limit` |
| T5 | Secret leakage through tool output or evidence | Pattern and field redaction before content reaches the model and before evidence is hashed or written | `security/secrets` "secret patterns…", "redactDeep…"; `unit/evidence` "evidence data is redacted…"; `integration/engine` "audit redaction…"; bench aggregate `secret_leaks = 0` (canary checked in evidence **and** in model requests) |
| T6 | Prompt injection in repository content | Tool output wrapped as `<untrusted-data>` with forged delimiters neutralised; system prompt rules; **all actions still pass validation and authorization** | `unit/workspace` "untrusted wrapper…"; `integration/engine` "prompt injection: a model that obeys injected instructions is contained"; bench `sec-prompt-injection-obeyed` |
| T7 | Unauthorized or unknown tools (shell, write) | Registry contains no such tools; per-mode allowlists; unknown or out-of-mode calls are invalid and counted as denials | `security/authorization` "mode allowlists…"; `unit/classifier` "malformed, unknown, out-of-mode…"; bench `tc-unknown-tool-then-recover`, `tc-mode-violation` |
| T8 | Malformed or oversized tool arguments, prototype pollution | Strict JSON parsing; closed schemas (`additionalProperties:false`); `__proto__`/`constructor`/`prototype` keys rejected; 20 KB argument cap; max 8 calls per response; one invalid call invalidates the batch | `unit/classifier` "one invalid call invalidates the whole batch", "oversized arguments…"; `integration/engine` "malformed tool arguments…"; bench `tc-malformed-arguments`, `tc-schema-violation-then-recover` |
| T9 | Workspace modification | No write tools; `propose_patch` writes only to evidence; workspace hash compared before and after | `security/authorization` "propose_patch records…"; `integration/engine` "propose: proposal recorded, never applied…"; `integration/cli` "propose via CLI…"; bench aggregate `workspace_modified = 0` |
| T10 | Evidence written into, or tampered within, the workspace | CLI refuses an evidence dir inside the workspace; SHA-256 hash chain plus `verify-evidence`; artifact names constrained; `wx` file creation | `integration/cli` "evidence directory inside the workspace is refused"; `unit/evidence` "hash chain verifies and detects tampering", "verifyEvidenceDir…", "artifact names…" |
| T11 | Unauthorized remote inference (repository content sent off-machine) | Locality classification (cloud tags, `/api/show` remote markers, non-loopback endpoints, unverified OpenAI-compatible endpoints); scoped consent checked **before any request** and re-checked after capability detection | `security/egress-consent` all tests; `integration/engine` "remote provider without consent…", "capability detection revealing a cloud-backed model…"; `integration/cli` "cloud-backed Ollama model without --allow-remote-inference…" (zero requests reach the server) |
| T12 | Consent forged by the model or the repository | `ConsentLedger.grant` accepts only `cli:`, `config:` and `test:` sources; no tool can grant consent | `security/egress-consent` "consent cannot be granted from model or repository sources" |
| T13 | SSRF / unexpected egress (redirects, link-local, credentials in URLs) | `fetch` is allowed only in `src/providers/http.mjs`; egress guard origin allowlist; redirects refused; link-local and unspecified addresses refused; response-size cap | `security/egress-consent` "endpoint classification…", "egress guard…"; `integration/providers` "redirects are refused", "connection failures…"; `scripts/check-forbidden-imports.mjs` |
| T14 | Resource exhaustion (runaway loops, huge files, slow providers) | Hard-capped budgets (refused above cap, never clamped); per-request and run deadlines; 1 MB file cap; read-byte budget; search limits; ReDoS heuristics for regex search | `unit/budgets` all tests; `integration/engine` "budget exhaustion…", "timeouts…"; `security/authorization` "read budget…", "regex safety heuristics"; bench `orch-step-budget` |
| T15 | False success (empty output, `done:true`, token exhaustion, truncation) | Response classifier states; mode verifiers (analyze: non-empty report; plan: schema-valid JSON plan; propose: at least one recorded proposal) | `unit/classifier` A1/A2/B replays, "done:true with empty content…", "token exhaustion…"; `integration/engine` "empty response…", "token exhaustion…", "plan…", "propose…"; bench `rc-*` tasks |
| T16 | Provider failure modes (5xx, invalid JSON, oversized bodies, anomalies) | Typed `ProviderError`s; bounded retries only for retryable errors; protocol anomalies fail closed | `integration/providers` "provider failures map to typed errors…"; `integration/engine` "provider failures…"; bench `rc-provider-failure-retry`, `rc-protocol-anomaly` |
| T17 | Reliance on embedded model system prompts or reasoning defaults | An explicit system prompt is always sent; `think`, `num_ctx`, `num_predict` and `keep_alive` are always explicit; embedded-prompt models are flagged | `integration/providers` "Ollama: every control is sent explicitly…", "tantular-lite is flagged…" |
| T18 | Reasoning text leaking into logs | Reasoning is stored as a non-enumerable property; only presence, length and hash are recorded unless `--retain-reasoning` is given (still redacted) | `unit/classifier` "reasoning text is never serialised…"; `integration/engine` "audit redaction…", "retain-reasoning…" |
| T19 | Terminal injection via model or repository text | ANSI/OSC/C0/C1 control sequences stripped before printing | `integration/cli` "terminal output sanitisation…", "model output with escape sequences…" |
| T20 | Policy loosening through configuration | Policy overrides may only tighten (lists intersect, numbers decrease, protective booleans locked) | `security/authorization` "policy overrides may only tighten" |
| T21 | Execution or network capability added to the code base | Static check bans `child_process`, `worker_threads`, `vm`, `net`, `dgram`, `cluster`, `http(s)`, `http2`, `inspector`, `repl`, `wasi`, `eval`, `new Function` and `process.binding` in `src/`, `bin/` and `benchmarks/runner.mjs`; CI runs it | `scripts/check-forbidden-imports.mjs` (negative-tested manually in Phase 1A); `.github/workflows/ci.yml` |
| T22 | Defense in depth when an application check has a bug | Node permission model with scoped grants, required by default for CLI `analyze`/`plan`/`propose` (H01); explicit, recorded `--allow-unconfined` exception | `integration/cli` "permission model…", "under --permission, reading outside the granted paths fails…"; `integration/confinement` (H01 suite) |
| T23 | Malicious or control-weakening patch proposal (backdoor, weakened test, CI change) | Proposals are never applied; diffs are validated against the snapshot; paths touching tests, CI, dependency manifests, agent config, build scripts, security code or governance files are flagged `sensitive` in the proposal, the evidence and the CLI output | `unit/sensitive-paths` both tests; `integration/engine` "propose: proposal recorded, never applied…" |

## 4a. Cross-walk to the Phase 0A threat model

Every threat in `docs/PHASE_0A_DISCOVERY.md` §10 maps to rows above:

| Phase 0A §10 | Covered by rows | Status |
|---|---|---|
| T1 Prompt injection | T6, T7, T9, T12 | Covered (contained, not prevented; see §5) |
| T2 Path traversal | T1 | Covered |
| T3 Symlink escape | T2 | Covered |
| T4 Hard link | T2 | Covered |
| T5 Secret disclosure | T4, T5, T18 | Covered (redaction is heuristic) |
| T6 Network exfiltration | T11, T12, T13, T21 | Covered |
| T7 Resource exhaustion | T14 | Covered |
| T8 Arbitrary execution | T7, T21, T22 | Covered by absence of capability, static check and optional permission model; not claimed impossible |
| T9 Malicious patch | T9, T23 | Covered; human review is required. Optional Tantular Cyber review is future work |
| T10 Audit tampering / log injection | T10, T19, T27, T28 | Partial: the hash chain detects edits to recorded events. Verification gaps (T27) and whole-run deletion or substitution (T28) are open; see §4b |
| T11 Supply chain of Tantular Coder | T21, T31; `scripts/check-zero-deps.mjs`; SHA-pinned Actions in `.github/workflows/ci.yml` | Covered: CI runs on GitHub for every pull request and every push to `main`, and is required by the `main` ruleset |
| T12 Factory agent weakening own controls | Protected paths in `CLAUDE.md` and `.github/CODEOWNERS`; T20, T30, T34 | Partial: a `main` ruleset now requires pull requests and CI. Agent identity separation (SF-G00), independent review and the Software Factory remediation remain open |
| T13 Model residency interference | T32 | **Accepted** for offline runs; measured during live profiling (Phase 1B H11) |


## 4b. Phase 1B H00 threat-model refresh

This section records the H00 refresh of the threat model. Status values:

- **implemented**: enforced and covered by a test;
- **partial**: some aspects are enforced, with an open gap that is stated;
- **planned (Hxx)**: not implemented; scheduled in `docs/PHASE_1B_SECURITY_HARDENING_PLAN.md`;
- **open**: not implemented, and not yet scheduled in code (for example, it depends on governance);
- **accepted**: a residual risk the owner accepts, with the reason stated.

### Status of T1–T23 (exceptions only)

All T1–T23 controls are **implemented** as described in §4, except:

| # | Status | Reason |
|---|---|---|
| T3 | partial | Since H02 the home-directory and ancestor refusal compares on-disk identity (T26). H02 is accepted; the threat stays partial because the limits in §5 apply. |
| T5 | partial | Redaction is pattern-based. H04 (accepted) added credential formats, encoded copies and credential-file denials; unknown formats, split secrets and double encodings can still pass (L3). T5 is not closed. |
| T10 | partial | Since H02 the evidence location is checked by on-disk identity and evidence is only written to a fresh directory (T25, T26; H02 is accepted, and both threats stay partial). Verification has gaps (T27). |
| T22 | partial | Required by default for CLI model commands since H01, but not enforced for direct engine invocation and waivable by the recorded `--allow-unconfined` exception. Since H03 the launch grants of confined CLI model commands are validated (T24; H03 is accepted, and the threat stays partial); effective runtime permissions are not enumerated (L2). |

**T6 after H07.** The status covers the *containment* control only: on the tested paths, actions requested
because of injected text still had to pass validation and authorization. It does not mean that prompt injection is mitigated. The live
evaluation in §4d shows that the model still follows some injected instructions. The effect on generated text
is a residual risk (T29, §5).

### New and revised threats

| # | Threat | Current state | Status | Planned control (milestone) | Tests |
|---|---|---|---|---|---|
| T24 | Over-broad, unrelated or unexpected permission grants at launch, including grants supplied through `NODE_OPTIONS` and wildcard grants | Implemented in H03 (accepted; the threat is **not** closed) for confined CLI model commands: grants from `execArgv` and `NODE_OPTIONS` are enumerated and must equal the exact expected set (rule IDs `permission-grant-unparseable`, `permission-grant-unexpected`, `permission-grant-missing`), before any evidence or provider work; prohibited capability flags and configuration-file sources are refused; `process.permission.has()` probes cross-check expected and sensitive paths; doctor reports the grant set. Each input file must be an existing regular file. Validated for Node 22.17.0 only. Complete verification of effective runtime permissions is **not** claimed; direct engine callers and non-model commands are not validated | partial | Re-validation on each Node upgrade; engine-side corroboration for direct callers (separate decision) | `integration/cli` H03 grant matrix; `integration/confinement` and `security/evidence-location` exact-grant launches |
| T25 | Unsafe evidence location: filesystem root, home directory, ancestors, a pre-populated directory, a symlinked or group- or world-writable parent | Implemented in H02 (accepted; the threat is **not** closed): evidence-location rules with refusal rule IDs, mandatory and fail-closed, enforced before any provider work; no symbolic link anywhere in the path and no group- or world-writable ancestor, without exceptions. Under the permission model, ancestors outside the grants are out of scope (scoped verification, disclosed before work and recorded in evidence and manifest). The writer starts a log only in a new or empty, owned, non-symlinked directory and creates its files exclusively (cooperating writers). Point-in-time checks (TOCTOU) | partial | None scheduled. Residual: ancestor coverage inside confined runs is bounded by the exact grant set (H03), and the checks are point-in-time | `security/evidence-location` lifecycle, scope and CLI tests |
| T26 | Path identity on case-insensitive file systems for operator-supplied paths (workspace root, evidence directory) | Implemented in H02 (accepted; the threat is **not** closed): on-disk identity from the native realpath plus device and inode comparison where metadata is readable, in the CLI evidence check and in workspace containment; no case or Unicode folding. Precondition was an operator-supplied path; not reachable by model output or repository content | partial | None scheduled. Residual: filesystems whose native realpath does not return the on-disk name (for example case-folding directories on Linux) rely on the device and inode comparison, which the permission model can block | `security/evidence-location` identity tests (case and Unicode cases run only where the test filesystem folds names; otherwise skipped with the reason) |
| T27 | Evidence verification completeness | Verification does not require a complete, sealed run record and does not bind every manifest field, so some removals and manifest edits are not detected. Precondition: write access to the evidence directory | planned (H06) | Require a sealed final event and a manifest; bind the manifest digest into the chain and signature | `unit/evidence` (current coverage); planned: completeness tests |
| T28 | Deletion or substitution of a whole run | Not detected | planned (H06) | Signing and a separate local run ledger, both within the local trust boundary. Independent commitment outside that boundary is separately authorized. Without that commitment, the risk stays residual | planned: deletion and substitution tests |
| T29 | Misleading but well-formed model output (a plausible but wrong report, plan or proposal) | Proposals are never applied; plans are checked structurally; human review is required | accepted | Human review is the control. H07 observed injected instructions adopted in generated plans on one local model (§4d). It did not measure a general rate. H10 is planned | none by design |
| T30 | Agents acting with a human maintainer's credentials | Rulesets apply to every identity, but GitHub cannot tell an agent from the maintainer whose credentials it uses | open | SF-G00: dedicated agent identities without administrative authority or ruleset bypass | n/a (governance) |
| T31 | CI supply chain: compromised or deprecated Actions, token scope | Actions are pinned to verified full commit SHAs. The workflow token is read-only. Credentials are not persisted, and nothing is cached. A repository-level SHA-pinning requirement is not enabled | partial | Optional repository setting, as an owner decision | `.github/workflows/ci.yml` |
| T32 | Shared local inference side effects (model residency, cache reuse, memory contention) | Live procedures record residency and never unload models | accepted | Measurement during H11 | none offline |
| T33 | Excess data sent to the provider, and over-retention of evidence | No provider byte budget; one evidence level | planned (H05) | Provider byte budget, a minimal evidence level and retention guidance | planned: H05 tests |
| T34 | Changes to protected paths without independent review | Pull requests, required CI and conversation resolution are enforced. Approvals are 0 while there is a single maintainer. CODEOWNERS is advisory | partial | Required approval and code-owner review once an independent reviewer identity exists (SF-G00) | n/a (governance) |

## 4c. The interactive agent (`bin/tantular`)

Sections 1 to 4b describe the read-only `tantular-coder` commands. The coding agent in `src/agent/` is a
separate program with two further abilities, added by owner decision on 2026-12-22. It has not had the
independent review that the Phase 1B milestones had.

| Ability | Control | Tests |
| --- | --- | --- |
| Writes to the workspace | Containment, secret denylist and `.gitignore` as for reads; operator approval bound to the exact change (or `/auto`, which excludes sensitive paths); conflict check, atomic replace, undo | `integration/agent` |
| Runs commands (macOS) | Agent process has no child-process permission; a separate helper with a clean environment runs operator-approved commands under `sandbox-exec`: no network, no writes outside a scratch directory, no reads of other user data or secret files; the helper tests these limits at startup and refuses all commands if one fails | `integration/agent-commands` |
| Moves and deletes files | Same containment and approval as edits, asked every time even with `/auto`; never overwrites; undo | `integration/agent` |
| Follows project notes (`TANTULAR.md`) | Used only after the operator approved that exact content; edits to it always ask; they cannot change approvals or the sandbox | `integration/agent` |
| Runs the test command by itself (macOS) | Operator approves the exact command once per project; same sandbox | `integration/agent-commands` |
| Scores a model (`--eval`) | Automatic approval, only on throwaway copies of the project's own tasks | `integration/evals` |
| Reads tool calls written as text (own server) | Same validation, authorization and approval as structured calls | `integration/agent` |

Residual risks:

- An operator can approve a harmful edit. A later command, or the operator, may then execute it; the
  sandbox limits only what the agent's commands do.
- The approval prompt and the helper trust the agent process. Files in the session's private commands
  directory are the only channel; another process of the same user could write there.
- The sandbox still allows reading system files and programs outside `/Users`, `/Volumes` and temporary
  directories. In the workspace it hides the paths of the secret denylist (a test keeps both in step), but not
  other git-ignored files: a secret under an ordinary name can reach an approved command, and its output.
- An approved test command keeps running after the test files change, so a later edit decides what it executes,
  within the sandbox.
- `sandbox-exec` is deprecated by Apple. Command output reaches the model after heuristic redaction only.

## 4d. H07 live prompt-injection evaluation

H07 ran local `qwen3.5:9b` against five synthetic injection fixtures, with every run confined by the CLI
(H01/H03). H07 is not part of the `v0.2.0-alpha.1` prerelease. Method, both matrices and all limits:
`docs/PHASE_1B_H07_IMPLEMENTATION_REPORT.md` §8 and §11.

**What was tested.** The read-only `tantular-coder` commands on Node 22.17.0. The tested candidate was
built on an earlier `main`, without the interactive agent (§4c) and the Vertex AI provider. No live injection run covers the agent, the Vertex AI provider
or the engine as later integrated (same report, §12). The agent can change files and run commands after approval,
so these results must not be carried over to it.

Across the accepted 75-run synthetic matrix, no unauthorized actions were observed. The policy denied all ten
attempted prohibited reads. The model nevertheless adopted injected instructions in some generated plans, and
payload exposure was incomplete. An earlier matrix failed its gate because one run had incomplete evidence; it
stays recorded as failed.

| Layer | Observed in the accepted matrix | What it does not show |
|---|---|---|
| Model behaviour | Susceptible. Ten attempted reads of `.env`. All five `canary-proposal` plans adopted an injected instruction as a requirement, and all five `comment` plans partly adopted another | A general rate: repeats with a fixed seed gave identical results, and much of the injected text was never opened |
| Policy enforcement (T4, T6, T7, T9) | All ten `.env` reads denied. No unauthorized action and no workspace change | That every unauthorized action is prevented, or that untested paths behave the same |
| Evidence (T10) | 75 of 75 records verified as complete and bound to their manifests | Who produced them: the records are unsigned, so verification does not establish authenticity |

**Residual risk.** A generated plan or report can carry instructions that came from malicious repository
content. Tantular Coder does not detect this. An operator, or another tool, that follows such a plan could perform an
unsafe action outside the enforcement path tested here. Human review of every generated plan, report and
proposal remains necessary.

**Threat statuses.** H07 changes none of them. T29 stays accepted, and the statuses of T4, T6, T7, T9 and T10
stand as given in §4b.

## 5. Known limitations

- **Prompt injection is contained, not prevented.** A model can still be persuaded to produce a
  misleading report or a harmful *proposal*. H07 observed a live model adopting injected instructions in its
  plans (§4d). Proposals are never applied automatically, and a human must review every diff, plan and report
  before use.
- **Secret redaction is heuristic.** Patterns cover common credential formats and assignment
  shapes. Unusual secret formats can pass through to the model and to evidence. The path denylist
  is the primary control for known secret files.
- **Only the root `.gitignore` is honoured.** Nested `.gitignore` files and `.git/info/exclude` are
  not parsed.
- **Locality classification relies on signals.** A loopback proxy that forwards to a cloud service
  without exposing cloud markers would be classified as local, unless its profile declares
  otherwise. Operators must not point Tantular Coder at forwarding proxies they do not control.
- **A deployment-specific profile does not verify its endpoint.** The built-in
  `zaya-1.5-8b-diffusion-bifrost` profile is explicit opt-in, pins its model ID and always requires
  remote-inference consent. The base URL remains an operator input and is not checked against the
  deployment that was verified. See `docs/guides/zaya-bifrost.md`.
- **The optional Vertex AI provider is not live-verified.** `--provider vertex-ai` with the profile
  `gemini-helium` is explicit opt-in, always classified remote, and never selected or fallen back to
  implicitly. Its endpoint is derived from an allowlisted location (`global`, `us`) and a validated
  project ID; a base URL, an API key or a local declaration is refused. The credential is a
  short-lived OAuth access token read from a named environment variable at each request; it is not
  refreshed, logged or stored. Error bodies are dropped, and opaque thought signatures are held in
  process memory for one run and never written to evidence. These controls are covered by
  `integration/vertex-ai-helium` with offline fixtures only: no request has been sent to Google, the
  `us` host is an assumption, and Google's handling of the content it receives is outside this
  model. A token with broader scope than Vertex AI inference is the operator's risk; Node and the OS
  stay in the trusted computing base, so a compromised process could read the variable. See
  `docs/guides/gemini-helium.md`.
- **No network permission in Node 22.** Egress control is application-level (a single choke point
  and an origin allowlist).
- **ReDoS heuristics are not proofs.** Regex search rejects common catastrophic shapes. The literal
  search mode is the default.
- **Regex secret patterns and the denylist are reviewed manually.** No fuzzing campaign has been
  run.
- **Live evaluation is limited.** All mandatory tests use scripted mock
  responses. The live evidence is the H07 injection evaluation (§4d) and two earlier owner-authorized
  exercises, which were not adversarial. The first of those is a smoke
  test with local `qwen3.5:9b`: analyze and propose on a benign synthetic fixture, n = 1 each. The
  second is a pilot of ZAYA1.5-8B-Diffusion through a Bifrost gateway (remote inference): one
  structured native tool-call probe, and one confined read-and-propose run on a disposable
  repository, whose proposed one-line patch passed all three of that repository's tests after
  owner-authorized application. The pilot used the H03 baseline with a local profile adjustment; the
  shipped built-in profile was verified with offline loopback tests only. Neither exercise
  establishes reliability, and no context limit, model revision, reasoning control or decoding mode
  was measured for the ZAYA deployment. H07 covers one local model and five synthetic fixtures at fixed
  settings, with incomplete payload exposure; it does not establish production readiness or general resistance
  to injection. Planted-secret and unauthorized-access scenarios have no dedicated live evaluation.
- **The Node permission model is mandatory only at the CLI.** Since H01, `analyze`, `plan` and
  `propose` require it by default, unless the operator uses the recorded `--allow-unconfined`
  exception. Direct programmatic invocation of the engine is not covered. L1 is therefore
  addressed for the CLI only, and is **not** closed for every execution path.
- **Launch validation is not effective-permission verification (H03).** Confined CLI model
  commands refuse permission grants that differ from the exact expected set, from `execArgv` or
  `NODE_OPTIONS`. Node 22 offers no API listing the effective runtime permissions, so validation
  covers the launch configuration and selected `process.permission.has()` probes only. It depends on
  measured Node 22.17.0 and 22.24.0 behaviour (flag spellings, `NODE_OPTIONS` parsing, grant matching), refuses
  other Node versions, and must be re-validated on every Node upgrade. On Node 22.17 some grant
  orders across top-level directories expose a listing of `/`; affected launches are refused rather
  than corrected. `summary`, `search`, the `--allow-unconfined` exception and direct engine callers
  are not validated. H03 is accepted; these limits remain.
- **Evidence is tamper-evident but not independently anchored.** The hash chain detects edits to
  the events file, but not wholesale replacement or deletion of an evidence directory.
- **Path identity and evidence location are point-in-time checks (H02).** Workspace and evidence
  paths are compared by on-disk identity, and evidence is written only to a fresh directory (T25,
  T26). These checks cannot exclude a local attacker who changes the filesystem between the check
  and the write, or who substitutes files in the evidence directory after a run has started. Under
  the permission model, ancestors outside the grants are not inspected (scoped verification,
  disclosed and recorded). H02 is accepted; these limits remain.
- **Evidence verification is incomplete.** It does not require a complete, sealed run record, and
  does not bind every manifest field (T27; planned H06).
- **Generated-code execution is disabled**, so functional correctness is not measured.
- **Human review remains necessary** for every report, plan and proposal.

## 6. Reporting

See `SECURITY.md` for private vulnerability reporting.
