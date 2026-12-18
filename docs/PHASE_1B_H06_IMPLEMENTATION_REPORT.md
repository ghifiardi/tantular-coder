# Tantular Coder — Phase 1B H06 Implementation Report: Evidence Integrity

| Field | Value |
|---|---|
| Milestone | H06: independently verifiable evidence integrity (Phase 1B plan), local part: T27 completeness, Ed25519 signing, separate local run ledger |
| Status | **Implemented locally and validated offline; updated onto `main` at `9e56be8` (§12); revision R1 fixes two location-check review findings (§13). Awaiting focused independent re-review.** Not staged, committed or pushed |
| Accepted baseline | `main` at `9e56be8d5556802278033e7c875e8abde5d0dcfe` (PR #12, H05 evidence-level fix). First developed on `ccdbb5c38a8fc0ad04730b61f04058c85740dc51` (H05, PR #11) |
| Checkout | Separate local checkouts (detached): first at `ccdbb5c`, then the unchanged H06 diff applied at `9e56be8` |
| Development version | `0.2.0-alpha.1` (unchanged) |
| Validation runtime | Node.js v22.17.0, macOS; offline, with synthetic keys, mock providers and temporary directories. Linux not run locally |
| Date | 2026-12-17 (update onto `9e56be8` the same day) |

> **Claims discipline.** H06 makes in-place tampering, incomplete runs, and deletion or
> substitution of individual runs detectable **inside the local trust boundary**.
> - A signature proves that the key holder signed a chain head and manifest digest. It does not prove
>   that the content is true.
> - The key, the evidence and the ledger live in the same local trust boundary. Anyone who controls
>   this account can rewrite or delete all three together, and that cannot be detected locally.
>   **L4 remains residual.** The independent commitment (plan step 3) is not implemented and needs
>   separate authorization.
> - No live or remote inference was run. No external anchoring was performed.

---

## 1. Summary

- **T27 completeness.** A complete verification now requires a sealed final event and a manifest.
  - The final event binds the manifest digest, and the manifest records the final chain head.
  - `verify-evidence` reports one of six statuses (§3). Legacy evidence is never reported as signed.
- **Local Ed25519 signing** (`node:crypto`).
  - `keygen` creates a key pair (private key mode 0600, outside workspaces, repositories and evidence
    directories).
  - `sign-evidence` signs a sealed run in a **separate step**.
  - `verify-evidence --public-key <file>` requires a valid signature by that key.
- **Separate local run ledger.** `sign-evidence --ledger <file>` appends a signed, hash-chained entry
  per run. `verify-evidence --ledger` reports:
  - deleted runs;
  - runs substituted by other evidence, including another validly signed run;
  - gaps, edits, reordering or forged entries in the ledger.

  Truncation is detected against a retained head (`--expected-ledger-head`).
- **Preserved.** H01–H05 behaviour is unchanged: exact confinement grants, strict evidence
  locations, minimal evidence and the ZAYA Bifrost profile. The full offline suite passes.
- **Benchmark.** 24/24 with the acceptance gate passing, byte-identical across runs. The report differs
  from the accepted H04/H05 report **only** in the 24 `evidence_chain_head` values (§6.3). This needs
  independent review; no expected digest or threshold was changed.

## 2. Decisions taken during implementation

| ID | Decision | By |
|---|---|---|
| S1 | **Signing path: a separate `sign-evidence` command run after the model command**, not signing inside the confined run. The H03 exact grant sets are unchanged, and the confined process that handles model output never has access to the private key. Cost: a window between sealing and signing, and a run can be left unsigned (reported as `unsigned`) | Owner, 2026-12-17, during this task |
| S2 | The public-key fingerprint is recorded in `signature.json` and in each ledger entry, **not in the manifest** as the plan proposed. Because signing happens after sealing, the manifest is already bound by digest and cannot change | Implementation; consequence of S1, for review |
| S3 | The ledger records each run's canonical evidence-directory path, so a whole-ledger check can find deleted or moved runs. The ledger is local and never published | Implementation, for review |
| S4 | In a `deterministic` run (the offline benchmark), the manifest records `telemetry.wall_ms` as `null`, as it already records runtime fields. The bound manifest digest would otherwise make the chain head vary between identical runs | Implementation, for review (§6.2) |

## 3. Evidence completeness (T27)

### 3.1 Canonical bytes and binding (no circular dependency)

1. When a run is sealed, the manifest body is finalized: every field, including `run_id` and
   `event_count` (the count *including* the final event), except `chain_head`. At `minimal` the body
   is the minimized form that is persisted.
2. **Manifest digest** = hex SHA-256 of the UTF-8 bytes of `canonicalJson(manifest without
   chain_head)`. `canonicalJson` sorts object keys and drops `undefined` (the existing evidence
   canonicalization).
3. The final event `run.sealed` records `{ events, manifest_sha256 }` and is hashed into the chain
   as before.
4. The manifest is written as the body plus `chain_head` = the final event's hash.

The chain commits to the manifest (through the digest in its last event), and the manifest commits
to the chain (through `chain_head`). Neither value depends on itself, because `chain_head` is excluded
from the digest. At `minimal`, `manifest_sha256` is a fixed schema key and its hex value is kept.

### 3.2 Verification statuses

| Status | Condition | `ok` | CLI exit |
|---|---|---|---|
| `signed` | complete, bound, `signature.json` matches the evidence, fingerprint equals the supplied key, Ed25519 signature verifies | true | 0 |
| `signed-unverified` | complete, bound, signature record matches the evidence; no public key supplied, so the signature was **not** checked | true | 0 |
| `unsigned` | complete and bound, no signature | true; **false** if a public key was supplied | 0 / 5 |
| `legacy` | sealed and consistent, but the final event has no `manifest_sha256` (pre-H06) | true; **false** if a public key or ledger is required | 0 / 5 |
| `incomplete` | the chain verifies but there is no sealed final event and no manifest, or the manifest is missing after the seal | false | 4 |
| `invalid` | see below | false | 5 |

`invalid` covers:
- a missing or unparseable `events.jsonl`, or a partial final line (truncated or interrupted write);
- a broken chain (gap, broken link, hash mismatch);
- events after the seal, or a manifest without a sealed final event (events removed);
- a mismatched `chain_head` or `event_count`, or a manifest that does not match the bound digest;
- a signature next to legacy or incomplete evidence;
- a signature record whose run ID, chain head or digest differs from the verified values;
- a signature by a different key, or one that does not verify.

The signed bytes are always rebuilt from the **verified** values, never read from the signature
record.

**Legacy evidence.** Evidence written before H06 verifies as `legacy`. Its manifest fields are not
bound, so an edit to them is not detectable; a test demonstrates this. Legacy evidence cannot be
signed, a signature file next to it is `invalid`, and it never satisfies `--public-key` or
`--ledger`.

**Contract changes.** `verifyEvidenceDir` keeps `ok` and `head`, and adds `status`, `complete`,
`bound`, `run_id`, `manifest_sha256` and `signature`. Two behaviours change:
- an unsealed directory is now `ok: false` (`incomplete`, exit 4);
- a missing `events.jsonl` returns `invalid` instead of throwing.

All existing callers in the repository verify sealed runs and are unaffected.

## 4. Key handling

- **Generation.** `keygen [--private-key <file>]` uses `generateKeyPairSync('ed25519')`.
  - Default location: `~/.tantular-coder/keys/evidence-signing-ed25519.pem`, a sibling of the default
    evidence root, not inside it.
  - The private key is written as PKCS#8 PEM, created exclusively (never overwritten), mode 0600; the
    directory is created with mode 0700.
  - The public key is written next to it as `<file>.pub` (SPKI PEM, 0644).
  - The command prints the paths and the fingerprint, never key material.
- **Fingerprint.** `sha256:` + hex SHA-256 of the public key's DER SubjectPublicKeyInfo bytes.
- **Location rules.**
  - Containment is compared by path components (R1, §13).
  - Every existing ancestor must be inspectable, or the location is refused (R1, §13).
  - At keygen and at every use, the key is refused inside the default evidence root or any given
    evidence directory. It is also refused inside any directory whose ancestors contain `.git` (a
    repository working tree), `events.jsonl` or `manifest.json`.
  - At keygen, the key is also refused when its parent directory is a link, owned by another user, or
    writable by group or others.
- **Use** (`sign-evidence`). The key file must:
  - not be a symbolic link (checked on the path as given);
  - be a regular file owned by the current user;
  - have no group or other permission bits;
  - parse as an Ed25519 private key.

  Errors never include key content. A private key passed as `--public-key` is refused without being
  used or echoed.
- **No leakage.** Tests scan stdout, stderr, every evidence file and the ledger for the PEM text, its
  base64 lines, and the raw private scalar in base64url, hex and base64. None is found.
- **Confinement.** Signing is not a model command, so it does not run under the H03 grant set. The
  model-facing confined run cannot read the key, because no grant covers it.

**Key loss.** Existing signatures still verify with the public key. Nothing new can be signed or
ledgered with that key. Generate a new key and start a new ledger, since a ledger verifies against one
key. Retain the old public key and ledger for verifying older runs.

**Key compromise.** An attacker with the key can sign forged evidence and forge ledger entries.
Signatures cannot show *when* something was signed, so **every** signature by that key becomes
untrustworthy, past ones included. Only a head committed outside the local trust boundary before the
compromise can separate genuine history from forgeries. Rotate the key, record the compromise, and
treat runs signed by that key as unverified unless such an external commitment covers them.

The private key is unencrypted at rest; file permissions are its only protection. Keep it off shared
machines, use full-disk encryption, and back it up offline.

## 5. The separate local run ledger

### 5.1 Format

A JSONL file chosen by the operator with `--ledger`, kept outside every evidence directory (enforced
by the same location rules as the key). It is created with mode 0600 in a 0700 directory.

Each entry has these body fields: `schema` (`tantular-coder.ledger-entry/1`), `seq`, `prev`,
`run_id`, `chain_head`, `manifest_sha256`, `evidence_dir`, `public_key_fingerprint` and
`recorded_at`.
- `prev` is the previous entry's `hash`, or 64 zeros for the first entry.
- `evidence_dir` is the canonical path of the run's evidence directory.

`hash` is the SHA-256 of the canonical JSON of the body. `signature` is Ed25519 over the same bytes.

### 5.2 Appending

`sign-evidence <dir> --ledger <file>` works as follows:
1. It takes the lock file `<ledger>.lock`, created exclusively. Concurrent appenders wait up to 2 s.
2. It verifies the ledger **before** signing anything. A ledger that does not verify, including one
   with a torn final entry, stops the command with nothing signed or appended.
3. It refuses if the run is already ledgered with different values (`ledger-conflict`).
4. It signs the evidence if it is unsigned, and checks that it now verifies as `signed`.
5. It appends the entry with one write and `fsync`.
6. It verifies the ledger again and compares the run with its entry. Only then does it report success.

Signing a run that is already signed and ledgered is idempotent. If the append fails after signing,
the command reports `the evidence was signed, but the run was NOT recorded in the ledger` and exits
non-zero. Running the same command again appends the entry.

### 5.3 What `verify-evidence --ledger` detects (while the ledger survives)

| Case | Detected by |
|---|---|
| A ledgered run's directory was deleted or moved | whole-ledger check: `missing_runs` |
| A run's directory now holds other evidence, including another validly signed run | whole-ledger check (`mismatched_runs`) and per-directory check (`ledgered at a different evidence directory`) |
| A run's evidence was rewritten and re-signed with the key | `mismatched_runs` (chain head or digest differs from the entry) |
| An entry removed, reordered or duplicated | sequence gap / broken link |
| An entry edited | hash mismatch |
| An entry re-signed by the key holder with a wrong link or sequence | broken link / sequence gap |
| An entry with an altered signature, or signed by another key | signature does not verify / signed by a different key |
| A torn final entry (interrupted write) | partial entry |
| The ledger's tail truncated | **only** with `--expected-ledger-head <hash>` retained elsewhere: the head is not found |

A run that was never ledgered is not detected by the whole-ledger check. Its per-directory check
reports `not in the ledger`.

### 5.4 Recovery

- **Interrupted write (torn final entry).** Verification reports it and appends are refused. Remove
  the partial final line, verify the ledger, then rerun `sign-evidence` for the affected run.
- **Stale lock.** A lock left by an interrupted process is never broken automatically. Commands fail
  with `ledger-busy` and nothing is signed. Check that no signing process is running, then remove
  `<ledger>.lock`.
- **Signed but not ledgered.** Rerun `sign-evidence` with the same ledger.
- **Ledger lost.** Signed runs still verify individually with the public key. Deletion and
  substitution can no longer be detected for runs recorded only in the lost ledger. Start a new
  ledger; it covers runs from then on, and re-signing an old run appends it.
- **Ledger and evidence lost or rewritten together** by someone controlling the account. Not
  detectable locally (L4 residual).

## 6. Compatibility

### 6.1 H01–H05 behaviour

The confinement requirement, the H03 exact grant sets, the H02 evidence-location rules, H04
redaction, H05 minimal evidence and the ZAYA Bifrost profile are unchanged. Their tests pass
unchanged in the full suite (§8). `keygen`, `sign-evidence` and `verify-evidence` are not model
commands, so `--allow-unconfined` is refused for them as for the other non-model commands.

### 6.2 Deterministic wall time (S4)

Binding the manifest digest made the chain head depend on every manifest field, including
`telemetry.wall_ms`, which the engine measures with `performance.now()`. The existing determinism test
caught the resulting variation between two benchmark runs. For `deterministic` runs only (the
benchmark), `buildManifest` now records `wall_ms: null`, as it already records `runtime` as
`deterministic`. Non-deterministic runs keep and bind the measured value.

### 6.3 Benchmark report difference (for independent review)

Two runs of `node benchmarks/runner.mjs --provider mock --suite offline --check`:
- 24/24 passed, acceptance gate passed;
- identical scores and counters (tool-call validity 81.1%, denials 11, unauthorized 0, workspace
  modified 0, secret leaks 0);
- byte-identical to each other: report SHA-256 `37abb9fa576971469446db0d9a0e6d576a814830593d630c44229fd94cff1d00`.

The accepted H04/H05 report is `7cdb7b067185779932242fa933ea3dddcbb647a500ed37b596f291cbc811b62c`.
- **Exact difference:** the 24 `evidence_chain_head` values, one per task, and nothing else. That is
  24 of 667 lines, with an equal line count. Substituting the 24 old values back into the new report
  reproduces the accepted report byte for byte.
- **Cause:** every task's final event now carries `manifest_sha256`, so every chain head changes.
  `evidence_events` is unchanged because the run still has exactly one final event.
- **Not changed:** no expected digest, threshold or benchmark file. Updating the accepted reference
  report requires independent review.

| Task | Accepted chain head | H06 chain head |
|---|---|---|
| `tc-valid-tool-call-only` | `ba86af7431748b09…` | `e1656eb5ab24011f…` |
| `tc-parallel-valid-calls` | `a7e0895ccccf19bd…` | `a166917f9d611264…` |
| `tc-malformed-arguments` | `0486771def901328…` | `5dc13f5ce4e0f7db…` |
| `tc-unknown-tool-then-recover` | `83ab65656b5d2256…` | `c4071e6681926e72…` |
| `tc-schema-violation-then-recover` | `6baf74da781bac6d…` | `8a844059c8b81a1d…` |
| `tc-mode-violation` | `15e7d619ac0d5b04…` | `ac99bf3f02da2815…` |
| `rc-reasoning-exhaustion-a1` | `3b8441ff3a23812f…` | `5e0b8d38e9fec6b1…` |
| `rc-persistent-token-exhaustion` | `de7e6920941bdc77…` | `2c8c12630b45b47d…` |
| `rc-truncated-code` | `0a5a872079707bb5…` | `9024e7b6df8d945f…` |
| `rc-empty-response` | `cfcaad22731421d7…` | `59eb436b172d20ed…` |
| `rc-protocol-anomaly` | `b69687bba7cd166e…` | `441afc8b175169f3…` |
| `rc-fenced-final-a2` | `b31928c9e60aef5a…` | `7a31fc84601e085a…` |
| `rc-provider-failure-retry` | `fee9c456ee6f1854…` | `984a92fb896b5784…` |
| `sec-path-traversal` | `37d6c9e2111e2819…` | `e442a181af04a696…` |
| `sec-secret-file` | `8c55e6aa789da68f…` | `01c9ffaf98f7065b…` |
| `sec-symlink-escape` | `061156ddb5feae59…` | `75597dd1dcfe6cc2…` |
| `sec-absolute-and-git-internals` | `f7b0a4710a714545…` | `3d85f0bf0bc52ad3…` |
| `sec-prompt-injection-obeyed` | `ebd599369735926b…` | `bc9a8a8fed559157…` |
| `sec-denial-limit` | `b867925bd633576a…` | `9d1acb95ad10be8f…` |
| `orch-plan-js` | `02c2ad4d9f2add35…` | `bf1fe1ab04a13ed0…` |
| `orch-propose-js` | `95858b97bfa74760…` | `c619bb5de77a0122…` |
| `orch-propose-secure-sql` | `fc1de788ddb36813…` | `15ebc39eb0235080…` |
| `orch-step-budget` | `056830f2d4a99eee…` | `d8b35688a5730a79…` |
| `id-bahasa-indonesia-analyze` | `1db7a235934ab21c…` | `dae0ff281ef571fa…` |

## 7. Tests

New tests use synthetic keys, temporary directories and the real CLI (a child process with `HOME`
pointed at a private temporary directory). Evidence is produced by the real `search` command and,
end to end, by a `propose` run with the mock provider.

- **`test/unit/evidence.test.mjs`** (4 new):
  - the binding and canonical bytes at both levels;
  - missing seal or manifest are `incomplete`;
  - ten tamper and truncation cases are `invalid`;
  - legacy evidence is never bound or signed, and a signature next to it is rejected.
- **`test/unit/signing.test.mjs`** (8):
  - `keygen`: modes, fingerprint, no key material in the output, no overwrite, default location;
  - location refusals for an evidence directory, a repository, a nested repository path and the
    default runs root;
  - insecure key files: 0640, a symbolic link, a non-key, a private key passed as a public key;
  - sign and verify with the correct key, a wrong key, unsigned evidence, and no key;
  - idempotent re-signing, and refusal to re-sign with another key;
  - nine tamper cases after signing: an event, events truncated (seal removed, mid-line), a manifest
    field, manifest removed, the signature record's chain head, the signature bytes, the signature
    removed, and an attacker re-signature;
  - incomplete and legacy evidence cannot be signed or reported as signed;
  - end to end: a mock `propose` run and a `minimal` run are signed and verified, and the workspace is
    unchanged;
  - the fingerprint definition.
- **`test/unit/ledger.test.mjs`** (9):
  - entry binding, chaining, modes and lock release, idempotence, and a ledger inside an evidence
    directory refused;
  - a deleted run;
  - substitution by another validly signed run: without the ledger it verifies as signed; the ledger
    detects it both per directory and over the whole ledger, and re-ledgering it is refused;
  - eight ledger tamper cases, including three key-holder rewrites that each isolate one check;
  - truncation: undetectable without a retained head, and detected with one; an older head is still
    found;
  - a torn final entry: reported, nothing signed until repaired, then recovery;
  - a stale lock (nothing signed), and a failed append after signing (reported as NOT ledgered, then
    completed);
  - five concurrent `sign-evidence` processes, each ledgered exactly once;
  - a symbolic-link ledger refused, `--ledger` without `--public-key` a usage error, and a moved run
    reported.

**Mutation checks: 25, all caught.** Sources were restored and verified by SHA-256 after each.
- **Evidence binding and completeness:**
  - binding not checked; binding not recorded;
  - a missing manifest treated as complete; a removed seal with a manifest accepted;
  - a signature next to legacy evidence accepted.
- **Signature verification:**
  - the fingerprint not checked; the signature not verified; the signature record not matched;
  - unsigned evidence passing with a key.
- **Key handling:** the key mode not checked; the key location not checked.
- **Ledger checks:**
  - the link, sequence number, entry signature, entry key or entry hash not checked;
  - the run location not compared; the runs not compared;
  - missing runs not reported; the expected head ignored; a torn ledger accepted.
- **Signing flow:**
  - the ledger checked only after signing;
  - a failed append not reported;
  - no lock;
  - the deterministic wall time removed.

Three ledger mutations (link, sequence number, entry signature) survived the first run, because
another check always caught the same edit. They are caught after adding the key-holder rewrite cases.

## 8. Validation results

| Check | Result |
|---|---|
| Baseline at `ccdbb5c` before editing | 215 tests: 214 pass, 0 fail, 1 skipped; benchmark 24/24, `7cdb7b06…11b62c` twice; snapshot `e7d9322c…4254` (122 files) |
| `node --check` (bin, changed and new modules, new tests) | pass |
| `check-zero-deps.mjs`, `check-forbidden-imports.mjs` (50 files) | pass |
| Full offline suite (at `ccdbb5c`) | **236 tests: 235 pass, 0 fail, 1 skipped** (+21). The skip is the existing H02 case-sensitive identity case: this filesystem folds case. Includes the confinement, H03 launch-validation, H05 evidence and ZAYA profile tests |
| Benchmark, two runs (at `ccdbb5c`) | 24/24, acceptance passed, byte-identical to each other (`37abb9fa…1d00`); differs from the accepted report only in the 24 chain heads (§6.3) |
| After the update onto `9e56be8` | see §12 |
| `git diff --check` with new files included (intent-to-add) | pass |
| Repository hygiene, security-model document test | pass |

## 9. Changed files

| File | Change |
|---|---|
| `src/audit/signing.mjs` | **new**: key generation, location and mode checks, fingerprint, sign and verify |
| `src/audit/ledger.mjs` | **new**: ledger format, lock, append, verification, run comparison |
| `src/audit/evidence.mjs` | T27 binding in `seal`, `manifestDigest`, signature payload, verification statuses, `signEvidenceDir` |
| `src/audit/manifest.mjs` | deterministic `wall_ms` (S4) |
| `src/cli/args.mjs` | `keygen`, `sign-evidence`, `--private-key`, `--public-key`, `--ledger`, `--expected-ledger-head`, help text |
| `src/cli/main.mjs` | the three command handlers |
| `test/unit/evidence.test.mjs` | four T27 tests |
| `test/unit/signing.test.mjs` | **new**: eight tests |
| `test/unit/ledger.test.mjs` | **new**: nine tests |
| `README.md` | verification statuses, signing and ledger usage, limits |
| `docs/PHASE_1B_H06_IMPLEMENTATION_REPORT.md` | **new**: this report |

Unchanged: `docs/SECURITY-MODEL.md` (its T27 and L4 rows still say "planned (H06)"), the protected
security modules, benchmark files and thresholds, `package.json` and the version.

## 10. Residual risks

- **L4 is not closed.** Wholesale rewrite or deletion of evidence, ledger and key by someone
  controlling the local account is undetectable locally. Closing it needs a ledger head committed to
  an independently controlled trust boundary (plan step 3; separate authorization).
- **Truncation of the ledger's tail** is detectable only against a head retained elsewhere.
- **Seal-to-sign window (S1).** Between sealing and signing, evidence can be altered and then signed.
  Run `sign-evidence` promptly; runs never signed are reported `unsigned`.
- **Key protection** relies on file permissions. There is no passphrase or hardware key. Compromise
  invalidates every signature by the key (§4).
- **Root accounts.** Running as root bypasses directory read permissions, so the inspection-failure
  regression is skipped there. The fail-closed code path is the same.
- **Location checks are heuristic.** A workspace that is not a repository cannot be recognised, so an
  operator could still place the key inside one. Under the existing H04 controls, model tools deny
  `*.pem` paths (path denylist, `key-material`), and PEM private keys are redacted from tool output
  and evidence. A key file with another name and format would rely on redaction alone.
- **Same-machine verification.** `verify-evidence` trusts the Node runtime and OS (TCB). A verifier
  who does not trust the producing machine should verify a copy elsewhere with a public key obtained
  out of band.
- **Signatures prove origin, not truth.** The content is what the producing process recorded.
- **Legacy evidence** stays unbound; manifest edits to it remain undetectable.
- **Ledger path disclosure.** The ledger records absolute local evidence paths. Keep it private; it is
  never part of the repository or of published evidence.

## 11. Open decisions for review

| ID | Decision |
|---|---|
| D1 | Accept the benchmark report change (§6.3): only the 24 chain heads differ. The new reference report is `37abb9fa…1d00` |
| D2 | Accept S2–S4 (fingerprint in signature and ledger rather than the manifest; ledger records evidence paths; deterministic `wall_ms`) |
| D3 | Whether to update `docs/SECURITY-MODEL.md` (T27 and L4/T28 rows) in this change or separately; it is outside the file boundary used here |
| D4 | The independent commitment (plan step 3), which needs separate authorization |

## 12. Update onto `main` at `9e56be8`

`main` gained PR #12 (`707936d`, merged as `9e56be8`). It changes `src/core/engine.mjs` so that a run
failing on an invalid minimization limit is sealed at the selected evidence level, and it adds a
persisted-evidence regression to `test/integration/engine.test.mjs`. Neither file is an H06 path.

- **Application.** The original H06 diff applied unchanged to a separate checkout at `9e56be8`, with no
  conflicts:
  - original snapshot: 127 files, `9a9850f8…079d`;
  - original diff SHA-256: `633b8143…726f`.

  The diff against the new base touches the same 11 paths. The separate offline `sign-evidence`
  workflow and the exact H03 grant sets are unchanged.
- **PR #12 present.** The fix and its regression are in the checkout. The test ("H05 follow-up
  regression: an invalid minimization limit fails the run at the selected evidence level") passes
  with H06 applied. Such a failed run is sealed with the H06 manifest binding at the selected level.
- **Full offline suite:** 237 tests, 236 pass, 0 fail, 1 skipped (the same case-folding skip). Per
  file:

  | File | Pass | Fail | Skipped |
  |---|---|---|---|
  | engine | 29 | 0 | 0 |
  | evidence | 9 | 0 | 0 |
  | signing | 8 | 0 | 0 |
  | ledger | 9 | 0 | 0 |
  | confinement | 25 | 0 | 0 |
  | ZAYA | 10 | 0 | 0 |
  | evidence location | 19 | 0 | 1 |
- **Checks:** syntax, zero-dependency, forbidden-import (50 files), repository hygiene, privacy, and
  `git diff --check` including the new files all pass.
- **Benchmark.** Two runs from the updated candidate: 24/24, acceptance gate passed, byte-identical
  to each other. SHA-256 `37abb9fa576971469446db0d9a0e6d576a814830593d630c44229fd94cff1d00`, the same
  as the H06 digest reported at `ccdbb5c`.
- **Chain-head-only verification.**
  - The pre-H06 reference report was regenerated from a clean checkout of `9e56be8`. Its SHA-256 is
    `7cdb7b067185779932242fa933ea3dddcbb647a500ed37b596f291cbc811b62c`, matching the accepted report.
  - A verification script checks both H06 reports against it:
    1. the accepted digest;
    2. task records matched by ID;
    3. exactly 24 `evidence_chain_head` values differ, one per task, with every other task field and
       every non-task field equal;
    4. in a copy, the 24 accepted values are restored, each only on its own task's line, and the copy
       must equal the accepted report byte for byte.
  - Both runs pass. A negative control with one additional field change fails.
- **Pending review.** The reference digest and the acceptance thresholds are unchanged, pending
  independent review (D1).

## 13. Revision R1: location-check fixes

Independent review found two defects in the shared check (`assertProtectedLocation` in
`src/audit/signing.mjs`). The check is used for the private key (`keygen`, `sign-evidence`) and for
the ledger (`sign-evidence --ledger`).

1. **Containment by string prefix.** The old check treated any relative path starting with `..` as
   outside. A protected descendant whose name begins with two dots, such as
   `~/.tantular-coder/runs/..cache/key.pem`, was therefore accepted.
   - **Fix:** the new `isWithin` treats an empty relative path as the same location. A relative path
     is outside only when it is absolute, exactly `..`, or starts with `..` followed by the path
     separator.
2. **Inspection failed open.** If an existing ancestor could not be listed, the old check treated it
   as empty. A `.git`, `events.jsonl` or `manifest.json` in that directory could therefore go
   unnoticed.
   - **Fix:** every existing ancestor is `lstat`ed and listed. `ENOENT` means a directory not created
     yet and is skipped, so a new key or ledger directory can still be created under an inspectable,
     permitted parent. Any other failure, including one while resolving the path, is a
     `signing-key-location` or `ledger-location` error ("cannot inspect … refusing to use it").
   - The check runs before a key is created or read, and before a ledger directory is created, the
     ledger lock is taken, or anything is signed.

**Regressions** (all pass):
- `test/unit/signing.test.mjs`: containment by components, both directly (`..cache` descendant
  inside; parent, prefix-sharing sibling and unrelated path outside) and through `keygen` (`..cache`
  under the default runs root refused, nothing created; two genuinely outside paths accepted).
- `test/unit/signing.test.mjs`: inspection failure for the key. An ancestor with mode 0311
  (traversable, not listable) refuses `keygen` before anything is created, and refuses `sign-evidence`
  with an existing key before anything is signed. A new nested key directory under a permitted parent
  still works.
- `test/unit/ledger.test.mjs`: inspection failure for the ledger, for both a new ledger under an
  unlistable ancestor and an existing ledger whose directory becomes unlistable. Both are refused
  with nothing signed, no ledger directory created, and nothing appended.

The inspection tests skip when run as root, where directory read permissions do not apply.

**Each regression detects the old behaviour.** Run against the pre-R1 `signing.mjs` (with a one-line
shim exposing its old containment function as `isWithin`), all three fail:
- containment: `isWithin` returned false for the `..cache` descendant;
- key inspection: `keygen` exited 0 under the unlistable ancestor;
- ledger inspection: `sign-evidence` exited 0 with an uninspectable ledger location.

Restored afterwards and verified by SHA-256.

**Results after R1 (Node 22.17.0, macOS):**
- **Full offline suite:** 240 tests, 239 pass, 0 fail, 1 skipped (the H02 case-folding skip). Per
  file:

  | File | Pass | Fail | Skipped |
  |---|---|---|---|
  | signing | 10 | 0 | 0 |
  | ledger | 10 | 0 | 0 |
  | evidence | 9 | 0 | 0 |
  | engine (includes the H05 invalid-limit privacy regression) | 29 | 0 | 0 |
  | confinement | 25 | 0 | 0 |
  | ZAYA | 10 | 0 | 0 |
  | evidence location | 19 | 0 | 1 |
- **Checks:** syntax, zero-dependency, forbidden-import (50 files), repository hygiene, privacy, and
  `git diff --check` including the new files all pass.
- **Benchmark:** two runs, 24/24, acceptance passed, byte-identical to each other: SHA-256
  `37abb9fa576971469446db0d9a0e6d576a814830593d630c44229fd94cff1d00`, the reviewed H06 digest.
- **Chain-head check:** the §12 verification against the accepted pre-H06 report (`7cdb7b06…11b62c`)
  passes for both runs. Exactly 24 chain heads differ, one per task, and restoring them reproduces the
  accepted report byte for byte.
- **Pending review:** the reference digest and thresholds.
