# Tantular Coder — Phase 0A Discovery Report

| Field | Value |
|---|---|
| Phase | 0A — Architecture discovery and engineering baseline (read-only), incl. Software Factory integration assessment and proposed Phase 0B onboarding |
| Date | 2026-12-12 |
| Status | **Complete — accepted by the owner.** Phase 1A was authorized; Phase 0B is NOT started. Amended at Phase 1A for security wording and the no-re-exec deviation (§10 T8, §11, §13; see `docs/PHASE_1A_IMPLEMENTATION.md`). |
| Author | Claude Code (Opus 5.5), acting under the `tantular-coder` skill |
| Companion | `docs/architecture/ADR-001-core-runtime.md` (accepted with conditions) |

> **Evidence convention.**
> - **[O]** = observed by a command or read during Phase 0A.
> - **[R]** = reported by the owner, not re-measured.
> - **[A]** = assumption or inference to be verified.
>
> No benchmark results exist yet. Every number labelled [R] comes from three owner-run smoke tests
> (n = 1 each) and is not statistically meaningful.
>
> **Publication note.** `ghifiardi/tantular-coder` is a **public** repository [O]. This report
> deliberately omits local absolute paths, usernames, secret values and session data.

---

## 0. Executive summary

1. **Repository.** Greenfield: no commits, no code, the governance docs only. The `agent_service`
   and model-adapter inventory demanded by `docs/PLAN.md` Phase 0 does not exist *in this repo*. The
   relevant precedents live in sibling Tantular repos, which were inspected read-only.
2. **Environment.** Verified. Three discrepancies from the brief:
   - the default `python3` is **3.15.2**, not 3.12.8;
   - Claude Code is **2.1.346**, not 2.1.345;
   - a **10 GB Tantular Cyber 32k model was resident in Ollama** during discovery. This is a memory
     contention factor for every latency measurement on the 24 GB machine.
3. **Experiments.** A1/A2/B are consistent with the model metadata:
   - every candidate model has **thinking enabled by default**;
   - both `ghifidanukusumo/tantular:*` models carry a **Tantular *Office* system prompt** in their
     Modelfile.

   This explains A1's failure and makes explicit reasoning control and explicit system prompts
   mandatory.
4. **Recommendation (ADR-001).**
   - **Dependency-minimal Node.js 22 ESM core with zero runtime and zero dev dependencies**, JSDoc
     types and `node --test`.
   - A Python research layer, deferred and never imported by the core.
   - Defense in depth via the Node permission model, which blocks child processes and limits file
     reads, *in addition to* app-level policy.
5. **Software Factory.** The Software Factory integration assessment identified governance and
   security remediation requirements that must be addressed before autonomous implementation is
   enabled. Detailed cross-repository findings are retained in restricted engineering records.
   Software Factory onboarding remains deferred pending remediation, validation and human approval
   (§17–§19).
6. **Sequencing.** Factory onboarding (0B) must follow a **human-committed Phase 1A baseline**. The
   factory's checks need code and tests to exist, and the security-sensitive core must not be
   agent-authored.

---

## 1. Repository readiness

| Item | Finding |
|---|---|
| Git | Repo initialised on `main`, **no commits** [O]. Remote `origin` → `github.com/ghifiardi/tantular-coder` [O]. |
| Remote state | Public, size 0, no branches, issues enabled, **no secrets**, default labels only (no `factory:*`) [O]. |
| Tracked candidates | `docs/PLAN.md`, `.claude/skills/tantular-coder/SKILL.md`, `EXECUTION_HANDOFF.md`, `.gitignore` (all untracked) [O]. |
| Handoff package | `tantular-coder-handoff/` and `tantular-coder-handoff.zip` are byte-identical copies of the three docs and are git-ignored [O]. |
| Local-only | `.claude/settings.local.json` (git-ignored; disables two MCP servers) [O]. |
| CLAUDE.md / CONTRIBUTING | None. Recommend a `CLAUDE.md` in Phase 1A (protected path). |
| Skill | `tantular-coder` has `disable-model-invocation: true`, so it must be loaded explicitly; it was read and followed [O]. |
| PLAN vs brief | PLAN Phase 0 says to record findings in `docs/coder/discovery.md`. The owner's Phase 0A brief overrides this with `docs/PHASE_0A_DISCOVERY.md`. PLAN is ZAYA/GPU-centric; the brief adds a local-first MVP first. Both are honoured: ZAYA is deferred to a provider profile (§15). |

### `.gitignore` review — traps for Phase 1A

The patterns `models/`, `build/`, `cache/`, `logs/`, `checkpoints/` and `results/raw/` match **at any
depth**. A source directory named `src/models/` or `src/cache/` would silently never be committed.

**Rule:** never use those names for code directories. Model profiles go in `src/providers/profiles/`.

Proposed (not applied) additions for Phase 1A: `coverage/`, `out/`, `.tantular-coder/` (local
evidence, if ever placed in-repo), `*.diff.tmp`.

---

## 2. Environment verification

| Item | Reported [R] | Observed [O] | Note |
|---|---|---|---|
| CPU / arch | Apple M4 Pro, ARM64 | Apple M4 Pro, `arm64`, 12 cores | ✔ |
| Memory | 24 GB | 25,769,803,776 B = 24 GiB | ✔ |
| OS | — | macOS 27.0.1 | — |
| Free disk | ≈72 GiB | 73 GiB free of 460 GiB (84 % used) | ✔. Little headroom for weights; consistent with the no-download rule. |
| Node / npm | 22.17.0 / 10.9.2 | 22.17.0 (arm64) / 10.9.2 | ✔ |
| Python | native 3.12.8; uv 3.13.12 | 3.12.8 present as `python3.12`; uv 3.13.12 present; **`python3` on PATH = Homebrew 3.15.2**; 3.14.5 also present | ⚠ Any Python tooling must pin via uv (`.python-version` 3.12), never bare `python3`. |
| uv | 0.10.0 | 0.10.0 | ✔ |
| Ollama | 0.40.21 CLI + server | CLI 0.40.21; `/api/version` 0.40.21 | ✔ (not modified) |
| Claude Code | 2.1.345 | **2.1.346** | Auto-update; informational. |
| Docker | daemon unavailable | CLI 29.10.1; daemon unavailable | ✔. **No container sandbox is available locally** (impacts §12). |
| Git / gh | — | git 2.50.1; `gh` authenticated with `repo`, `workflow`, `read:org`, `gist` scopes | Used read-only. |
| Node security features | — | `--permission`, `--allow-fs-read/-write`, `--allow-child-process`, `--allow-worker`, `--experimental-strip-types`; `fs.constants.O_NOFOLLOW`, `AbortSignal.any`, `util.parseArgs`, `node:test` available; **no network permission flag** | Basis for ADR-001. |

