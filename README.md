# Tantular Coder

Tantular Coder is an **experimental**, local-first, security-first agentic software-engineering
engine. In this baseline (Phase 1A, `0.1.0-phase1a`), a language model can *read* a repository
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
The procedure for a local live run under the Node permission model is in
[`docs/guides/live-smoke.md`](docs/guides/live-smoke.md).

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
