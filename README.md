# Tantular Coder

Tantular Coder is a coding agent for your terminal. You describe a change in plain language; it reads your project,
edits the files and runs your tests. It asks before every change and every command. It can work with a model that runs on
your own computer, so your code does not have to leave it.

> **Status: alpha.** Experimental and not ready for important work without review. Commit your work before you start, and
> read every change. The agent has been used on real projects by its author only, and nobody outside the project has
> reviewed its security.

## Install (macOS)

You need a Mac, `git` and [Ollama](https://ollama.com/download).

```sh
git clone https://github.com/ghifiardi/tantular-coder.git
cd tantular-coder
sudo mkdir -p /usr/local/bin && sudo ln -s "$PWD/bin/tantular" /usr/local/bin/tantular
tantular setup
```

`tantular setup` checks your computer, offers to download the right Node.js for Tantular Coder alone, suggests a model that
fits your memory, and asks before each download. The larger model is about 11 GB, the smaller one about 4 GB.

## Use

```sh
tantular ~/my-project
```

Then type what you want, for example:

- `Explain how the login works.`
- `The date in the report is one day off. Find out why and fix it.`
- `Rename getUser to findUser everywhere and run the tests.`

Answer `y` or `n` to each change, or type what to do instead. `/undo` takes back the last change and `/quit` leaves. All
commands and options are in the [guide](docs/guides/agent.md).

### Repair failing tests

When a test fails, name the files that hold the mistake and say what is wrong:

```
/test node --test
/repair prices.js the total is wrong for an empty list
```

The model proposes up to four repairs. Each one runs against your tests in a throwaway copy of the project, inside the
sandbox. Your files stay as they are until a repair passes and you approve it.

We measured this retry method on 27 December 2026 with frozen Tantular Pro, on 600 new tasks with planted bugs from four
open-source libraries. The rules were fixed before the run.

| Method, same model | Solved out of 600 | Average time |
|---|---|---|
| One retry | 270 (45.0%) | 5.2 s |
| Four plain attempts | 308 (51.3%) | 12.4 s |
| The method in `/repair` | 343 (57.2%) | 8.1 s |

In that test the model saw only the relevant functions and two failing examples. `/repair` uses the same loop with your own
files and tests, which has not been measured. These numbers don't show how it does on real projects.

## Choosing a model

| Model | Where it runs | 12 easy tasks | 12 hard tasks |
|---|---|---|---|
| Tantular (9B) | your computer | 11 | not measured |
| [Tantular Pro](https://ollama.com/ghifidanukusumo/tantular-pro) (Qwen4-35B-A3B) | your own server | not measured | 6, 4, 6 |
| Qwen3.8 27B | your own server | 12 | 6 |
| Gemini Helium | Google, billed | 11 | 12 |

Measured in December 2026 with the tasks in [`evals/`](evals/README.md), one run each except for the three hard runs shown for Tantular Pro.
The base weights passed [16 of 36 attempts](https://tantular.ai/research/tantular-pro/en) with reasoning on and temperature 1.
Two attempts lost their connection and count as failures. The agent supplies its own system prompt. Scores can vary across runs. Tantular's one failure was a fault in the check, which has since been corrected. Three earlier hard runs of
Qwen3.8, with older versions of the agent, passed 3, 4 and 3. On a laptop the local model is slow: its 12 easy tasks took
52 minutes. Tantular is Qwen 3.5 with its own instructions, not a newly trained model.

- **Your computer** (`tantular setup`): your code stays there. Good for small, clear tasks.
- **Your own server** (`tantular --setup-hosted`, then `--hosted`): Ollama or any server with an OpenAI-compatible API.
- **Gemini Helium** (`--helium --vertex-project <id>`): the best results so far. Your code goes to Google, and you pay per use.

With a remote model, the agent asks before it sends any code.

### Tantular Pro on your own server

Tantular Pro is the larger Tantular model. It is Qwen4-35B-A3B with Tantular's instructions and settings, not a newly trained
model. It was tested on one 48 GB graphics card, which you can own or rent in the cloud.

On the server, get the model (about 37 GB):

```sh
ollama pull ghifidanukusumo/tantular-pro:35b
```

On your Mac, open a private connection and leave it open:

```sh
ssh -N -L 11435:127.0.0.1:11434 root@SERVER-ADDRESS -p PORT
```

Then, in another Terminal window, run the setup once. Give the address `http://127.0.0.1:11435`, answer `n` to the key
question, and type the number of Tantular Pro. After that, start with `--hosted`:

```sh
tantular --setup-hosted
tantular ~/my-project --hosted
```

Tantular Coder sends its own instructions, so its result here reflects Qwen4 and the settings more than Tantular's Indonesian
instructions. You can still write your requests in Indonesian.

**On Windows or Linux?** Tantular models also work in [OpenCode](https://opencode.ai/download). By default it changes files
without asking, so follow the steps in [Bahasa Indonesia](https://tantular.ai/research/tantular-pro#opencode) or
[English](https://tantular.ai/research/tantular-pro/en#opencode).

## What protects you

- **Nothing happens without your yes.** You see each change as a diff and each command before it runs. `/auto` turns off the
  questions for ordinary edits only.
- **It stays in one folder.** The agent can change only the project you chose. Besides that it reads only its own program files and
  keeps its log. It does not open `.env` files, keys and other files on its secret list.
- **Commands run in a sandbox** without network access. They cannot change your files.
- **A second look.** When a change is done, the agent checks it again with a fresh context.
- **A log you can verify.** Each session keeps a record under `~/.tantular-coder/` that shows later editing.

These limits are enforced by the program, not by asking the model nicely, but they are not a guarantee: see the
[security model](docs/SECURITY-MODEL.md) for what is and is not covered. Model output can be wrong in ways that look right.

## Limits

- Running commands and tests works only on macOS. Windows is not supported; on Linux the agent can only edit.
- It needs Node.js 22.24.0 or 22.17.0 exactly, because its confinement is verified for those versions.
- There is no app and no editor extension, only the terminal.

## Found a problem?

Tell us in the [issues](https://github.com/ghifiardi/tantular-coder/issues/new/choose), in Indonesian or English. This is
also the place for problems with the Tantular Pro model. Issues are public, so leave out passwords, API keys, server
addresses and private data. For a security problem, follow [`SECURITY.md`](SECURITY.md) instead.

*Menemukan masalah? Ceritakan lewat [tautan ini](https://github.com/ghifiardi/tantular-coder/issues/new/choose), boleh dalam
Bahasa Indonesia. Halamannya publik, jadi jangan sertakan kata sandi, kunci API, alamat server, atau data pribadi.*

---

# The read-only commands

The repository also contains `tantular-coder`, the older and stricter part: a language model can *read* a repository through a
small set of authorized tools and produces an analysis, a schema-validated implementation plan, or patch **proposals** for
human review. It never changes your files. This is what the published prereleases
[`v0.2.0-alpha.1`](https://github.com/ghifiardi/tantular-coder/releases/tag/v0.2.0-alpha.1) and `v0.1.0-alpha` contain.

> **Status: alpha research baseline. Not production-ready.** It has been validated offline with
> scripted mock models, plus two limited, owner-authorized live exercises: one minimal local smoke
> test (see [`docs/PHASE_1A_IMPLEMENTATION.md`](docs/PHASE_1A_IMPLEMENTATION.md)) and one ZAYA pilot
> through a Bifrost gateway (see [below](#zaya-through-a-bifrost-gateway)). Neither measures
> reliability.

**Milestones in `v0.2.0-alpha.1`.** Phase 1B milestones H01–H04 are accepted: each passed independent
review and was merged. Acceptance of a milestone is not closure of the related threat. The
permission-grant, evidence-location and path-identity threats (T24–T26) and secret leakage (T5) stay
**partial**, with the limitations listed in [`docs/SECURITY-MODEL.md`](docs/SECURITY-MODEL.md) §4b
and §5. H05 and later milestones are not part of that prerelease.

## What it does and does not do

- **Does:** read files, list directories, search code and summarize a repository inside a contained
  workspace. Drives a bounded model ↔ tool loop. Validates every tool call independently of the
  model. Records a redacted, hash-chained evidence log outside the workspace.
- **Does not** (the `tantular-coder` commands): write to the workspace, run shell commands, execute generated code, apply patches,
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

**Launch validation (since H03).** A confined `analyze`, `plan` or
`propose` enumerates the permission flags from the command line and `NODE_OPTIONS` before any
evidence or provider work, and refuses grants that differ from the exact expected set: read the
installation, the workspace, the evidence directory (or exactly the default evidence root) and each
input file outside those (each an existing regular file); write the evidence directory only. Extra, broader, wildcard, relative or
aliased grants, missing grants, and `--allow-child-process`, `--allow-worker`, `--allow-addons` or
`--allow-wasi` are refused with rule IDs (`permission-grant-unexpected`,
`permission-grant-unparseable`, `permission-grant-missing`). An explicit evidence directory must
therefore exist before a confined run. This validates the launch configuration and selected
`process.permission.has()` probes on Node 22.24.0 and 22.17.0 only; it does not enumerate the complete effective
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

### Data minimization

- **Initial context.** The first request names at most 50 repository entries (top-level names, then
  manifest paths). Beyond that it sends only the number of omitted entries.
- **Chat request-body budget.** `--max-provider-bytes n` limits the total size of the chat request
  bodies sent to the provider during one run. The default is 4 MiB; values above the 16 MiB hard cap
  are refused.
  - Every request is counted before it is sent: retries, tool results sent back to the model, and
    the conversation context repeated in each request.
  - A request that would exceed the budget is not sent, and the run ends `budget_exhausted`.
  - For Ollama and OpenAI-compatible providers, the count is the size of the JSON request body.
    HTTP headers and the provider's own capability-detection requests are not counted.
  - The limit and the bytes sent are recorded in the evidence.
- **Evidence level.** `--evidence-level minimal|standard` sets how much detail the evidence keeps.
  - `minimal` keeps only metadata that passes a check on its field (permitted values or a validated
    shape), plus counts and hashes. Everything else is hashed: the workspace directory name, tool
    arguments, rationales, paths, messages, error texts and raw provider text. Proposal diffs are not
    written to the evidence directory; they appear only in the command output.
  - Runs with a remote or cloud-backed provider default to `minimal`; other runs default to
    `standard`. Until capability detection confirms that a provider is local, events are recorded at
    `minimal`, so a provider found to be cloud-backed never has earlier events at `standard`.
  - A hash of a guessable value, such as a file path, can be confirmed by guessing. `minimal` keeps
    plaintext out of the evidence; it does not make such values secret.

**Retention.** Tantular Coder never deletes evidence automatically. Evidence directories, including
`minimal` ones, describe what was sent to a model and may still contain redacted excerpts at
`standard`. We recommend that operators:
- keep each run's directory only as long as it is needed for review or audit, for example until its
  proposals are reviewed, and no longer than their organization's retention policy allows;
- delete expired directories themselves, after copying anything needed for audit, including
  `manifest.json` and its chain head;
- store evidence with the same access controls as the repository it describes;
- prefer `minimal` for anything kept long-term or shared.

### Evidence verification, signing and the run ledger

`verify-evidence <dir>` reports one status:

| Status | Meaning | Exit |
|---|---|---|
| `signed` | complete, manifest bound, signed by the key given with `--public-key` | 0 |
| `signed-unverified` | complete and bound; a signature is present but no public key was given, so it was **not** checked | 0 |
| `unsigned` | complete and bound; not signed. Refused when `--public-key` is given | 0 |
| `legacy` | sealed before H06: the manifest is not bound to the chain and it cannot be signed. Refused when `--public-key` is given | 0 |
| `incomplete` | no sealed final event and no manifest, or the manifest is missing | 4 |
| `invalid` | malformed, tampered, truncated, a manifest without a seal, or a signature that does not match the evidence or the key | 5 |

A run's final event binds the digest of its manifest, and the manifest records the chain head.
Signing is a separate step after the run, so the confined process that handles model output never has
access to the key:

```sh
node bin/tantular-coder.mjs keygen                      # ~/.tantular-coder/keys/…, mode 0600, prints the fingerprint
node bin/tantular-coder.mjs sign-evidence <run-dir> --ledger ~/.tantular-coder/ledger/runs.jsonl
node bin/tantular-coder.mjs verify-evidence <run-dir> --public-key <key>.pub --ledger <ledger>
node bin/tantular-coder.mjs verify-evidence --ledger <ledger> --public-key <key>.pub [--expected-ledger-head <hash>]
```

- The private key must stay outside workspaces, repositories and evidence directories; its content is
  never printed. Back it up offline.
- The ledger is a signed, hash-chained file outside the evidence directories. Checked against it,
  `verify-evidence` reports deleted runs, runs replaced by other evidence (including another validly
  signed run), and gaps, edits or forged entries in the ledger. Truncation of the ledger's tail is
  detected only against a head you retained elsewhere (`--expected-ledger-head`).
- **Limits.** Signatures prove that the key holder signed the chain head and manifest, not that the
  content is true. The key, the evidence and the ledger all live in the same local trust boundary:
  anyone who controls this account can rewrite or delete them together, and that is not detectable
  locally. Protection against that needs a commitment held outside this account (not part of this
  release). Details: [`docs/PHASE_1B_H06_IMPLEMENTATION_REPORT.md`](docs/PHASE_1B_H06_IMPLEMENTATION_REPORT.md).

## ZAYA through a Bifrost gateway

The built-in profile `zaya-1.5-8b-diffusion-bifrost` describes one remote route: ZAYA1.5-8B-Diffusion
behind a Bifrost gateway. The full procedure is in
[`docs/guides/zaya-bifrost.md`](docs/guides/zaya-bifrost.md).

- **Explicit opt-in.** The profile is used only when named with `--profile`. No model ID activates
  it automatically.
- **Pinned model ID.** It supplies `Zyphra/Zyphra/ZAYA1.5-8B-Diffusion`; any other `--model` is
  refused.
- **Remote consent required.** It is classified remote for every base URL, so every run needs
  `--allow-remote-inference`.
- **Operator inputs.** You supply the gateway URL (`--base-url`) and the *name* of the environment
  variable that holds the Bearer key (`--api-key-env`). The profile holds neither.
- **Selecting the profile does not verify the endpoint.** The base URL is not checked against the
  verified deployment. Pointing it at that deployment is the operator's responsibility.

**What the live pilot showed.** One owner-authorized pilot ran against that deployment:

- one probe request returned a structured native tool call;
- one confined read-and-propose run on a disposable repository completed and proposed a one-line
  patch. After the owner authorized applying it to that repository, all three of its tests passed.

The live pilot used the H03 baseline with a local profile adjustment. The shipped built-in profile
was verified with offline loopback tests, not with a live run. The pilot is one run. It does not
establish broader reliability, and no context limit, model revision, reasoning control or decoding
mode was measured; the profile's values for those are conservative defaults.

## Qwen3-Coder 30B through a Bifrost gateway

The built-in profile `qwen3-coder-30b-bifrost` describes one remote route: Qwen3-Coder 30B behind a
Bifrost gateway. It follows the same rules as the ZAYA profile above: explicit opt-in with
`--profile`, a pinned request model ID (`ollama/qwen3-coder:30b`), remote consent on every run, and
an operator-supplied gateway URL and key variable. Its context, output and temperature values are
client defaults, not measured deployment limits. A small pilot produced one test-passing patch from
context supplied in the goal, after Tantular Coder rejected an earlier proposal whose `edits` value
was a string; it is not a reliability measurement. See
[`docs/guides/qwen-bifrost.md`](docs/guides/qwen-bifrost.md).

## Google Gemini Helium on Vertex AI (optional)

An optional provider, `vertex-ai`, talks to Google's native `generateContent` API for the model
`gemini-helium`. It is **remote and billed**, and with these commands it is **not live-verified**: they
were tested only against offline loopback fixtures. (The coding agent has been used live with Gemini Helium.) The default provider is
unchanged (local Ollama), and nothing falls back to Vertex AI. The full procedure, with cost and
privacy cautions and limitations, is in [`docs/guides/gemini-helium.md`](docs/guides/gemini-helium.md).

```sh
# You obtain the short-lived token yourself; Tantular Coder never runs gcloud or refreshes it.
export TC_VERTEX_ACCESS_TOKEN="$(gcloud auth print-access-token)"

node --permission --allow-fs-read=<WS> --allow-fs-read=<EV> --allow-fs-read=<TC> --allow-fs-write=<EV> \
  <TC>/bin/tantular-coder.mjs analyze --workspace <WS> --evidence-dir <EV> \
  --provider vertex-ai --profile gemini-helium --vertex-project <PROJECT_ID> \
  --access-token-env TC_VERTEX_ACCESS_TOKEN --allow-remote-inference \
  --max-steps 4 --max-tool-calls 6 --timeout-seconds 120 --goal "<goal>"
```

- **Explicit opt-in.** Both `--provider vertex-ai` and `--profile gemini-helium` are required, and
  every run needs `--allow-remote-inference`. `analyze`, `plan` and `propose` are supported, with
  the same tool validation, authorization and proposal-only patches as every other provider.
- **Derived endpoint.** You supply your own project ID (`--vertex-project`) and optionally
  `--vertex-location global|us`. The URL is built from them; `--base-url`, `--api-key-env` and
  `--declare-local` are refused. Only `global` was verified; the `us` host is an assumption.
- **Short-lived token only.** `--access-token-env` names an environment variable holding an OAuth
  access token. An expired token ends the run (`provider_error:AUTH_REJECTED`); refresh it yourself
  and start a new run.
- **Cost.** Every request is billed to your project, thinking tokens included, and the conversation
  is sent again on each step. Set `--max-steps`, `--max-tool-calls`, `--timeout-seconds` and
  `--max-provider-bytes` before a run.
- **Privacy.** Repository content the model asks for is sent to Google. The token, the project ID
  and the model's opaque thought signatures are never written to evidence; signatures are replayed
  only within one run, from process memory. Thought text is never requested.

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