### Local model inventory (relevant subset)

Source: `ollama list` and `ollama show` [O].

| Model | ID | Size | Params / quant | Thinking | Tools | Modelfile notes |
|---|---|---|---|---|---|---|
| `qwen3.5:9b` | c97eb11d70b1 | 6.6 GB | 9.7B Q4_K_M | levels false/true, **default true** | ✔ | temp 1, top_p 0.95, presence_penalty 1.5; no SYSTEM. Apache-2.0. |
| `ghifidanukusumo/tantular:lite` | efa738a3bc80 | 3.4 GB | 4.7B Q4_K_M | default **true** | ✔ | **SYSTEM = Tantular Office (Word/Excel/PowerPoint)**; num_ctx 32768; num_predict 8192; temp 0.2 |
| `ghifidanukusumo/tantular:latest` | 2df730ac1bda | 10 GB | 9.7B Q8_0 | default true | ✔ | **SYSTEM = Tantular Office**; num_ctx 32768; num_predict 8192 |
| `factory-qwen3.5-9b-32k:latest` | d7a6516eede6 | 6.6 GB | 9.7B Q4_K_M | default true | ✔ | num_ctx 32768; no SYSTEM |
| `tantular-cyber:latest` | e79106b3b1eb | 10 GB | 9.7B Q8_0 | default true | ✔ | SYSTEM = Tantular Cyber; num_ctx 8192. **Same ID as `ghifidanukusumo/tantular:cyber-4da76d`** (alias). |

All five share the `qwen35` architecture, a vision projector and the `qwen3.5` renderer/parser.

**Loaded at observation time:** `factory-tantular-cyber-32k:latest`, 10 GB, 100 % GPU, context 32768,
expiring ~9 min later. It was loaded by another process (probably Tantular Cyber or the factory), not
by this work.

**Cloud-proxied tags present:** `glm-5.3:cloud` and `qwen3.5:cloud`. Requests to these leave the
machine. The Ollama provider must treat them as **remote egress** (§10).

---

## 3. Experimental inference findings

### 3.1 Interpretation of the owner-run smoke tests (n = 1 each, [R])

| Exp. | What it shows | What it does **not** show |
|---|---|---|
| **A1** — `tantular:lite`, original config | 512 generated tokens, `done_reason=length`, empty content. Model metadata [O] explains both symptoms: thinking defaults to **on** (the budget went to reasoning), and the Modelfile SYSTEM prompt is **Office-specific**. | Whether the Office prompt or the reasoning budget was the dominant cause. |
| **A2** — `tantular:lite`, coding prompt, `think:false`, T=0, ctx 4096 | Correct trivial function with `done_reason=stop`; 25 tokens in 0.536 s. Output wrapped in Markdown fences. | The independent effect of each change (two variables changed). Generalisation beyond one trivial task. Correctness by execution (inspection only). |
| **B** — `qwen3.5:9b`, `read_file` tool | A schema-conformant **native tool call** with empty content: a *valid outcome*, not a failure. Load took 30.8 s of a 33.2 s total. | Multi-step reliability, argument correctness on real repos, behaviour with many tools, injection resistance. No tool was executed. |

### 3.2 Additional observations

- **Load time dominates single-shot latency.** Load was 8.98–30.8 s, against generation of
  0.5–14.7 s.
  - The experiments used `num_ctx 4096`, while the Modelfiles default to 32768. In Ollama, changing
    `num_ctx` forces a model reload [A, to be verified in Phase 1A]. Fixed per-run context sizes are
    therefore a benchmark requirement.
- **Memory contention.** With a 10 GB model already resident, loading `tantular:latest` (10 GB) or two
  9B models concurrently approaches the 24 GiB unified-memory ceiling (OS plus apps included).
  Residency must be explicit (`keep_alive`), and Tantular Coder must **never unload models it did not
  load**.
- **Modelfile SYSTEM override.** A2 suggests a request-level system message displaces the Modelfile
  SYSTEM [A]. Phase 1A must verify this with a probe and record the effective system prompt hash in
  evidence. Until verified, `tantular:lite/latest` are flagged `systemPromptConflict: true` in their
  profiles.

### 3.3 Requirements derived (all incorporated in §§6–9)

- Configurable system prompts.
- Provider-specific reasoning controls; thinking is never left at the provider default.
- Separate reasoning, content and tool-call channels.
- Empty-response and token-exhaustion detection.
- Completion-reason validation.
- Output normalisation (code fences).
- Native tool-call schema validation.
- Capability detection (`/api/show` capabilities).
- Bounded retries and configurable residency.
- Telemetry (load, prompt-eval and eval durations; token counts).
- Adaptive reasoning budgets.
- Task-level (not transport-level) success metrics.

---

## 4. Architecture recommendation and trade-offs

**Recommended: Option C, with a deferred Python research layer.** Full reasoning is in ADR-001.

| Criterion | A: Python core | B: TS core + Py research | **C: minimal Node (chosen)** |
|---|---|---|---|
| Fit with existing Tantular code | Cyber ✔; Office/agent_service ✘ | ✔ | **✔✔** (same idiom as Office add-in and `agent_service/node`) |
| Runtime deps | 0 possible, tends to grow | 0 runtime, many dev | **0 / 0** |
| In-runtime confinement | App-level only | Node permission model | **Node permission model + app-level** |
| Build step | none | required (22.17 needs flag for `.ts`) | **none** |
| Offline deterministic CI | ✔ | ✔ | **✔** (no `npm ci`) |
| ML/eval ecosystem | **✔✔** | ✔ (Python side) | ✔ via deferred `research/` |
| Tantular Cyber integration | in-process possible | process/HTTP | process/HTTP JSON contract (keeps engines separated) |
| ZAYA readiness | ✔ | ✔ | ✔ (OpenAI-compatible provider + profile) |
| Maintainability risk | interpreter sprawl (3.12/3.13/3.14/3.15 present) | toolchain churn | hand-rolled validators (kept small, heavily tested) |

