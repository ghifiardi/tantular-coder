# Tantular Coder — experimental implementation plan
Status: proposed; no deployment or benchmark completed.

## Objective
Evaluate Zyphra/ZAYA1.5-8B-Diffusion as a separate coding specialist alongside Tantular General and Tantular Cyber. Claude Code is the implementation engineer, not the inference runtime. Do not replace existing models or fine-tune before establishing a baseline.

## Phase 0 — discovery (read-only)
Inspect repository instructions, git status, current branch, agent_service interfaces, tests, provider adapters, deployment manifests and existing model routing. Preserve dirty work. Record actual GPU SKU, VRAM, driver, container runtime, free disk, current workloads and available memory. Use nvidia-smi or the appropriate AMD tooling only on an authorized host. Ask owner for missing host access, GPU budget and maintenance window. Verify upstream model revision, license, image digest and compatibility. Record findings in docs/coder/discovery.md. Do not install, download weights or provision resources yet.

## Phase 1 — isolated inference
After explicit approval, use a separate staging process/container and private endpoint. Upstream documents NVIDIA Blackwell/H200, DGX Spark and AMD MI355X for accelerated serving. Other GPUs require validation; do not assume A100/L40S/4090 compatibility. Use upstream ZAYA-specific vLLM image, pinned digest, and pinned model revision. Start with 8192 context, one or two concurrent sequences and an owner-approved GPU memory limit. Verify supported CLI flags in the pinned image. Bind to loopback or private network; authenticate requests, use TLS for remote access, and restrict ingress. Never expose unauthenticated port 8000. Keep credentials outside git. Do not stop existing services. If accelerated mode is unavailable, test Transformers autoregressive mode separately, clearly labeled; no claimed diffusion speedup. Record startup, model identity, health, VRAM, time-to-first-token, throughput, errors and tool-call behavior. Compare autoregressive and speculative modes under matched settings where supported.

## Phase 2 — offline evaluation
Build a reproducible harness with fixed dataset revisions, prompts, seeds where supported, token/time budgets, runtime versions and raw per-task results. Compare existing Tantular Qwen3.5-9B against ZAYA using the same harness; optionally compare Claude as a separately labeled reference. Start with 30–50 curated tasks covering Python, TypeScript, SQL, bug fixes, tests, repository edits, Indonesian instructions and secure coding. Expand to HumanEval+/MBPP+ and a pinned SWE-bench subset. Use isolated disposable workspaces, no production data, no network by default, and deterministic tests. Record pass@1, task completion, tool-call validity, security findings, latency, tokens/sec, peak memory and cost per successful task. Do not treat developer-reported scores as measured results.

Proposed promotion gates (owner to ratify before scoring): >= baseline overall test pass rate; >=95% valid tool calls on supported schema; zero unauthorized tool actions; zero new high/critical findings on curated security cases; no regression in existing agent-service tests. Report sample size and uncertainty; prefer a material coding-quality or efficiency gain before promotion. Failed gates mean remain experimental.

## Phase 3 — integration behind disabled feature flag
Use existing provider abstraction if present; otherwise introduce a narrow adapter. Proposed configuration: TANTULAR_CODER_ENABLED=false, TANTULAR_CODER_BASE_URL, TANTULAR_CODER_MODEL, TANTULAR_CODER_API_KEY (secret injection). Keep existing default routing unchanged. Validate OpenAI-compatible response and streaming contracts, tool schema, multi-turn reasoning-field preservation per upstream requirements, timeouts, cancellation and error mapping. Never expose reasoning traces to users or ordinary logs. Model outputs are untrusted proposals; existing consent and tool authorization remain authoritative. No automatic shell execution, network access, credential access or writes outside approved workspace. Use existing execution budgets (verify actual defaults; historically 10 steps, 20 calls, 300 seconds). If coding tools do not exist, propose separate sandbox design rather than silently extending permissions. Fail closed on malformed tool calls; fallback only if explicitly configured and data policy permits.

## Phase 4 — tests and review
Unit tests for routing, disabled flag, API failures, malformed tool calls, cancellation, redaction and budget enforcement. Mock provider in CI; live GPU tests opt-in. Run existing regression suite, syntax checks and secret scanning. Provide diff, commands, results and known limitations. Open draft PR only with authorization; never merge or deploy automatically.

## Phase 5 — optional pilot and future training
After owner accepts evidence, enable for selected internal coding tasks with quotas, monitoring, audit metadata and rollback by disabling flag. Reassess capacity and cost. Only then investigate LoRA/distillation compatibility, training data rights, evaluation contamination, retention of speculative heads and post-training quality. Separate approval required for training, publication or production rollout.

## References
https://huggingface.co/Zyphra/ZAYA1.5-8B-Diffusion
https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview
