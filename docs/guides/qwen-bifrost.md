# Qwen3-Coder 30B through a Bifrost gateway (deployment-specific profile)

**Status:** deployment-specific and partly verified. The profile `qwen3-coder-30b-bifrost` describes
one route: Qwen3-Coder 30B served by Ollama behind a Bifrost gateway and addressed by the gateway
model ID `ollama/qwen3-coder:30b`. Any run against it is live, **remote** inference and needs
explicit owner authorization. The mandatory test suite and CI never contact it;
`test/integration/qwen-bifrost-profile.test.mjs` covers the profile with a loopback fixture only.

It follows the same rules as the ZAYA Bifrost profile; see
[`zaya-bifrost.md`](zaya-bifrost.md) for the full confined-run procedure, which applies unchanged
with this profile ID.

## What the profile claims

| Setting | Value | Basis |
| --- | --- | --- |
| Provider | `openai-compatible` | observed in the pilot |
| Model ID sent | `ollama/qwen3-coder:30b` (pinned) | observed (gateway model list and completions) |
| Model ID in responses | `qwen3-coder:30b` | response metadata only; not a selectable ID |
| Locality | remote for every base URL; consent always required | enforced by the profile |
| Native tool calls | yes | observed: structured `message.tool_calls` |
| Tool-call arguments | JSON string | observed |
| Authentication | `Authorization: Bearer` from `--api-key-env` | observed on the completion route |
| Context | 8192 tokens | **client default**; not a measured deployment limit |
| Output budget | 1024 tokens (doubles on truncation, cap 4096) | **client default**; not a measured deployment limit |
| Temperature | 0 | **client default** |
| Reasoning control, seed | none sent | **client default** |
| Model revision, decoding mode | unknown | no deployment evidence |

## Selecting the profile

```sh
--provider openai-compatible --profile qwen3-coder-30b-bifrost
```

- **Explicit opt-in.** Only `--profile qwen3-coder-30b-bifrost` selects it. `--model
  ollama/qwen3-coder:30b` alone resolves as it did before: it gets the unprofiled generic settings,
  which declare no native tool calling, so model commands refuse it with `CAPABILITY_MISSING`.
- **Pinned model.** Omit `--model`, or pass exactly `ollama/qwen3-coder:30b`. Any other value,
  including the response name `qwen3-coder:30b`, is refused with `PROFILE_MODEL_PINNED` before any
  request is sent and before evidence is written.
- **Always remote.** The profile is classified remote for every base URL, including loopback, and
  `--declare-local` does not change that. Without `--allow-remote-inference` the run stops with
  `consent_required` and sends nothing.

## Operator inputs

The profile holds no endpoint and no credential. Supply on each run:

1. `--base-url <BASE_URL>`: the OpenAI-compatible root of the gateway deployment, ending in `/v1`.
   **Selecting the profile does not verify the endpoint.** Nothing checks that the URL is the
   deployment that was observed; that is your responsibility.
2. `--api-key-env <NAME>`: the **name** of an environment variable that holds the gateway key. The
   client sends it as `Authorization: Bearer <value>`. Never put the key itself on the command line.
3. `--allow-remote-inference`: explicit consent that repository content leaves this machine.

Run it confined, with the exact grants `doctor` prints, as described in
[`zaya-bifrost.md`](zaya-bifrost.md). Remote runs default to `minimal` evidence: the proposal diff
appears in the command output and is never applied to the workspace.

## What the pilot showed, and what it did not

One small owner-authorized pilot ran against that deployment on 2026-12-17, using the
`v0.2.0-alpha.1` client with a local evaluation profile that had the same settings as this one. The
shipped profile itself was verified with offline loopback tests, not with a live run.

- Three direct probes each returned one structured `propose_patch` call with JSON-string arguments
  and an `edits` array.
- In one confined `propose` run on a disposable two-file task, with the source and its test supplied
  in the goal, the model first sent a `propose_patch` call whose `edits` value was a **string**.
  Tantular Coder rejected it (`SCHEMA_VIOLATION`) and did not execute it. A later call in the same
  run carried an `edits` array and was accepted. The resulting one-line patch, applied by the
  operator to a disposable copy, passed that task's three tests.
- That run still ended `budget_exhausted`: the accepted proposal arrived on the last of four steps.
- Other pilot runs, where the model had to find and read the files first, used one tool call per
  step and ended on the step or tool-call budget without a proposal.
- String-valued `edits` appeared in three pilot runs. Twice the gateway returned an HTTP 500 for the
  request just before it. The cause was not established.

This is a handful of runs on tiny tasks. It shows that the route can work with the existing tool
schema and validator. It is **not** a quality or reliability measurement, and nothing here predicts
behaviour on other tasks, prompts or deployments.

## Open items

- Context, output budget, model revision, reasoning controls and decoding mode have no deployment
  evidence. Treat the values above as client defaults.
- The client does not repair a string-valued `edits` argument; such a call is rejected and costs
  the run a step.
- A gateway that requires its own key header instead of `Authorization: Bearer` is not supported by
  the client.