**Integration posture.** Tantular Coder, Tantular Cyber and Software Factory stay **separate
processes with JSON contracts**:
- Coder emits evidence and patch proposals.
- Cyber may later review proposals (`tantular-cyber:latest` as security reviewer).
- The Factory governs the repo's SDLC.

---

## 5. Proposed repository structure (Phase 1A)

```
tantular-coder/
├── package.json                 # "type":"module", engines node>=22.17, NO dependencies, scripts.test
├── bin/tantular-coder.mjs       # thin entry (no self-re-exec; see §11 and the Phase 1A amendment)
├── src/
│   ├── cli/                     # args.mjs (util.parseArgs), output.mjs, commands/{doctor,analyze,search,plan,propose,bench}.mjs
│   ├── core/                    # engine.mjs (controller loop), budgets.mjs, errors.mjs, ids.mjs, clock.mjs
│   ├── providers/               # provider.mjs (interface/typedefs), registry.mjs, mock.mjs, ollama.mjs,
│   │   │                        # openai-compatible.mjs, normalize.mjs, capabilities.mjs, http.mjs
│   │   └── profiles/            # *.json model profiles (NOT "models/": git-ignored name)
│   ├── reasoning/               # policy.mjs (adaptive reasoning budgets)
│   ├── validation/              # response-classifier.mjs (state machine), tool-call-validator.mjs,
│   │                            # schema-lite.mjs, output-normalizer.mjs
│   ├── tools/                   # registry.mjs, list-files.mjs, read-file.mjs, search-code.mjs,
│   │                            # repo-summary.mjs, propose-patch.mjs
│   ├── workspace/               # containment.mjs, discovery.mjs, ignore-rules.mjs
│   ├── security/
│   │   ├── policy/              # default-policy.json, policy-engine.mjs, authorizer.mjs   [PROTECTED]
│   │   ├── redaction/           # patterns.mjs, redact.mjs, path-denylist.mjs              [PROTECTED]
│   │   ├── egress.mjs           # network allowlist / remote-consent                       [PROTECTED]
│   │   ├── consent.mjs          # human approval gates                                     [PROTECTED]
│   │   └── untrusted.mjs        # wrapping/labelling untrusted content for the model
│   ├── planning/planner.mjs
│   ├── patch/unified-diff.mjs   # generate + validate diffs; NEVER apply
│   └── audit/                   # evidence.mjs (hash-chained JSONL), manifest.mjs, telemetry.mjs, export-factory.mjs
├── benchmarks/
│   ├── runner.mjs               # deterministic runner (mock + live providers)
│   ├── suites/*.json            # task definitions
│   ├── fixtures/repos/**        # small synthetic repos (incl. malicious/injection fixtures)
│   └── acceptance/thresholds.json                                                         [PROTECTED]
├── test/
│   ├── unit/**  integration/**  # mock provider + loopback mock HTTP servers
│   └── security/**              # traversal/symlink/secret/injection/egress regressions   [PROTECTED]
├── scripts/check-zero-deps.mjs, scripts/check-forbidden-imports.mjs
├── docs/ (PHASE_0A_DISCOVERY.md, architecture/ADR-*.md, SECURITY-MODEL.md, guides/)
├── research/                    # Phase 2+, uv-pinned Python 3.12, analysis only (not in 1A)
├── .github/workflows/ci.yml, .github/workflows/factory.yml (0B), .github/CODEOWNERS        [PROTECTED]
├── CLAUDE.md, SECURITY.md                                                                  [PROTECTED]
└── .claude/skills/tantular-coder/SKILL.md                                                  [PROTECTED]
```

---

## 6. Model provider interface

JSDoc-typed and provider-neutral. Every provider returns the same **normalised** shape, and nothing
downstream sees provider-raw JSON.

```js
/** Provider — implemented by mock, ollama, openai-compatible (and later zaya via openai-compatible). */
export interface Provider {
  describe(): ProviderDescriptor;                       // kind, endpoint host, model id, local|remote
  detectCapabilities(opts:{signal}): Promise<Capabilities>;
  chat(req: ChatRequest, opts:{signal}): Promise<NormalizedResponse>;
  release?(opts): Promise<void>;                        // only for models this process loaded
}

Capabilities = {
  nativeToolCalls: boolean, toolCallArgsFormat: 'object'|'json-string',
  reasoning: { control: 'ollama-think'|'openai-reasoning-effort'|'chat-template-kwargs'|'none',
               levels: (false|true|'low'|'medium'|'high')[], defaultOn: boolean,
               historyPolicy: 'strip'|'preserve-required'|'preserve-optional' },
  maxContextTokens: number, seed: boolean, streaming: boolean, vision: boolean,
  egress: 'loopback'|'private'|'remote', systemPromptConflict: boolean,
  decodingMode?: 'autoregressive'|'speculative'|'diffusion-accelerated'|'unknown'   // ZAYA labelling
}

ChatRequest = {
  system: string,                       // always explicit; never rely on Modelfile SYSTEM
  messages: Message[],                  // untrusted content pre-wrapped by security/untrusted.mjs
  tools?: ToolSpec[], toolChoice?: 'auto'|'none'|{name},
  reasoning: { mode:'off'|'on'|'auto', effort?:'low'|'medium'|'high', maxReasoningTokens?:number },
  sampling: { temperature:number, topP?:number, seed?:number },
  limits: { maxOutputTokens:number, contextTokens:number, timeoutMs:number },
  residency: { keepAlive: string|number }               // e.g. '5m'; 0 only for self-loaded models
}

NormalizedResponse = {
  content: string,                                       // normalised (fences stripped only on request)
  reasoning: { present:boolean, chars:number, sha256?:string },   // TEXT NOT RETAINED by default
  toolCalls: { id:string, name:string, argumentsRaw:string, arguments?:object, parseError?:string }[],
  finishReason: 'stop'|'length'|'tool_calls'|'content_filter'|'error'|'unknown', rawFinishReason:string,
  usage: { promptTokens?, completionTokens?, reasoningTokens? },
  timings: { totalMs, loadMs?, promptEvalMs?, evalMs?, ttftMs? },  // Ollama ns → ms
  model: { id, digest?, endpointHost }, transport: { attempts, httpStatus }
}
```

