# Google Gemini Helium on Vertex AI (optional provider)

**Status:** optional, explicit opt-in, and **not live-verified**. The provider `vertex-ai` with the
profile `gemini-helium` talks to Google's native `generateContent` API. Every run against it is
live, **remote**, **billed** inference and needs explicit owner authorization. The mandatory test
suite and CI never contact Google; `test/integration/vertex-ai-helium.test.mjs` covers the provider
with a loopback fixture, a synthetic project ID, a synthetic token and synthetic signatures only.

Nothing selects this provider implicitly. The default provider is still local Ollama, and no error,
missing model or failed request causes a fallback to Vertex AI.

Reference: [Gemini Helium developer guide](https://docs.cloud.google.com/gemini/platform/models/guides/gemini-helium).

## What the profile claims

| Setting | Value | Basis |
| --- | --- | --- |
| Provider | `vertex-ai` (native `generateContent`, non-streaming) | implemented from the published API shape |
| Model ID | `gemini-helium` (pinned) | Google guide |
| Endpoint, `global` | `https://aiplatform.googleapis.com/v1/projects/<PROJECT_ID>/locations/global/publishers/google/models/gemini-helium:generateContent` | verified by the owner |
| Endpoint, `us` | `https://aiplatform.us.rep.googleapis.com/v1/projects/<PROJECT_ID>/locations/us/publishers/google/models/gemini-helium:generateContent` | **not verified**: the host follows Google's multi-region convention; confirm before use |
| Locality | remote, always; consent always required | enforced by the provider |
| Authentication | `Authorization: Bearer <token>` from `--access-token-env` | Google guide |
| Native tool calls | yes: `functionDeclarations`, `functionCall`, `functionResponse` | published API shape; offline fixtures only |
| Thinking | `thinkingLevel` `MINIMAL` (`--reasoning off` or `auto`) or `MEDIUM` (`--reasoning on`) | **client choice**; the guide lists `MINIMAL` to `XHIGH` and no way to turn thinking off |
| Output budget | 3072 tokens (`--reasoning off`/`auto`), 4096 (`--reasoning on`); one doubling on truncation up to the engine cap of 4096 | **client default**; thinking tokens count toward it |
| Temperature, top-p, top-k, seed | not sent | the guide says the model fixes or ignores them |
| Context | 1,048,576 tokens | Google guide; not measured. The effective bound is `--max-provider-bytes` |
| Thought signatures | replayed within one run, held in process memory only | implemented from the guide; offline fixtures only |

## Selecting the provider

```sh
--provider vertex-ai --profile gemini-helium --vertex-project <PROJECT_ID> --access-token-env <NAME>
```

- **Explicit opt-in.** `--provider vertex-ai` and `--profile gemini-helium` are both required.
  `--model gemini-helium` with another provider gets that provider's unprofiled generic settings and
  never reaches Vertex AI.
- **Pinned model.** Omit `--model`, or pass exactly `gemini-helium`. Anything else is refused with
  `PROFILE_MODEL_PINNED`.
- **Derived endpoint.** The URL is built from the project ID and the location. `--base-url` is
  refused, and the egress guard allows that one origin only. Redirects are refused.
- **Always remote.** `--declare-local` is refused. Without `--allow-remote-inference` the run stops
  with `consent_required` and sends nothing.
- **No API keys.** `--api-key-env` is refused. Only a short-lived OAuth access token is accepted.

## Operator inputs

The profile holds no endpoint, project or credential. Supply on each run:

1. `--vertex-project <PROJECT_ID>`: **your own** Google Cloud project ID (6-30 characters:
   lowercase letters, digits and hyphens, starting with a letter). Project numbers and
   domain-scoped IDs are refused. It is used in the request URL only and is not written to
   evidence. It does appear in your shell history and in the command `doctor` prints.
2. `--vertex-location global|us`: optional, default `global`. No other location is accepted. See
   the table above: the `us` host is not verified.
3. `--access-token-env <NAME>`: the **name** of an environment variable that holds a short-lived
   OAuth 2.0 access token. Never put the token on the command line. Names that hold long-lived
   credentials (`GOOGLE_APPLICATION_CREDENTIALS`, `GOOGLE_API_KEY`, `GEMINI_API_KEY`) are refused,
   and so is a value that looks like a key file, a private key or an API key.
4. `--allow-remote-inference`: explicit consent that repository content leaves this machine. It is
   scoped to the endpoint host and the model, so consent for `global` does not cover `us`.

### Getting and refreshing the token (outside Tantular Coder)

Tantular Coder never runs `gcloud`, never reads credential files and never refreshes a token. You
obtain the token yourself, in your own shell, with an identity that may call Vertex AI in the
project (for example the `roles/aiplatform.user` role):

```sh
# Run by you, not by Tantular Coder. The token is typically valid for about one hour.
export TC_VERTEX_ACCESS_TOKEN="$(gcloud auth print-access-token)"
```

- The token is read from the variable at each request and is not kept by the provider.
- A missing or malformed token is refused before the evidence directory is used and before any
  request (`CREDENTIALS_MISSING`, `CREDENTIALS_INVALID`).
- **Expired or rejected token.** Google answers HTTP 401; the run ends `failed` with
  `provider_error:AUTH_REJECTED`. Nothing is retried and nothing is refreshed. Export a fresh token
  and start a new run with a new evidence directory. A run cannot be resumed.
- Unset the variable when you are done: `unset TC_VERTEX_ACCESS_TOKEN`.

## Confined run

Placeholders: `<TC>` is the Tantular Coder checkout, `<WS>` the workspace, and `<EV>` a new, empty
evidence directory (mode 700) outside `<WS>` that satisfies the evidence-location rules in the
README.

```sh
mkdir -m 700 <EV>

# 1. Let doctor print the grant set and the command (offline; no request is made)
node <TC>/bin/tantular-coder.mjs doctor --workspace <WS> --evidence-dir <EV> \
  --provider vertex-ai --profile gemini-helium --vertex-project <PROJECT_ID> \
  --access-token-env TC_VERTEX_ACCESS_TOKEN \
  --goal "<goal>" --max-steps 4 --max-tool-calls 6 --timeout-seconds 120
```

`doctor` reports `ready_to_run: false` for this provider by design: the endpoint is remote, and
`doctor` never adds `--allow-remote-inference` or `--access-token-env`. Take the command it prints,
keep its `--allow-fs-read` and `--allow-fs-write` grants exactly as printed and in that order,
replace `analyze` with the command you want, and add the two operator flags yourself:

```sh
# 2. Run (the token is read from the environment variable; it is never an argument)
node --permission --allow-fs-read=<WS> --allow-fs-read=<EV> --allow-fs-read=<TC> --allow-fs-write=<EV> \
  <TC>/bin/tantular-coder.mjs propose --workspace <WS> --evidence-dir <EV> \
  --provider vertex-ai --profile gemini-helium --vertex-project <PROJECT_ID> \
  --access-token-env TC_VERTEX_ACCESS_TOKEN --allow-remote-inference \
  --max-steps 4 --max-tool-calls 6 --timeout-seconds 120 --max-provider-bytes 1048576 \
  --goal "<goal>"

# 3. Verify the evidence
node <TC>/bin/tantular-coder.mjs verify-evidence <EV>
```

`analyze` and `plan` take the same options. The added flags need no extra filesystem grant. Keep
`NODE_OPTIONS` free of permission options. Do not use `--allow-unconfined` for a live run unless
the owner authorizes that exception.

## Cost and privacy

- **Every request is billed** to the Google Cloud project you name, under Google's pricing for the
  model. Thinking tokens are billed as output. The whole conversation, including tool results, is
  sent again on every step, so cost grows with the number of steps.
- **Bound a run before you start it.** `--max-steps`, `--max-tool-calls`, `--timeout-seconds`,
  `--request-timeout-ms` and `--max-provider-bytes` all apply. The byte budget counts each request
  body before it is sent, including replayed history and thought signatures; a request that would
  exceed it is not sent. A rate-limit or server error (HTTP 429, 5xx) is retried within the
  existing per-step bound (one retry by default), and each attempt is a billed request if it
  reaches the model.
- **Repository content leaves this machine.** The goal, the repository summary, and every file
  excerpt and search result the model asks for are sent to Google. Secret redaction and the path
  denylist apply as for every provider, and they are heuristic. Do not point this provider at a
  repository whose content may not be sent to Google under your agreements. Google's data handling
  for your project is governed by your Google Cloud terms; Tantular Coder cannot verify it.
- **Data residency.** `global` gives no regional processing commitment. Check Google's
  documentation for what `us` provides before relying on it.
- **Evidence.** Remote runs default to `minimal` evidence. The access token, the project ID, the
  request URL and thought signatures are never written to evidence at any level. Token counts,
  including thinking tokens (`reasoningTokens`), are recorded per response. Proposals are shown in
  the command output and are never applied to the workspace.

## Thought signatures and reasoning

- Responses may carry an opaque `thoughtSignature` on text and `functionCall` parts. The provider
  keeps each model turn's original parts in process memory and sends them back unchanged, in the
  same order and with the same call IDs, on later steps of the **same run**. Tool results are
  returned as `functionResponse` parts in call order.
- Signatures are scoped to one run. They are not written to evidence, not printed, and not
  available to a later run. A new run starts a new conversation.
- Thought text is never requested. If a response contains a thought part, its text is discarded.
  A signature attached to a thought part is kept and replayed in a thought part with empty text,
  because the next turn needs it. `thought_signature` is accepted as an input spelling and always
  replayed as `thoughtSignature`.
  `--retain-reasoning` is refused with this provider: there is nothing to retain.
- A model turn that Tantular Coder rejected (for example a tool call that failed validation) is not
  replayed.

## What to expect

- Without `--allow-remote-inference`: `consent_required`, nothing sent.
- `failed (provider_error:AUTH_REJECTED)`: the token expired or was rejected. Refresh and re-run.
- `failed (provider_error:HTTP_ERROR)`: the status code is in the evidence event (`model.error`):
  403 (permission, API not enabled, or wrong project), 404 (model not available in that project
  and location), 400 (request refused), 429 or 5xx after the bounded retry. Error bodies from
  Google are deliberately **not** recorded or shown, because they can echo request content or
  identifiers. Reproduce the request with your own tooling if you need the full message.
- `failed (provider_error:PROTOCOL)`: the response had a shape this client does not implement (see
  below), and the run stopped instead of guessing.
- Tool calls are validated and authorized exactly as for every other provider. Patch proposals go
  to `<EV>/proposals/` (standard evidence) or the command output only.

## Gemini 4 Carbon

`--profile gemini-4-carbon` (or `bin/tantular <folder> --carbon`) uses the same provider, inputs and consent.
The coding agent (`bin/tantular`) passed one small live test with it on 1 January 2027: a one-line bug fix at the
`global` location. `analyze`, `plan` and `propose` are **not live-verified** with Carbon. The one difference: Carbon refuses `MINIMAL` thinking with HTTP 400, so
`--reasoning off`/`auto` sends `LOW`; `on` sends `MEDIUM`. Thinking tokens count toward the output budget.

## Limitations

- **Not live-verified.** No request has been sent to Google from this implementation. Field names
  and behaviour follow the published API shape. The first live run needs owner authorization and
  should be a small `analyze` on a disposable repository.
- **The `us` host is an assumption** (see the table). `global` is the only verified endpoint.
- **Thinking cannot be turned off.** `--reasoning off` selects the lowest level, `MINIMAL`. With the
  default 3072-token output budget (4096 with `--reasoning on`), a response that spends it on
  thinking is reported as incomplete and retried with a larger budget, up to the engine cap of 4096
  that all providers share. Raising that cap is an engine change and is not part of this provider.
- **Fails closed on what it does not implement:** streaming, more than one candidate, inline or
  file data, code execution, grounding and search tools, context caching, images, audio and video,
  and any response part other than text and function calls. A function call in a turn that did
  not finish normally (for example `MAX_TOKENS`) is not executed.
- **Tool schemas are sent as a subset** (types, descriptions, required fields and bounds). Local
  validation always uses the full schema.
- **Sampling is not applied.** Each `model.request` event records the engine's `sampling` request
  and, next to it, `provider_applied`: `sampling_applied: false`, the `thinkingLevel` actually sent
  (`MINIMAL` for `--reasoning off`/`auto`, `MEDIUM` for `on`) and the `maxOutputTokens` sent. These
  fields are kept at the minimal evidence level.
- **Only `gemini-helium` and `gemini-4-carbon`**, and only project IDs. Other Gemini models, project numbers, API keys,
  service-account key files and application-default credentials are not supported.
- A conversation does not carry over to another run, model or provider, and a run cannot be
  resumed.
