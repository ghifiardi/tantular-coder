# Live smoke procedure (M10)

**Status:** prepared in Phase 1A and executed with owner authorization on 2026-12-12 (Phase 1A M10).
The results, including finding F1, are recorded in `docs/PHASE_1A_IMPLEMENTATION.md` §13. It has
not been run since, and H01 did not run it. Any
further run is live-model inference, which needs separate, explicit owner authorization. The
mandatory test suite and CI never run it.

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

# Create one empty evidence directory per run first (mode 700). Since H03 each run's grant must
# name its own evidence directory exactly, so a run cannot create it inside an ungranted parent.
mkdir -m 700 <EV>/analyze <EV>/propose

# 1. Analyze with reasoning off (default), local model, hard limits
node --permission --allow-fs-read=<WS> --allow-fs-read=<EV>/analyze --allow-fs-write=<EV>/analyze \
  --allow-fs-read=<TC> \
  <TC>/bin/tantular-coder.mjs analyze --workspace <WS> --evidence-dir <EV>/analyze \
  --provider ollama --profile qwen3.5-9b --goal "What does add() in src/calc.js do?" \
  --max-steps 4 --max-tool-calls 6 --timeout-seconds 180 --require-permission-model

# 2. Propose (writes a diff to evidence only; NEVER applied)
node --permission --allow-fs-read=<WS> --allow-fs-read=<EV>/propose --allow-fs-write=<EV>/propose \
  --allow-fs-read=<TC> \
  <TC>/bin/tantular-coder.mjs propose --workspace <WS> --evidence-dir <EV>/propose \
  --provider ollama --profile qwen3.5-9b --goal "Fix the bug in add()" \
  --max-steps 5 --max-tool-calls 8 --timeout-seconds 240 --require-permission-model

# 3. Verify evidence
node <TC>/bin/tantular-coder.mjs verify-evidence <EV>/analyze
node <TC>/bin/tantular-coder.mjs verify-evidence <EV>/propose
```

The evidence directory needs **read and write** grants: the CLI reads it to verify that it lies outside the workspace (finding F1 of the first M10 run).

Since Phase 1B H03, a confined model command checks its launch grants before any evidence or
provider work. The grants must equal the expected set exactly: read `<TC>`, `<WS>` and the run's
evidence directory (plus one exact read grant for each `--policy-file`, `--mock-script` or
`--system-prompt-file` outside those), and write the evidence directory only. A broader grant, such
as `<EV>` for `<EV>/analyze`, is refused (`permission-grant-unexpected`), as is a missing one
(`permission-grant-missing`) or a permission option in `NODE_OPTIONS` that is not part of that set.
Keep `NODE_OPTIONS` free of permission options. On Node 22.17, list `<TC>` last when it lies in a
different top-level directory from `<WS>` and `<EV>` (a Node grant-order defect; see
`docs/SECURITY-MODEL.md` §3); the command `doctor` prints already uses a compatible order.

Since `0.2.0-alpha.1` (Phase 1B H01), `analyze`, `plan` and `propose` refuse to run without
`--permission`, so `--require-permission-model` is now implied for them. `<EV>` must already exist.
`tantular-coder doctor --workspace <WS> --evidence-dir <DIR> --provider ollama --profile <profile>`
prints an equivalent confined command that grants and writes `<DIR>` directly, so `<DIR>` must already
exist and be empty. Pass the same goal and budget options (for example `--max-steps 4 --max-tool-calls 6
--timeout-seconds 180`) to doctor so that they are carried into the command. It is marked
`ready_to_run` only when doctor's offline checks pass; it does not contact Ollama or confirm that
the model is installed. Do **not** use `--allow-unconfined` for live
runs unless the owner authorizes that security exception explicitly.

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