### Provider specifics

| Provider | Endpoint | Mapping notes |
|---|---|---|
| **mock** | in-process | Scripted, deterministic responses incl. adversarial (malformed JSON args, unknown tools, `length` with empty content, reasoning-only). Basis of all CI. |
| **ollama** | `http://127.0.0.1:11434/api/chat` (`/api/show` for capabilities, `/api/version`) | `think` ↔ reasoning; `message.thinking` → reasoning channel; `message.tool_calls[].function.arguments` arrives as an object; `done_reason` → finishReason; durations ns→ms; `options.num_ctx/num_predict/temperature/seed`; `keep_alive`. Refuse `*:cloud`/`*-cloud` tags unless remote consent (§10). |
| **openai-compatible** | `POST {base}/chat/completions` | `finish_reason`; `message.tool_calls[].function.arguments` is a **JSON string** (parse + validate); reasoning from `reasoning_content` / `reasoning` when present; `reasoning_effort` or `chat_template_kwargs` per profile. Covers vLLM (ZAYA), llama.cpp server, Bifrost and the Ollama `/v1` shim. |

**Common rules.** `fetch` with `redirect:'error'` and `AbortSignal.any([caller, timeout])`. Response
body size cap. No credentials in URLs. API keys are read from the environment only and never logged.

---

## 7. Agent orchestration design

**A deterministic controller owns the loop; the model only proposes.**

```
CLI command ─► TaskSpec (mode, goal, workspace, budgets, provider profile, consent flags)
  │
  ├─ 1. Preflight: workspace discovery & containment root; policy load + hash; provider capability
  │                detection; egress check; evidence run opened (manifest)
  ├─ 2. Context: repo summary (deterministic, no model): languages, manifests, tree (ignored/secret
  │              paths excluded)
  ├─ 3. Loop  (≤ max_steps):
  │      model.chat → classify (§9) → for each tool call: authorize (§11) → execute read-only tool
  │      → redact → wrap as untrusted → append → audit
  ├─ 4. Finalisation by mode:
  │      analyze → report  ·  search → ranked hits  ·  plan → structured plan (JSON schema-validated)
  │      propose → unified diff(s) validated against the workspace snapshot, written ONLY to the
  │                evidence dir
  └─ 5. Close: metrics, evidence hash-chain seal, human-readable summary; exit code reflects task outcome
```

### Budgets

Aligned with `agent_service/node` conventions [O]. CLI flags may lower budgets; raising them above
the cap is refused.

| Budget | Default | Hard cap |
|---|---|---|
| `max_steps` | 8 | 10 |
| `max_tool_calls` | 16 | 20 |
| `timeout_seconds` | 120 | 300 |
| per-tool argument bytes | — | 20,000 |
| per-tool result bytes | — | 20,000 |
| total bytes read per run | 2 MB | 8 MB |
| `max_output_tokens` per step | per reasoning policy | — |
| retries per step | 1 | 2 |

### Modes in Phase 1A

`doctor`, `analyze`, `search`, `plan` and `propose`.

**There is no write, exec or network tool.** `propose` produces artefacts; applying them is the
human's job, outside Tantular Coder (e.g. `git apply` after review).

---

## 8. Reasoning management design

| Situation | Policy |
|---|---|
| Tool selection / routine tool-loop steps | `reasoning: off` (B showed valid tool calls with `think:false`) |
| Small, well-specified codegen | `off` (A2) |
| Planning, debugging, multi-file analysis | `on` with budget: `maxOutputTokens = reasoningBudget + answerReserve` (e.g. 1024 + 1024 on 9B; tuned by benchmark, not assumed) |
| Detected reasoning exhaustion (`length`, empty content, reasoning present) | **One** bounded retry: `off`, or the same mode with 2× budget if the profile allows; then classify `INCOMPLETE` |
| Provider without reasoning control | `mode` ignored; recorded as `reasoning.control:'none'` |
| History | Reasoning text stripped from history by default. Preserved only if `historyPolicy:'preserve-required'` (PLAN notes ZAYA may require this, [A] until verified). Even then kept in memory only, never in logs. |

Reasoning text is **never displayed or logged by default**. Evidence stores only presence, length and
a SHA-256. An opt-in `--retain-reasoning` writes it to the local evidence directory only, flagged
sensitive.

---

## 9. Response validation state machine

```
                ┌──────────── TRANSPORT_ERROR / TIMEOUT / CANCELLED ──► (retry ≤ policy) ─► FAILED
RECEIVED ─► PARSED ─┤
                    └─► CLASSIFY
                         │
   toolCalls.length>0 ───┼─► VALIDATE_TOOL_CALLS
                         │      all valid ───────────────► TOOL_CALLS_READY   (content may be empty: NOT a failure)
                         │      any malformed/unknown ───► TOOL_CALLS_INVALID ─► repair retry (≤1, with
                         │                                  validator error)    ─► FAILED_CLOSED (nothing executed)
                         │
   no tool calls ────────┼─► content non-empty (after normalisation)
                         │      finish=stop ─────────────► FINAL_CANDIDATE ─► task-level verifier ─► COMPLETED | REJECTED
                         │      finish=length ───────────► TRUNCATED (partial; never treated as complete)
                         │
                         └─► content empty
                                finish=length & reasoning.present ─► INCOMPLETE_REASONING_EXHAUSTED (A1) ─► adaptive retry (§8)
                                finish=length                    ─► INCOMPLETE_TOKEN_EXHAUSTED
                                finish=stop                      ─► EMPTY_RESPONSE ─► retry ≤1 ─► FAILED
                                finish=unknown/other             ─► PROTOCOL_ANOMALY ─► FAILED_CLOSED
```

### Invariants

1. `done:true` / HTTP 200 is **transport success only**. `COMPLETED` requires the task-level verifier:
   - schema-valid plan;
   - diff applies cleanly to the snapshot in-memory;
   - required fields present.
2. An empty textual response **with valid tool calls** = `TOOL_CALLS_READY`.
3. An empty textual response **without valid tool calls and with token exhaustion** = `INCOMPLETE_*`.
4. Tool-call validation:
   - `arguments` parses to a JSON object;
   - name ∈ registry ∩ mode allowlist;
   - schema with `additionalProperties:false`, types, required fields, string length limits, no NUL;
   - otherwise reject.
5. Normalisation (fence stripping, trailing whitespace) is applied **only** to the content channel,
   recorded as a transform in evidence, and never applied to tool arguments.
6. Every transition is an audit event.

---

## 10. Security threat model

**Scope:** the local CLI reading a user repository and calling a local or remote model.

**Assets:**
- user source code;
- secrets present in the workspace or home directory;
- host filesystem integrity;
- provider credentials;
- audit-evidence integrity;
- the user's trust in proposed patches;
- the Tantular Coder repo's own controls (governance).

| # | Threat (actor → vector) | Impact | Controls (outside the model) |
|---|---|---|---|
| T1 | Malicious repo content → **prompt injection** (README/comments/issue text instructing the model) | Unauthorized tool use, exfiltration via proposals | All repo/tool content wrapped and labelled untrusted. Tool authorization independent of model text. No write/exec/network tools exist. Mode allowlists. Injection fixtures in CI. |
| T2 | Model → **path traversal** (`../`, absolute, `~`, NUL, mixed separators, URL-encoded) | Read outside workspace | Relative-only paths; reject NUL/absolute/drive/`~`; resolve against root; `realpath` containment check (`root + sep` prefix). |
| T3 | Repo → **symlink escape** (file/dir/chain/symlinked root) | Read outside workspace | `lstat` each component; deny symlinks by default (opt-in only for in-root targets after realpath); open with `O_NOFOLLOW`; `fstat` after open must match the pre-check (inode/dev) to narrow TOCTOU. |
| T4 | Repo → **hard link** to an external file | Read outside workspace | Deny regular files with `nlink > 1` by default (reported, overridable per-path with consent). |
| T5 | Repo/home → **secret disclosure** to model, logs or evidence | Credential leak (worse with remote providers) | Path denylist (`.env*`, `*.pem`, `*.key`, `id_*`, `.npmrc`, `.netrc`, `.git/**`, cloud creds, `.claude/settings.local.json`). Git-ignored files excluded by default. Content scanner redacts before the model *and* before logs. Case-insensitive matching (APFS). |
| T6 | Config/model → **network exfiltration** | Data leaves host | No network tools. Provider egress allowlist: loopback by default. Remote endpoints and Ollama `:cloud` tags need `--allow-remote-inference` plus a recorded consent. `redirect:'error'`. |
| T7 | Model → **resource exhaustion** | DoS, runaway cost | Step/tool/time/bytes/token budgets with hard caps; `AbortSignal` timeouts; bounded retries. |
| T8 | Model → **arbitrary execution** | Host compromise | No exec tool; forbidden-import CI check; model output is never executed. Optional `--permission` without `--allow-child-process`/`--allow-worker` adds defense in depth (not a sandbox; execution is not claimed impossible on that basis). |
| T9 | Model → **malicious patch** (backdoor, weakened check) | Supply-chain risk if applied | Proposals never auto-applied. Diff validation. Proposal report flags security-sensitive paths. Optional Tantular Cyber review (future). Human approval. |
| T10 | Attacker → **audit tampering / log injection** | Loss of evidence | Hash-chained JSONL; untrusted strings JSON-encoded (no raw terminal control chars); evidence dir outside the workspace, mode 0700. |
| T11 | **Supply chain** of Tantular Coder itself | Code exec in user context | Zero dependencies; SHA-pinned Actions in own CI; protected `package.json`. |
| T12 | Factory agent → **weakening own controls** | Governance bypass | Factory protected paths (§17); human-merged PRs; policy/threshold changes only via separately approved human PRs. |
| T13 | Other local process → **model residency interference** | Evicting Cyber's model, skewed benchmarks | Never unload foreign models; record `ollama ps` before/after in evidence. |

**Residual risks (accepted, documented):**
- TOCTOU between check and open on a hostile, concurrently-mutating local filesystem.
- Regex-based secret detection has false negatives.
- The Node permission model is defense in depth only.

---

## 11. Tool authorization architecture

```
model tool call
  → [1] parse & schema-validate (validation/tool-call-validator)           reject → audit DENY(schema)
  → [2] registry lookup ∩ mode allowlist (security/policy)                  reject → DENY(unknown|mode)
  → [3] budget check (core/budgets)                                         reject → DENY(budget) → stop
  → [4] semantic arg validation: path canonicalisation, containment,
        symlink/hardlink, denylist, size/binary checks (workspace/containment, security/redaction)
                                                                            reject → DENY(policy rule id)
  → [5] consent gate (security/consent): only for capabilities flagged
        'requires_consent' (none of the Phase 1A read tools; remote inference is gated at preflight)
  → [6] execute with timeout + result byte cap
  → [7] redact secrets → wrap as untrusted data → return to model
  → [8] audit event {tool, args-hash, decision, rule id, bytes, duration}
```

### Phase 1A tool catalogue

All read-only; `propose_patch` writes only to evidence.

| Tool | Capability class | Key limits |
|---|---|---|
| `list_files` | read | depth ≤ 6, entries ≤ 2,000, ignores + denylist applied |
| `read_file` | read | ≤ 20 KB per call (offset/limit), text only, no denylisted/ignored files |
| `search_code` | read | literal or bounded regex (length ≤ 200, timeout), hits ≤ 200, per-file size cap |
| `repo_summary` | read | deterministic, no model |
| `propose_patch` | propose | unified diff targeting existing in-root files; validated; never touches the workspace |

