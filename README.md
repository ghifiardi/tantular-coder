# Tantular Coder

Tantular Coder is an **experimental**, local-first, security-first agentic software-engineering
engine. In this baseline (released as `v0.1.0-alpha`; development version `0.2.0-alpha.1`), a language model can *read* a repository
through a small set of authorized tools. It then produces an analysis, a schema-validated
implementation plan, or patch **proposals** for human review.

> **Status: alpha research baseline. Not production-ready.** It has been validated offline with
> scripted mock models, plus one minimal local live smoke test. See
> [`docs/PHASE_1A_IMPLEMENTATION.md`](docs/PHASE_1A_IMPLEMENTATION.md).

## What it does and does not do

- **Does:** read files, list directories, search code and summarize a repository inside a contained
  workspace. Drives a bounded model ↔ tool loop. Validates every tool call independently of the
  model. Records a redacted, hash-chained evidence log outside the workspace.
- **Does not:** write to the workspace, run shell commands, execute generated code, apply patches,
  install packages or send repository content to remote inference without explicit, scoped consent.
- **Zero dependencies:** Node.js 22.17+ built-ins only. Node.js, its runtime libraries and the
  operating system remain trusted dependencies.

## Quick start (offline, mock provider)

```sh
node bin/tantular-coder.mjs help
node bin/tantular-coder.mjs doctor
node bin/tantular-coder.mjs summary --workspace <repo>
node bin/tantular-coder.mjs search --workspace <repo> --query <text> --no-evidence-files
```

Model-assisted commands (`analyze`, `plan`, `propose`) need a provider. Local Ollama is the default.

**Secure by default (since `0.2.0-alpha.1`, breaking change).** `analyze`, `plan` and `propose` refuse
to run unless Node is started with the permission model (`node --permission` and scoped
`--allow-fs-read`/`--allow-fs-write` grants). This applies to every provider, including `mock`.
`doctor` prints a confined command for the provider you describe:

```sh
node bin/tantular-coder.mjs doctor --workspace <repo> --evidence-dir <empty-existing-dir> \
  --provider ollama --model <model>
```

The command is marked `ready_to_run` only when every prerequisite `doctor` can check offline is
met: workspace, an existing empty evidence directory outside it, a complete provider configuration
with a local endpoint, a valid goal and valid budgets. A `--policy-file`, budgets,
`--request-timeout-ms` and `--reasoning` given to `doctor` are carried into the command. Options it
does not represent, such as `--system-prompt-file` or consent flags, make it incomplete. Otherwise
`doctor` prints a template and lists what is missing. It never contacts the provider and never adds `--allow-remote-inference`. Without
`--evidence-dir`, the command grants the whole default evidence root, including earlier runs.
`doctor` also reports the exact grant set (`confined_invocation.grants`) and the permission flags it
was itself started with (`launch_configuration`).

**Launch validation (since H03, pending independent review).** A confined `analyze`, `plan` or
`propose` enumerates the permission flags from the command line and `NODE_OPTIONS` before any
evidence or provider work, and refuses grants that differ from the exact expected set: read the
installation, the workspace, the evidence directory (or exactly the default evidence root) and each
input file outside those (each an existing regular file); write the evidence directory only. Extra, broader, wildcard, relative or
aliased grants, missing grants, and `--allow-child-process`, `--allow-worker`, `--allow-addons` or
`--allow-wasi` are refused with rule IDs (`permission-grant-unexpected`,
`permission-grant-unparseable`, `permission-grant-missing`). An explicit evidence directory must
therefore exist before a confined run. This validates the launch configuration and selected
`process.permission.has()` probes on Node 22.17.0 only; it does not enumerate the complete effective
runtime permissions. Use the command `doctor` prints; see
[`docs/SECURITY-MODEL.md`](docs/SECURITY-MODEL.md) §3 for the Node 22.17 grant-order defect.

`--allow-unconfined` runs without the permission model. It is a **security exception**: it prints
a warning, and once the run starts it is recorded in the evidence (in memory only with
`--no-evidence-files`) and, when the run is sealed, in the manifest. Application-level controls stay
enforced, but an unconfined run is **not** equivalent to a confined one. Confinement is enforced by
the CLI. Programmatic callers of the engine are outside that boundary, and the engine records their
confinement declaration without verifying it; see [`docs/SECURITY-MODEL.md`](docs/SECURITY-MODEL.md) §3.

**Evidence location (since H02).** Evidence is written only to a new or empty directory that you
own. It must not be inside or above the workspace, or your home directory or an ancestor of it.
No part of its path may be a symbolic link, and no parent may be group- or world-writable, even
with the sticky bit. Shared temporary directories therefore do not qualify (macOS `/tmp` is a
symbolic link, Linux `/tmp` is world-writable); a directory under your home directory does. Give the path exactly as it exists on disk; case or Unicode variants are refused.
A run never starts in a directory that already holds files: use a fresh `--evidence-dir` (or the
default `~/.tantular-coder/runs/<run-id>`) for each run. Under `--permission`, parents outside your
grants cannot be inspected: the run says so before it starts and records it in the evidence.

The procedure for a local live run is in [`docs/guides/live-smoke.md`](docs/guides/live-smoke.md).
The deployment-specific ZAYA profile for a Bifrost gateway (remote inference) is described in
[`docs/guides/zaya-bifrost.md`](docs/guides/zaya-bifrost.md).

## Checks

```sh
node --check bin/tantular-coder.mjs
node scripts/check-zero-deps.mjs
node scripts/check-forbidden-imports.mjs
node --test --test-concurrency=1 "test/**/*.test.mjs"
node benchmarks/runner.mjs --provider mock --suite offline --check
```

All mandatory tests are offline. They need no Ollama, network access or credentials.

## Security

- Security model, threat-to-test map and known limitations: [`docs/SECURITY-MODEL.md`](docs/SECURITY-MODEL.md).
- Vulnerability reporting: [`SECURITY.md`](SECURITY.md).
- Architecture decision: [`docs/architecture/ADR-001-core-runtime.md`](docs/architecture/ADR-001-core-runtime.md).

Passing the test suite does not prove resistance to prompt injection or to all threats. The Node
permission model is used as defense in depth, not as a sandbox. Every model output and patch
proposal requires human review.

## Licence

The Tantular Coder software in this repository is licensed under the
[Apache License, Version 2.0](LICENSE) (SPDX: `Apache-2.0`).

The licence covers the contents of this repository only. It does **not** cover:
- external language models or model weights, such as those referenced by the provider profiles;
- datasets;
- third-party services, such as Ollama or any inference endpoint;
- other Tantular repositories.

Each of these is subject to its own terms.
