# Tantular Coder — Phase 1B H05 Implementation Report: Data Minimization

| Field | Value |
|---|---|
| Milestone | H05: data minimization (Phase 1B plan) |
| Status | **Revision R3 after independent review (R1: field-level minimal checks; R2: fixed schema keys and caller-controlled maps; R3: hash-shaped keys and per-map schemas; §4). Updated onto `main` at `1af71e2`; ZAYA test 4 aligned with the remote `minimal` default by owner decision (§11). Implemented locally and validated offline; awaiting independent re-review of the updated snapshot.** Not staged, committed or pushed. The owner has **ratified** the limits and decisions in §10 |
| Accepted baseline | `main` at `1af71e22110be01392a0519d636282f8a356f7bd` (PR #10, after the ZAYA Bifrost profile, PR #9). R1–R3 were developed and reviewed on `cf74b15d5ac1f4a481bedda4bde4654def7e31f1` (H04, PR #8) |
| Branch | Local only: R1–R3 on `feat/phase-1b-h05-data-minimization` from `cf74b15`; the update is applied in a separate local checkout at `1af71e2` |
| Development version | `0.2.0-alpha.1` (unchanged) |
| Validation runtime | Node.js v22.17.0, macOS; offline, with mock providers and loopback servers. Linux not run locally |
| Date | 2026-12-16 (R1, R2 and R3 the same day; update onto `1af71e2` after them) |

> **Claims discipline.** H05 reduces what a run sends to a provider and what it keeps in evidence.
> It does not make the provider trustworthy, and it does not stop the model from seeing the files it
> reads with tools.
> - The byte budget is measured in the engine (§3), not at the socket.
> - Minimal evidence replaces plaintext with hashes. Hashes of guessable values (for example file
>   paths) can still be confirmed by guessing.
> - No live or remote inference was run.

---

## 1. Summary

- **Context cap.** The first request names at most 50 repository entries. Beyond the cap it sends
  only the counts of omitted entries, never their names or content.
- **Chat request-body budget.** A per-run budget on the bytes of chat request bodies is checked
  before every chat request, including retries and later steps. Headers and capability-detection
  traffic are outside it. A request that would exceed it is not sent, and the run ends
  `budget_exhausted` (`PROVIDER_BYTE_BUDGET_EXHAUSTED`). The limit, the bytes sent per request and in
  total, and any refusal are recorded in the evidence.
- **Evidence levels.** `--evidence-level minimal|standard` is added.
  - Remote or cloud-backed providers default to `minimal`, including when capability detection
    reveals one.
  - `standard` is the pre-H05 behaviour.
  - `minimal` keeps only metadata that passes a field-level check, plus counts and hashes. It hashes
    workspace names, tool arguments, rationales, paths, messages, error texts, raw provider text and
    caller-supplied strings, and writes no proposal diffs.
  - Until capability detection confirms a local provider, events are recorded at a provisional
    `minimal` level (R1).
- **Retention.** The README now has an operator-managed retention recommendation. H05 does not add
  automatic deletion.
- **Benchmark.** The 24-task mock benchmark at `standard` is **byte-identical** to accepted H04.

## 2. Limits (ratified by the owner)

| Limit | Default | Hard cap | Configurable by |
|---|---|---|---|
| Named entries in the initial context (top-level names, then manifest paths) | 50 | 500 | engine option `minimization.maxContextEntries` only (no CLI flag) |
| Chat request-body bytes per run | 4 MiB (4,194,304) | 16 MiB (16,777,216) | `--max-provider-bytes n`; engine option `minimization.maxProviderBytes` |

**Basis for 50 named entries.** The benchmark fixtures name at most 5 entries. Fifty keeps a typical
repository's top level and manifests intact while bounding very wide repositories.

**Basis for 4 MiB.** With the default budgets (8 steps, 16 tool calls, 1 retry per step, 20,000-byte
tool results), the conversation re-sent on the last request is at most about 330 KB: 16 × 20 KB of
tool results plus the context and prompts.
- 8 steps × 2 attempts × 330 KB gives about 5.3 MB as a theoretical maximum. In practice the context
  grows step by step, so cumulative totals are much lower.
- A typical mock run sends 4–15 KB in total.
- 4 MiB therefore allows ordinary runs at default budgets with ample room, while stopping runaway
  context growth.

The cap is 16 MiB because the largest permitted budgets (10 steps, 20 tool calls, 2 retries) re-send
up to about 420 KB per request.

## 3. Chat request-body budget: definition and boundary

**Counted.** One charge per chat request, before it is sent:
- every retry;
- every later step, so the conversation context and the tool results sent back to the model are
  counted each time they are re-sent;
- for Ollama and OpenAI-compatible providers (`measure: provider-json-body`): the UTF-8 length of
  `JSON.stringify(provider.buildBody(req))`. `buildBody` is the provider's own body builder, and
  `src/providers/http.mjs` sends exactly `JSON.stringify(body)`;
- for providers without `buildBody`, the mock (`measure: engine-request-json`): the UTF-8 length of
  the canonical JSON of the engine request. That covers the system prompt, messages, tool specs,
  reasoning, sampling, token limits and residency. The per-request timeout is excluded because it
  varies with run time and would make counts non-deterministic.

**Not counted:**
- HTTP headers, including credentials;
- HTTP and TLS framing;
- the provider's own capability-detection requests, for example Ollama `POST /api/show` with
  `{"model": …}`. The engine does not build these; they carry no repository content;
- response bytes (inbound).

**Boundary.** The count is taken in the engine (`src/core/engine.mjs`), not at the `fetch` call in
`src/providers/http.mjs`, which is outside the authorized files.
- **By construction:** the counted bytes equal the request body the provider sends. `buildBody` is
  deterministic and the same function produces the sent body.
- **By measurement:** for both HTTP providers, tests check against loopback servers that the counted
  bytes equal the `Content-Length` of every chat request received, including multibyte text.
- **What this report claims:** a **chat request-body budget**. The measurements cover the Ollama and
  OpenAI-compatible chat bodies. Headers and capability-detection traffic are outside the budget.
- **What this report does not claim:** a limit on all bytes leaving the process. Counting detection
  requests and headers, or enforcing the limit at the `fetch` site, needs edits to
  `src/providers/*.mjs` (decision D2).

## 4. Evidence levels

### Level selection

| Situation | Level | Recorded `level_source` |
|---|---|---|
| `--evidence-level` given | as given (explicit `standard` is honoured for a remote provider) | `explicit` |
| No flag, the in-process mock provider | `standard` | `default` |
| No flag, remote, cloud-backed or `unverified` provider (before any request) | `minimal` | `default-remote` |
| No flag, any other provider, before capability detection | provisional `minimal` | `provisional-until-detection` |
| … detection confirms a local provider | `standard` from then on; earlier events stay `minimal` | `default` (`phase: post-detection`) |
| … detection reveals a cloud-backed model | `minimal`, final, before the first chat request | `default-remote` (`phase: post-detection`) |

**R1: provider classified remote only after detection.** In the first candidate, events recorded
before detection (run start, security exception, evidence location, the pre-detection consent check)
were written at `standard`, then the log was tightened. Review found that this left the workspace
name and caller-supplied strings in plaintext. R1 records those events at a provisional `minimal`
level whenever the provider's locality can still change at detection. Every event before the final
decision therefore already satisfies the final minimal policy; a test checks that each one is a fixed
point of the projection. A local Ollama run therefore has a few minimal events at its start. The
in-process mock cannot be reclassified, so the benchmark path is unaffected.

The level can only be tightened; `setLevel('standard')` on a minimal log throws. The one exception
is releasing the provisional level after detection confirms a local provider. The `search`
command sends nothing to a provider, so it is `standard` unless the flag is given.

### What `minimal` keeps (R1: field-level checks)

`minimal` is a **field-level** projection, applied after the existing secret redaction, on every
event and on the manifest. Objects and arrays are always walked, so each nested string is judged by
its own field. In the first candidate, whole subtrees were kept under allowlisted keys. Review found
that this kept the workspace name, raw provider text and nested caller-supplied strings. R1 removes
every subtree exemption.

| Kept only if the field's check passes | Check |
|---|---|
| mode, kind, locality, phase, level, level source, measure, verification, confinement mode and source, exception, normalized finish reason, consent kind | permitted values only |
| status, state, code, rule, short reasons (`verified`, `provider_error:HTTP_ERROR`) | identifier shapes |
| configured model names, **only inside the provider descriptor, the manifest provider block or a consent scope** | `^[A-Za-z0-9._:/-]{1,128}$` |
| endpoint host, profile id, capability identifiers, keep-alive, schema, version, run id, runtime identifiers, grant time | shape checks |
| tool names | registered tools only |
| numbers, booleans, null; hex digests under `*_sha256`, `*_hash` and `*_head` keys | — |

**R2: property names.** R1 judged values but kept every property name, so a caller-controlled key
(for example in a consent scope) was persisted in plaintext. R2 adds two rules:
- **Fixed schema keys.** Property names are kept only if they are fixed schema keys of events and the
  manifest (`SCHEMA_KEYS` in `src/audit/evidence.mjs`). The list was checked against every key the
  offline suite and the benchmark produce. Keys that appear only in tests that record arbitrary
  data, or inside tool arguments (which are hashed whole), are excluded.
- **Caller-controlled maps.** In a consent scope, only the approved fields (`endpointHost`, `model`)
  are projected.

Any other entry, at any depth, becomes `"sha256:<hash of the name>": "sha256:<hash of the value>"`.
This also covers provider capability keys declared in a profile. Standard evidence is unchanged.

**R3: two findings from the second review.**
1. **Hash-shaped caller keys.** R2 copied a property name spelled `sha256:` followed by 64 lowercase
   hex characters, so a caller could carry 32 bytes of data through a key by spelling it like a hash.
   R3 separates the two uses of the projection:
   - **Raw ingestion** (`minimizeEvidenceData`, used by the writer) never trusts a spelling. Every
     property name outside the schema is hashed, as is every string value that fails its field
     check, whether or not it looks like a hash.
   - **The fixed-point check** (`isMinimalProjection`, used only by tests and audits) re-projects
     already recorded data, treating this module's own hashes as already projected. The writer never
     calls it.
2. **Schema names reused in capability maps.** R2 kept any key that was a schema key anywhere, so a
   capability declared as `message` or `status` stayed readable. R3 applies a per-map schema at each
   map location (`MAP_SCHEMAS`). Only that map's approved fields are projected there:
   - consent scopes: `endpointHost`, `model` (unchanged);
   - provider capabilities: the fields of the provider contract (`Capabilities` in
     `src/providers/provider.mjs`): `nativeToolCalls`, `toolCallArgsFormat`, `reasoning`,
     `maxContextTokens`, `seed`, `streaming`, `systemPromptConflict`, `cloudBacked`, `decodingMode`;
   - the capability `reasoning` block: `control`, `levels`, `defaultOn`, `historyPolicy`.

   Extra entries become hashed name and value pairs. The enumerated capability values
   (`toolCallArgsFormat`, `control`, `historyPolicy`, `decodingMode`) are now checked against the
   contract's permitted values instead of a general identifier shape.

Replaced by `sha256:<hex>` of the redacted value:
- the **workspace directory name** (`run.started`, `manifest.workspace_name`);
- tool arguments (one hash of the whole canonical value; `args_sha256` unchanged) and rationales;
- paths, messages, validator and verifier errors, free-text reasons, call ids and reasoning text;
- **raw provider text**: response model ids, raw finish reasons, finish reasons outside the
  normalized set, error bodies and locality reasons;
- **caller-supplied strings**: confinement sources and consent sources outside the permitted values,
  evidence-location paths and consent-scope values;
- the fixed lists of absent and enforced guarantees in `security.exception`. The exception id and
  the confinement mode are kept;
- any other string field, including fields added later.

**Artefacts.** Proposal diffs contain workspace content, so at `minimal` they are not written; the
evidence directory holds only `events.jsonl` and `manifest.json`. The diff is still returned to the
caller: the CLI prints it, and its JSON output reports `artifact: null`. Its SHA-256 stays in the
evidence.

**Verifier contract.** The verifier is unchanged. The hash chain covers the projected data, so
`verify-evidence` and `verifyEvidenceDir` work unchanged on minimal evidence (tested).

## 5. Compatibility decisions

| ID | Decision |
|---|---|
| C1 | **Benchmark and direct engine callers.** The protected runner calls `runTask` without H05 options, and its report includes each task's evidence chain head. The controls are always enforced (default context cap, default byte budget, remote → minimal). The full H05 record (`data.minimization` event, per-request `provider_bytes`, totals, manifest block) is written when the caller supplies `minimization`, which the CLI always does. Without it, a record is written only when a control takes effect: a capped context, a refused request or a minimal level. Default local runs therefore keep their pre-H05 evidence, and the benchmark stays byte-identical. |
| C2 | **Additive schema.** New event types `data.minimization` and `provider.budget_exhausted`. New fields `context` (on `context.built`), `provider_bytes` (on `model.request` and `run.finished`) and `data_minimization` (in the manifest). The manifest schema string stays `tantular-coder.run-manifest/1`. At `minimal`, existing string fields keep their names but hold `sha256:<hex>` values. |
| C3 | **No proposal artefact at `minimal`.** CLI JSON reports `artifact: null`; the diff is in the command output only. |
| C4 | **CLI output.** The JSON summary gains `provider_bytes` and `evidence_level`; the text output gains two lines. Existing keys are unchanged. |
| C5 | **Invalid limits.** Values below 1, non-integers and values above the hard cap are refused like other budgets: CLI exit 2 before the evidence log opens; engine status `failed` (`BUDGET_INVALID` or `BUDGET_ABOVE_CAP`) with no request sent. |
| C6 | **doctor.** `doctor` carries `--max-provider-bytes` and `--evidence-level` into the confined command it prints. `doctor`'s `hard_caps` output is unchanged. |
| C7 | **`--retain-reasoning` with `minimal`.** The reasoning text is hashed, so it is not retained. |
| C8 | **Retained metadata (R1).** Only field-checked metadata is kept at `minimal`; the workspace directory name and the evidence-location paths are hashed. Configuration identifiers that pass their shape check (for example a model name or profile id) are kept verbatim. |
| C9 | **Provisional minimal (R1).** Without an explicit level, a run records at `minimal` until detection confirms a local provider. A local Ollama run's first events are therefore minimal and the rest standard. The mock path is unchanged. |

## 6. Tests

Twelve new tests in `test/integration/engine.test.mjs` (seven in the first candidate, two added in
R1, one in R2, two in R3),
using synthetic fixtures, mock providers and loopback servers:

1. **Context cap.** Below (49), at (50) and above (51) the cap: unchanged summary at and below it.
   Above it, the 51st name is never sent and only counts are. Manifest paths are capped after
   top-level names, and the cap applies without options.
2. **Byte accounting:**
   - multibyte goal and file (UTF-8 bytes, not characters);
   - tool results and repeated context are counted on every later request; retries are counted;
   - an exact-budget run completes;
   - an over-budget first request reaches the provider 0 times;
   - exhaustion after a tool result and exhaustion on a retry both stop at the refused request;
   - invalid limits send nothing.
3. **On the wire, OpenAI-compatible.** A loopback endpoint, classified `unverified` (non-local) and
   used with consent: counted bytes equal each request's `Content-Length`; the endpoint defaults to
   `minimal`; an over-budget run sends nothing to the server.
4. **On the wire, Ollama.** Loopback: chat bodies match `Content-Length`; detection requests are
   outside the count.
5. **Evidence levels:**
   - remote default, with and without options; explicit `standard` on remote; explicit `minimal` on
     local;
   - a local run without options keeps the pre-H05 evidence;
   - detection revealing a cloud-backed model tightens the level before the first request;
   - the level is never loosened.
6. **Minimal evidence.** A propose run whose workspace file names, file content, tool arguments,
   search query, rationale, reasoning and error paths all carry a synthetic canary. The persisted
   evidence holds no canary, path, rationale or diff, and only `events.jsonl` and `manifest.json`
   exist. The chain verifies, and the hashes match recomputed values.
   - A model-invented tool name is hashed.
   - A rejected plan's reason, which quotes model output, is hashed in the events and the manifest.
   - The same run at `standard` keeps the plaintext, which shows the checks are meaningful.
7. **CLI, in process.** `--evidence-level minimal` with `--max-provider-bytes`: no artefact, no
   canary, the chain verifies. The default for mock is `standard` with the 4 MiB limit recorded.
   Invalid values exit 2.
8. **R1: workspace names, nested caller-supplied strings and raw provider text.** These carry the
   canary:
   - the workspace directory name;
   - a confinement source, an evidence-location path, a consent source and a consent-scope value;
   - a tool-call id and a model name that fails its shape check;
   - a provider error message and an unnormalized finish reason;
   - over loopback HTTP, a response model id and an HTTP 500 error body.

   No canary reaches the persisted event log, manifest or any artefact. The chain verifies, and every
   recorded event is a fixed point of the minimal projection. Metadata that passes its checks is
   kept: mode, provider kind, locality, budgets, the configured model name, the normalized finish
   reason, the confinement mode and the manifest schema.
9. **R1: a provider classified remote only after capability detection.** Run with and without H05
   options, in propose mode, with the workspace name, an evidence-location path and the file content
   carrying the canary:
   - every event before the post-detection decision (including `security.exception`) is already a
     fixed point of the minimal policy;
   - the persisted log, manifest and artefacts hold no canary, and no proposal directory exists;
   - the chain verifies, and the manifest records `default-remote`.
10. **R2: caller-controlled property names.** The canary is the name of a consent-scope key and of a
    declared provider capability. The persisted event log and manifest hold no canary, and the chain
    verifies.
    - The approved scope fields are kept and pass their checks.
    - The extra scope entry and the extra capability become hashed name and value pairs, while fixed
      schema keys such as `nativeToolCalls` are kept.
    - Every event is a fixed point of the projection.
    - The same run at `standard` records the map as given (pre-H05 behaviour).
11. **R3: a hash-shaped consent-scope key.** The scope holds a key spelled `sha256:<64 hex>` that
    encodes the canary, and a key named `message` (a schema name valid elsewhere). The test reads
    the persisted `events.jsonl` and sealed `manifest.json`:
    - the raw key and the canary appear in neither;
    - the manifest scope is exactly the two approved fields plus two hashed name and value pairs;
    - the chain verifies, and every persisted event passes the fixed-point check;
    - the same inputs at `standard` keep the original keys and values.
12. **R3: capability keys that reuse schema names.** The provider declares capabilities `message`
    and `status`, and a `state` entry inside its reasoning block. In the persisted `events.jsonl`:
    - none of these names is kept, and each becomes the expected hashed pair;
    - the approved fields stay readable;
    - no canary is persisted, and the manifest holds no capability map;
    - the chain verifies;
    - the same inputs at `standard` keep the original keys and values.

**Both R3 regressions detect the R2 behaviour.** Run against the R2 `src/audit/evidence.mjs`, with
only a one-line fixed-point helper added so the test file loads:
- test 11 fails with "the raw hash-shaped key is persisted";
- test 12 fails with "capability key "message" persisted by name".

Against R3 both pass.

**Mutation checks (23), all caught** (sources restored and verified by SHA-256 after each):
- byte charge disabled;
- request sent despite refusal;
- context cap disabled;
- minimal projection disabled;
- artefact written at minimal;
- remote default disabled;
- arguments not hashed as a whole;
- characters counted instead of bytes;
- retries not counted;
- invented tool names kept;
- manifest not minimized. This one survived until the rejected-reason case was added;
- provider body not measured;
- R1: workspace name kept;
- R1: response model id kept;
- R1: no provisional minimal level before detection;
- R1: nested confinement source and evidence-location paths unchecked;
- R1: raw finish reason kept;
- R1: provisional level never released (a local Ollama run would stay minimal);
- R2: unknown property names kept;
- R2: consent scope not restricted to its approved fields. This survived R3's first run, because no
  scope key reused a global schema name; test 11 now includes `message`;
- R3: raw input treated as already projected (the hash-shaped key bypass);
- R3: the capability-map schema off;
- R3: the nested capability `reasoning` schema off.

## 7. Validation results

| Check | Result |
|---|---|
| `node --check` (bin and the 6 changed modules) | pass |
| `check-zero-deps.mjs`, `check-forbidden-imports.mjs` (48 files) | pass |
| Full offline suite (R3 on `cf74b15`) | **205 tests: 204 pass, 0 fail, 1 skipped** (H04: 193, 192 pass, 1 skipped; +12). The skip is the existing H02 case-sensitive-only identity case: this filesystem folds case |
| Full offline suite (on `1af71e2`, after the §11 resolution) | **215 tests: 214 pass, 0 fail, 1 skipped.** Same skip. Before the resolution: 213 pass, 1 fail (ZAYA test 4) |
| Benchmark at `standard`, two runs (R3, and again on `1af71e2`) | 24/24, acceptance passed. Report SHA-256 `7cdb7b067185779932242fa933ea3dddcbb647a500ed37b596f291cbc811b62c` every time, **byte-identical** to the accepted H04 report |
| `git diff --check` | pass |

**Benchmark variance: none.** The benchmark path supplies no H05 options, uses a local provider, and
its fixtures name at most 5 entries. No H05 control takes effect there, so no evidence changes (C1).

## 8. Changed files

| File | Change |
|---|---|
| `src/core/budgets.mjs` | byte-budget accounting, limit specs and resolution |
| `src/core/engine.mjs` | context cap, per-request byte check before sending, level selection, H05 evidence |
| `src/audit/evidence.mjs` (protected) | `minimal` level: allowlist projection, no artefacts, tighten-only level |
| `src/cli/args.mjs` | `--evidence-level`, `--max-provider-bytes`, help text |
| `src/cli/main.mjs` | flag validation before evidence opens, options passed to the engine, output, doctor carry-over |
| `test/integration/engine.test.mjs` | twelve H05 tests |
| `test/integration/zaya-bifrost-profile.test.mjs` | test 4 expects the remote `minimal` default (§11); added to the boundary by owner authorization |
| `README.md` | data minimization and retention recommendation |
| `docs/PHASE_1B_H05_IMPLEMENTATION_REPORT.md` (protected) | **new**: this report |

No benchmark fixture, threshold or protected test changed. `package.json` and the version are
unchanged.

## 9. Remaining gaps and residual risks

- **Engine-level measurement only (§3):** detection requests, headers and framing are not counted,
  and the limit is not enforced at the `fetch` site.
- **What the model still sees:** the model receives full tool results (up to 20,000 bytes each)
  within the budget. The cap limits only the initial context. Data the model reads through tools
  still reaches the provider.
- **Hashes of guessable values:** a path, a short argument, a workspace name or a fixed reason can be
  confirmed by hashing candidates. `minimal` keeps plaintext out; it does not make values secret.
- **Metadata kept at `minimal`:** configuration identifiers that pass their shape checks (configured
  model name, profile id, endpoint host), counts, sizes and timings. An operator who puts sensitive
  text into an identifier-shaped model name or profile id would see it kept.
- **Less detail at `minimal`:** the lists of absent and enforced guarantees in `security.exception`
  are hashed. The exception id and the confinement mode remain.
- **Contract coupling (R3):** a capability field added to the provider contract later is hashed at
  `minimal` until it is added to `MAP_SCHEMAS`. This fails safe. Map schemas exist for consent
  scopes and capabilities only. Other maps are covered by the global schema list, where a
  caller-controlled key that reuses a schema name would stay readable. The keys collected from the
  offline suite and benchmark showed no other caller-controlled map, but that is a review finding, not
  a guarantee.
- **Schema list maintenance:** a new fixed key added to evidence later is hashed at `minimal` until
  it is added to `SCHEMA_KEYS`. This fails safe: detail is lost, but nothing leaks.
- **Mixed levels:** a local Ollama run without an explicit level has minimal events before detection
  and standard events after it (C9).
- **Retention:** retention is a recommendation only; nothing is deleted automatically.
- **Not updated (outside the boundary):** `docs/SECURITY-MODEL.md` (threat and limitation text for
  H05), `test/helpers/engine.mjs` (the H05 tests use their own runner) and
  `test/integration/cli.test.mjs` (the CLI is tested in process instead).
- **Platforms:** Linux was not run locally; CI covers it once published.

## 10. Decisions (ratified by the owner)

| ID | Decision | Ratified |
|---|---|---|
| D1 | Limits: 50 named context entries by default, capped at 500; 4 MiB of chat request bodies per run by default, capped at 16 MiB | Yes |
| D2 | Budget scope: a **chat request-body budget**. Headers and capability-detection traffic are outside it (§3) | Yes |
| D3 | Keep the standard-mode compatibility path (C1). The accepted benchmark report must stay byte-identical | Yes |
| D4 | `docs/SECURITY-MODEL.md` stays outside H05; updating it is a separate scope decision | Yes |
| D5 | The context-cap CLI flag is deferred | Yes |

## 11. Update onto `main` at `1af71e2`

`main` gained two merges after `cf74b15`:
- PR #9 (`3be69d4`): the deployment-specific ZAYA Bifrost profile, with explicit opt-in, a pinned
  model ID and required remote consent;
- PR #10 (`1af71e2`): release references in `README.md` and `docs/SECURITY-MODEL.md`.

The R3 diff was applied unchanged to a separate checkout at `1af71e2`. Seven files applied cleanly.

**`README.md` (textual overlap, resolved).** PR #10 replaced the one-line ZAYA pointer with a
"ZAYA through a Bifrost gateway" section, at the place where H05 adds its "Data minimization"
subsection. Both are kept in full:
- "Data minimization" stays directly after the live-smoke line, as in R3;
- the ZAYA section follows unchanged.

No line of `main`'s README is removed.

**ZAYA profile behaviour (preserved).** At `minimal`, which is the default for this always-remote
profile:
- the pinned model ID `Zyphra/Zyphra/ZAYA1.5-8B-Diffusion` passes its shape check and is kept in
  the provider descriptor;
- the profile id, remote locality and consent records are kept;
- the capability fields of the profile are all in the capability map schema;
- explicit opt-in, model pinning and the consent requirement are unchanged; H05 does not touch
  `src/providers/`.

Nine of the ten ZAYA tests pass unchanged.

**Conflict (resolved by owner decision: option B).** ZAYA test 4 ("confined read-then-propose through the
normal client path") fails. It runs a remote propose without `--evidence-level` and expects the
proposal diff to be persisted under `proposals/` in the evidence directory. Under reviewed H05
behaviour, a remote run defaults to `minimal`, which writes no proposal artefact (`artifact: null`),
so the test fails reading the artefact path.

Making them agree needs one of two things:
- an edit to `test/integration/zaya-bifrost-profile.test.mjs`, which is outside the eight authorized
  files;
- a change to reviewed H05 behaviour.

Two throwaway variants of that test were run in the scratch checkout and then removed:
- **A:** pass `--evidence-level standard` explicitly. The test passes unchanged otherwise.
- **B:** keep the remote default and expect `minimal`: no artefact, no `proposals/` directory, and a
  `data.minimization` level of `minimal`. The test passes. Its other assertions also hold at
  `minimal`: model ID, profile id, locality, consent, capabilities, response states, tool names and
  authorizations.

**Resolution.** The owner chose option B and extended the H05 boundary to nine files, adding
`test/integration/zaya-bifrost-profile.test.mjs`. Only test 4 changed, and the invocation still
passes no `--evidence-level`, so the test exercises the remote default:
- the expected patch is verified through the operator-facing output (the proposal diff in the
  command's JSON);
- the proposal record has `artifact: null`;
- no `proposals/` directory exists in the evidence directory;
- the sealed manifest records `data_minimization.evidence_level: minimal`, with level source
  `default-remote`;
- the evidence chain verifies (the existing assertion).

Every other ZAYA assertion is unchanged: the pinned model ID, Bearer header, structured tool calls,
reasoning stripping, unchanged workspace, run-start provider record, consent, capabilities,
response states, tool names, authorizations, and the absence of the key and reasoning text.