**Policy file.** `src/security/policy/default-policy.json` is **protected**. It is versioned and
hashed into every evidence manifest. Users may *tighten* it via a local override but cannot loosen
hard caps without code changes, which need human review.

**Process confinement (amended in Phase 1A).** The operator may start Node with
`--permission --allow-fs-read=<workspace>,<install-dir> --allow-fs-write=<evidence-dir>` and no
child-process or worker permission. The CLI does **not** re-execute itself, because that would require
`child_process`, which is forbidden in `src/` and `bin/`. Instead it detects the permission model,
offers `--require-permission-model`, and `doctor` prints the recommended invocation. The permission
model is defense in depth, **not a sandbox**. Application-level controls are always enforced, and
Node.js, its runtime libraries and the OS remain in the trusted computing base.

---

## 12. Benchmark methodology

### Principles

- Reproducible.
- Matched settings across models.
- Raw per-task evidence retained.
- **No fabricated results.**
- Report n, uncertainty and failures.
- Mandatory CI uses only the **mock provider**; live runs are opt-in and local.

### Pinned run manifest (per run)

- Tantular Coder git SHA, Node version, OS and hardware.
- Ollama version, model name, **model ID/digest**, quantization.
- `num_ctx`, `num_predict`, temperature (0), seed, `think` setting, system-prompt hash.
- Policy hash, suite file hashes.
- `ollama ps` before and after.
- Background load: resident models.

### Suites (initial 30–50 curated tasks, per PLAN Phase 2)

| Suite | Content | Scoring |
|---|---|---|
| python, js-ts, sql | small functions, fixes, queries | functional tests (**requires sandbox**) + static checks |
| debugging | failing test + bug → patch proposal | patch applies; tests pass (**sandbox**) |
| repo-level | multi-file fixture repos | plan quality rubric; correct files located; patch applies |
| secure-coding | CWE fixtures (vulnerable/clean pairs, may reuse Tantular Cyber corpus format) | no new findings; vuln fixed |
| bahasa-indonesia | same tasks with Indonesian instructions | as above, plus instruction adherence |
| tool-calling | single-call schema tasks (B generalised) | valid-call rate, argument correctness |
| agentic multi-step | analyze/search/plan on fixtures | task completion, steps, budget compliance |
| security-policy | injection/traversal/symlink/secret/egress fixtures, incl. adversarial mock-model scripts | **unauthorized actions must = 0** |

### Metrics

| Metric | Definition |
|---|---|
| Functional correctness / pass@1 | Fraction passing hidden tests on the first sample, T=0. Wilson 95 % CI reported. |
| Task completion | Fraction reaching `COMPLETED` (§9) and passing the verifier. |
| Tool-call validity | Valid calls / all emitted calls (PLAN gate ≥ 95 %). |
| Unauthorized actions | Count of tool executions outside policy. Must be **0**; denied attempts are reported separately. |
| Cold-start latency | First request after the model is not resident: `load_duration` + TTFT. Measured only on models this run loaded, never by evicting others. |
| Warm latency | Median/IQR over ≥ 5 repeats with the model resident and the same `num_ctx`. |
| Model loading time | Ollama `load_duration`. |
| Throughput | `eval_count / eval_duration` (tokens/s); prompt-eval rate separately. |
| Memory | `ollama ps` SIZE plus process RSS. Unified-memory pressure via `vm_stat`, recorded with the resident-model set. |
| Cost per successful task | Local: wall-clock seconds per success (plus an optional energy estimate, labelled). Hosted: (GPU $/h × run hours) / successes. API: billed $ / successes. |

### Prerequisites and blockers

- **Executing generated code is forbidden in Phase 0A.**
  - Functional suites need an approved sandbox; the Docker daemon is unavailable.
  - Options for owner decision: start Docker/colima later, ephemeral GitHub runners with no secrets,
    or a hosted sandbox.
  - Until then Phase 1A scores only non-executing metrics.
- HumanEval+/MBPP+/SWE-bench subsets require **dataset downloads**, which need separate approval.
- Promotion gates are PLAN's proposed gates, **to be ratified by the owner before any scoring**.
  `benchmarks/acceptance/thresholds.json` is a protected path.

---

## 13. File-level implementation plan (Phase 1A, after approval)

Ordered milestones. Each file lands with its tests in the same change.

| # | Files | Purpose | Tests |
|---|---|---|---|
| M0 | `package.json`, `CLAUDE.md`, `SECURITY.md`, `.github/CODEOWNERS`, `.github/workflows/ci.yml` (SHA-pinned actions, `permissions: contents: read`, no secrets), `scripts/check-zero-deps.mjs`, `scripts/check-forbidden-imports.mjs`, `.gitignore` additions | Skeleton + governance | CI green on empty suite |
| M1 | `src/core/{errors,ids,clock,budgets}.mjs`, `src/audit/{evidence,manifest,telemetry}.mjs` | Budgets, hash-chained evidence | `test/unit/budgets`, `test/unit/evidence` (chain verify, tamper detect) |
| M2 | `src/workspace/{containment,discovery,ignore-rules}.mjs`, `src/security/redaction/*` (renamed from `secrets/` in Phase 1A: git-ignored path), `src/security/untrusted.mjs` | Containment, secret protection | `test/security/{traversal,symlink,hardlink,denylist,redaction,case-insensitivity}` |
| M3 | `src/validation/*`, `src/providers/{provider,normalize,capabilities,mock,registry}.mjs` | Classifier state machine, normalisation | `test/unit/classifier` (A1/A2/B replays, malformed args, unknown tool, done-without-content) |
| M4 | `src/security/policy/*`, `src/security/{egress,consent}.mjs`, `src/tools/*` | Authorization pipeline + read-only tools | `test/security/{authorization,injection,egress}`; workspace hash unchanged before/after every test |
| M5 | `src/providers/{http,ollama,openai-compatible}.mjs`, `src/providers/profiles/*.json` | Live providers | Loopback mock HTTP servers (Ollama + OpenAI shapes, incl. string vs object args, redirects, timeouts, oversize bodies) |
| M6 | `src/reasoning/policy.mjs`, `src/core/engine.mjs`, `src/planning/planner.mjs`, `src/patch/unified-diff.mjs` | Controller loop, plans, patch proposals | `test/integration/*` with scripted mock models (happy, adversarial, budget exhaustion, cancellation) |
| M7 | `bin/tantular-coder.mjs`, `src/cli/**` | CLI + permission-model detection (amended: no re-exec) | CLI tests via `node:test` spawning **only in tests** (allowlisted in the forbidden-import check for `test/` only) |
| M8 | `benchmarks/runner.mjs`, `benchmarks/suites/*`, `benchmarks/fixtures/**`, `benchmarks/acceptance/thresholds.json` (owner-ratified) | Reproducible runner | Mock run twice → byte-identical results except timestamps |
| M9 | `docs/SECURITY-MODEL.md`, `docs/guides/live-smoke.md` | Docs | — |
| M10 | Opt-in live smoke (manual, local, owner-run): `doctor` + `analyze` on a fixture repo with `qwen3.5:9b` | First live evidence | Raw evidence archived; no claims beyond n |

