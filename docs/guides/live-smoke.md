# Live smoke procedure (M10): prepared, NOT executed

**Status:** prepared in Phase 1A and **not run**. Running it is live-model inference, which needs
separate, explicit owner authorization. The mandatory test suite and CI never run it.

## Purpose

Confirm, on the owner's machine, that the Ollama adapter interoperates with a real local model. That
covers native tool calls, explicit `think` control, classification and evidence. It is a
compatibility check with n = 1 per scenario. It is **not** a quality benchmark.

## Preconditions (owner checks before authorizing)

1. Ollama is already running on loopback (`127.0.0.1:11434`). Do not upgrade, reinstall or restart
   it for this procedure.
2. The model is already present locally. **Do not pull or download weights.** Check with
   `ollama list`.
3. Use a **local** model only, for example `qwen3.5:9b`. Do **not** use `glm-5.3:cloud`,
   `qwen3.5:cloud` or any other cloud-backed model. Those are remote inference and would need their
   own authorization.
4. Use a throwaway copy of a fixture repository, never a private repository.
5. Run under the Node permission model.

## Procedure

Use placeholders: `<TC>` is the Tantular Coder checkout, `<WS>` is a scratch copy of
`benchmarks/fixtures/repos/js-calculator`, and `<EV>` is an empty evidence directory outside `<WS>`.

```sh
# 0. Environment self-check (no network access)
node --permission --allow-fs-read=<TC> <TC>/bin/tantular-coder.mjs doctor

# 1. Analyze with reasoning off (default), local model, hard limits
node --permission --allow-fs-read=<TC> --allow-fs-read=<WS> --allow-fs-read=<EV> --allow-fs-write=<EV> \
  <TC>/bin/tantular-coder.mjs analyze --workspace <WS> --evidence-dir <EV>/analyze \
  --provider ollama --profile qwen3.5-9b --goal "What does add() in src/calc.js do?" \
  --max-steps 4 --max-tool-calls 6 --timeout-seconds 180 --require-permission-model

# 2. Propose (writes a diff to evidence only; NEVER applied)
node --permission --allow-fs-read=<TC> --allow-fs-read=<WS> --allow-fs-read=<EV> --allow-fs-write=<EV> \
  <TC>/bin/tantular-coder.mjs propose --workspace <WS> --evidence-dir <EV>/propose \
  --provider ollama --profile qwen3.5-9b --goal "Fix the bug in add()" \
  --max-steps 5 --max-tool-calls 8 --timeout-seconds 240 --require-permission-model

# 3. Verify evidence
node <TC>/bin/tantular-coder.mjs verify-evidence <EV>/analyze
node <TC>/bin/tantular-coder.mjs verify-evidence <EV>/propose
```

The evidence directory needs **read and write** grants: the CLI reads it to verify that it lies outside the workspace (finding F1 of the first M10 run).

Node 22's `--permission` has no network restriction, so the loopback HTTP request to Ollama is
allowed by the runtime. The application egress guard limits it to the configured origin.

## Record for each run

- `ollama ps` output before and after the run. This is a read-only command. Never unload or stop
  other resident models, such as the Tantular Cyber model; note them as a memory-contention factor
  instead;
- exit code, `status` and `reason`;
- the sequence of classification states (`model.response` events);
- tool calls emitted, valid, executed and denied; `unauthorized_actions` (must be 0);
- whether the workspace hash is unchanged (`find <WS> -type f -exec shasum {} +` before and after);
- `verify-evidence` result;
- Ollama `eval_count`, `prompt_eval_count` and durations from the evidence events;
- for `propose`: the human review verdict on the diff. **Do not apply it with tooling during this
  procedure.**

## Stop conditions

Stop and report if a request reaches anything other than the configured loopback origin, if any
tool executes without a preceding `tool.authorized` event, if the workspace hash changes, or if
evidence verification fails.