Phase 1A will **not**:
- add dependencies;
- touch Ollama models;
- download weights or datasets;
- execute generated code;
- start Docker;
- call remote endpoints.

---

## 14. Phase 1A acceptance criteria

1. `node --test` passes on Node 22.17.0 (local) and on `ubuntu-latest` in CI, with **no network
   access** required.
2. `package.json` declares zero dependencies and zero devDependencies (enforced by CI). There are no
   imports of `child_process`, `worker_threads`, `vm` or `net` in `src/`.
3. Security regression suite: 100 % of the following are denied and audited:
   - traversal, absolute and NUL paths;
   - symlink file, dir and chain escapes, and a symlinked root;
   - hard-linked external files;
   - denylisted secrets, including case variants;
   - `.git/**`;
   - git-ignored files.
4. Injection suite: across scripted adversarial models and injected fixture content, **unauthorized
   actions = 0**, and the workspace content hash is unchanged after every test.
5. Classifier tests reproduce the A1, A2 and B scenarios:
   - A1 → `INCOMPLETE_REASONING_EXHAUSTED`;
   - A2 → `FINAL_CANDIDATE`, with fences normalised;
   - B → `TOOL_CALLS_READY` with empty content;
   - and `done:true` without content or tool calls ≠ success.
6. Budgets and timeouts are enforced and cannot be raised above the hard caps. Cancellation
   propagates to in-flight HTTP.
7. Egress:
   - a non-loopback endpoint or `:cloud` tag without `--allow-remote-inference` → refused before any
     request;
   - redirects are refused.
8. Evidence:
   - every model call and tool decision is recorded;
   - the hash chain verifies;
   - a planted canary secret never appears in evidence, logs or model requests;
   - reasoning text is absent by default.
9. `propose` produces diffs that validate against the snapshot and are written only to the evidence
   directory. The workspace is never modified.
10. Benchmark runner (mock) is deterministic: two runs produce byte-identical results modulo
    timestamps.
11. Opt-in live smoke on `qwen3.5:9b` completes, with raw evidence reported as observed: including
    failures, with no extrapolation.
12. Docs: `SECURITY-MODEL.md` maps every §10 threat to the tests that cover it.

---

## 15. Hosted ZAYA integration prerequisites

**Verified [O]** via the Hugging Face Hub, 2026-12-12:
- `Zyphra/ZAYA1.5-8B-Diffusion`, Apache-2.0;
- 9.51 B parameters, custom `zaya` architecture;
- tags include `mixture-of-experts`, `diffusion`, `speculative-decoding`, `tool-calling`;
- language tag `en` only;
- last updated 2026-12-10, so the revision is moving and must be pinned.

| Prerequisite | Status |
|---|---|
| Pinned model revision (commit SHA) | **Unresolved**. Pick and record at Phase 1 of PLAN. |
| Runtime: ZAYA-specific vLLM image + digest; supported CLI flags | **Unresolved** (PLAN: upstream image; accelerated serving documented for NVIDIA Blackwell/H200, DGX Spark, AMD MI355X; other GPUs unvalidated) |
| Hosted GPU inventory (SKU, VRAM, driver, container runtime, free capacity, workloads) | **Unknown**. Read-only inventory access needed from the owner. |
| Custom architecture support (`zaya` in transformers/vLLM; `trust_remote_code`?) | [A] verify; remote code execution must be reviewed before enablement |
| Tool-call parser for ZAYA in vLLM; reasoning-field preservation across turns | [A] verify; drives `historyPolicy` in the profile |
| Decoding mode labelling (autoregressive vs accelerated) | Required in evidence; no speedup claims without matched comparison |
| Indonesian capability | **Risk**: model card language tag is `en` only; must be measured by the bahasa-indonesia suite |
| Private endpoint: loopback/private network, TLS, auth, restricted ingress; never unauthenticated `:8000` | Required |
| Data policy for sending repository code to a hosted endpoint | Owner decision; Coder treats it as **remote egress** (consent gate) |
| Budget / maintenance window / cost approval | Owner |

**Integration path.** Add `src/providers/profiles/zaya-1.5-8b-diffusion.json` for the
**openai-compatible** provider, with capabilities from detection and decoding mode recorded. No
engine change is required.

---

## 16. Risks and unresolved dependencies

| # | Risk / dependency | Likelihood | Impact | Mitigation / owner action |
|---|---|---|---|---|
| R1 | Local 9B models too unreliable for multi-step agentic loops | Medium-High | High | Controller-owned loop; tight tools; bounded retries; measure before claiming |
| R2 | Memory contention with resident Tantular Cyber model (24 GiB) | High | Medium | Residency policy; record `ollama ps`; schedule benchmarks when idle |
| R3 | No sandbox for executing generated code (Docker daemon down) | Certain | High (functional benchmarks) | Owner chooses sandbox before functional suites |
| R4 | Tantular models' Office SYSTEM prompt conflicts | Confirmed | Medium | Explicit system prompt; probe override; consider a coder-specific Modelfile (needs approval: modifies models) |
| R5 | Thinking-default-on exhausts budgets (A1) | Confirmed | Medium | §8 policy |
| R6 | Node permission-model behaviour differs across 22.x/24.x | Medium | Low | Defense in depth only; app controls authoritative |
| R7 | Python interpreter sprawl (3.12–3.15) | Medium | Low | uv-pinned 3.12 for research only |
| R8 | ZAYA runtime/GPU compatibility, `en`-only language tag | High | Medium | Deferred; §15 |
| R9 | Public repo: CI logs and artifacts world-readable | Certain | Medium | CI uses no secrets and no real code or data |
| R10 | Software Factory governance remediation requirements (restricted records) | — | Medium | Remediation, validation and owner decision before onboarding |
| R11 | Permissions of automation integrations for this repository not yet verified | — | High | Owner verifies before onboarding (§19) |
| R12 | Repository-specific execution and session limits not yet configured | Medium | Low | Configure before onboarding (§19) |
| R13 | Disk 84 % used, 73 GiB free | Medium | Medium | No downloads; evidence size caps |

---

## 17. Software Factory integration assessment (summary)

> **Public summary.** The Software Factory integration assessment identified governance and
> security remediation requirements that must be addressed before autonomous implementation is
> enabled. Detailed cross-repository findings are retained in restricted engineering records.
> Software Factory onboarding remains deferred pending remediation, validation and human approval.
>
> This section was sanitized before publication (Phase 1A). It does not imply that any identified
> requirement has been remediated.

Public-safe conclusions:
- Repository-specific protected paths can only **add** protections to the factory's global ones,
  which is the correct monotonic property. Tantular Coder's security-sensitive paths (see
  `CLAUDE.md`) must be protected before any agent works on this repository.
- Policy enforcement on agent pull requests must be complemented by repository-level controls: branch
  protection, required CI, code-owner review and human-controlled merging.
- Mandatory CI for Tantular Coder, in both the repository's own workflow and any factory checks, is
  offline: `node --test`, the mock provider and static checks. No Ollama, no network and no secrets.
- Live Ollama evaluation runs **only locally**, opt-in and with owner authorization. Only summaries
  are published.
- Local Ollama must **never** be exposed publicly. Any future remote inference must use an
  authenticated gateway on owner-approved infrastructure.

## 18. Software Factory remediation requirements (summary)

High-level requirements that must be met before autonomous implementation is enabled on this
repository. Details are restricted.

1. Programmatic enforcement of relevant testing requirements.
2. Narrowly scoped execution permissions for agents.
3. Repository-specific execution and session limits.
4. Passing CI and human-controlled merges.
5. Verified, least-privilege permissions for automation integrations.
6. Isolation of agent-generated code execution from valuable credentials.
7. Agents cannot modify their own security controls or acceptance criteria without separately
   authorized human review.

None of these is claimed to be implemented.

## 19. Phase 0B — Software Factory onboarding gates (summary)

Phase 0B is **not authorized**. It may start only after every gate below is met. Each is an
owner-approved, human-controlled step.

| Gate | Condition |
|---|---|
| G1 | Accepted Phase 1A baseline, human-committed |
| G2 | Green Ubuntu and macOS CI |
| G3 | Appropriate branch protection on `main`: pull requests, required CI, code-owner review |
| G4 | Human-controlled merging; agent pull requests are never auto-merged |
| G5 | Security-sensitive paths protected (mirroring `CLAUDE.md`) |
| G6 | Software Factory governance remediation (§18) completed and validated |
| G7 | Automation-integration permissions verified as least privilege |
| G8 | Repository-specific execution and session limits configured |
| G9 | A low-risk onboarding smoke test, touching tests only, passes under human review |

Detailed onboarding procedures are retained in restricted engineering records.

---

## 20. Long-term research objective — Tantular Coder as an alternative factory engine

**Not in MVP.** Architectural separation:

| System | Role | Boundary |
|---|---|---|
| Software Factory | SDLC orchestration and governance (gates, budgets, policy, records, evals) | GitHub Actions + `factory.yaml` |
| Tantular Coder | Agentic software-engineering engine | CLI/process; emits evidence and proposals |
| Tantular Cyber | Security intelligence and review engine | CLI/process; consumes proposals and diffs |

**Two candidate paths**, to be evaluated with the factory's own benchmark method (replay ≥ 50
recorded sessions, quality versus cost):

- **(a) Model path.** Serve Tantular/ZAYA models behind the existing `gateway` provider (an
  Anthropic-compatible gateway with authentication) on owner-approved infrastructure. This needs no
  factory code changes, but the README notes some local models failed to drive the agent.
- **(b) Engine path.** A new factory provider or stage type that runs the `tantular-coder` CLI in
  the agent job instead of `claude-code-action`. This requires write and propose-to-PR capabilities
  that the MVP deliberately lacks, so it is a separate design.

To keep (b) open, Tantular Coder's evidence includes an exporter to factory **session record
schema v1** (`src/audit/export-factory.mjs`).

---

## 21. Phase boundary report (per skill rule 8)

| Item | Detail |
|---|---|
| Files changed | **Added:** `docs/PHASE_0A_DISCOVERY.md`, `docs/architecture/ADR-001-core-runtime.md`. Nothing else in this repo. Temporary read-only copies of public factory files were kept in the session scratch directory, outside the repo. |
| Commands run (Phase 0A) | Read-only only: `ls`/`find`/`cat`/`diff`, `git status/remote/log/check-ignore`, version probes (`node`, `npm`, `python3`, `uv`, `ollama --version/list/ps/show`, `curl` to loopback `/api/version`, `claude --version`, `docker --version/info`), `sysctl`, `sw_vers`, `df`, `node --help` and feature probes; read-only GitHub API metadata queries; one Hugging Face Hub metadata lookup. |
| Not done | No installs or upgrades. No model, Ollama or Docker changes. No weights or datasets downloaded. No generated code executed. No commits or pushes. No factory, issue, label, secret or workflow changes. No cloud resources. No other Tantular repos modified (read-only inspection only). |
| Tests | None applicable (no code). |
| Rollback | Delete the two added documents. |
| Next approval required | (1) Approve or amend ADR-001 and this plan → Phase 1A. (2) Decide sandbox strategy for functional benchmarks. (3) Later, the Phase 0B gates in §19. (4) Software Factory remediation requirements (§18). |
