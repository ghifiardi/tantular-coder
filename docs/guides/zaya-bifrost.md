# ZAYA through a Bifrost gateway (deployment-specific profile)

**Status:** deployment-specific and partly verified. The profile `zaya-1.5-8b-diffusion-bifrost`
describes one route: ZAYA1.5-8B-Diffusion served by vLLM behind a Bifrost gateway and addressed by
the gateway model ID `Zyphra/Zyphra/ZAYA1.5-8B-Diffusion`. Any run against it is live, **remote**
inference and needs explicit owner authorization. The mandatory test suite and CI never contact it;
`test/integration/zaya-bifrost-profile.test.mjs` covers the profile with a loopback fixture only.

## What the profile claims

| Setting | Value | Basis |
| --- | --- | --- |
| Provider | `openai-compatible` | verified |
| Model ID sent | `Zyphra/Zyphra/ZAYA1.5-8B-Diffusion` | verified (gateway model list and completions) |
| Locality | remote for every base URL; consent always required | enforced by the profile |
| Native tool calls | yes | verified: structured `message.tool_calls` |
| Tool-call arguments | JSON string | verified |
| Authentication | `Authorization: Bearer` from `--api-key-env` | verified on the completion route |
| Maximum context | 8192 tokens | **default**, inherited; not measured |
| Output budget | 1024 tokens (doubles on truncation, cap 4096) | **default**, inherited; not measured |
| Reasoning control | none sent; reasoning history stripped | **default**; the deployment returns reasoning text, no control was tested |
| Seed | not sent | **default** |
| Model revision, decoding mode | unknown | no deployment evidence |

The verification was one tool-call probe and one confined `propose` run on a small synthetic
fixture (2026-12-16). It shows that the route works. It is not a quality or reliability measurement.

The generic profile `zaya-1.5-8b-diffusion` (model ID `Zyphra/ZAYA1.5-8B-Diffusion`) is unchanged and
stays conservative: it declares no native tool calling, so model commands refuse it with
`CAPABILITY_MISSING`. Use it for any ZAYA endpoint that is not this deployment.

## Selecting the profile

The profile is **explicit opt-in**. Name it:

```sh
--provider openai-compatible --profile zaya-1.5-8b-diffusion-bifrost
```

- **No automatic activation.** Without `--profile`, no model ID selects this profile, not even the
  exact gateway ID. `--model Zyphra/Zyphra/ZAYA1.5-8B-Diffusion` alone gets the unprofiled generic
  settings, which declare no native tool calling, so model commands refuse it with
  `CAPABILITY_MISSING`. `--model Zyphra/ZAYA1.5-8B-Diffusion` selects the generic ZAYA profile.
- **Pinned model.** The profile supplies the gateway model ID. Omit `--model`, or pass exactly
  `Zyphra/Zyphra/ZAYA1.5-8B-Diffusion`. Any other `--model` is refused with `PROFILE_MODEL_PINNED`
  before any request is sent and before evidence is written.
- **Always remote.** The profile is classified remote for every base URL, including loopback.
  `--declare-local` does not change that. Without `--allow-remote-inference` the run stops with
  `consent_required` and sends nothing.

**Selecting the profile does not verify the endpoint.** The profile pins the model ID. The base URL
stays an operator input and is not checked against the verified deployment. You, the operator, must
point `--base-url` at the deployment that was verified. On any other endpoint the tool-calling claim
is unverified, even if it serves a model under the same ID; use the generic profile there.

## Operator inputs

The profile holds no endpoint and no credential. Supply three things on each run:

1. `--base-url <BASE_URL>`: the OpenAI-compatible root of the **verified** gateway deployment, ending
   in `/v1`. The egress guard allows this origin only. Nothing checks that it is the verified
   deployment; that is your responsibility.
2. `--api-key-env <NAME>`: the **name** of an environment variable that holds the gateway key. The
   client sends it as `Authorization: Bearer <value>`. It cannot send another header. Never put the
   key itself on the command line.
3. `--allow-remote-inference`: explicit consent that repository content leaves this machine. It is
   scoped to this endpoint host and model, and recorded in the evidence.

## Confined run (H03)

Placeholders: `<TC>` is the Tantular Coder checkout, `<WS>` the workspace, and `<EV>` a new, empty
evidence directory (mode 700) outside `<WS>` that satisfies the evidence-location rules in the README.

```sh
mkdir -m 700 <EV>

# 1. Let doctor print the grant set and the command (offline; no request is made)
node <TC>/bin/tantular-coder.mjs doctor --workspace <WS> --evidence-dir <EV> \
  --provider openai-compatible --profile zaya-1.5-8b-diffusion-bifrost --base-url <BASE_URL> \
  --goal "<goal>" --max-steps 4 --max-tool-calls 6 --timeout-seconds 120
```

`doctor` reports `ready_to_run: false` for this profile by design: the endpoint is remote and
`doctor` never adds `--allow-remote-inference` or `--api-key-env`. Take the command it prints, keep
its `--allow-fs-read` and `--allow-fs-write` grants exactly as printed and in that order, replace
`analyze` with the command you want, and add the two operator flags yourself:

```sh
# 2. Run (the key is read from the environment variable; it is never an argument)
node --permission --allow-fs-read=<WS> --allow-fs-read=<EV> --allow-fs-read=<TC> --allow-fs-write=<EV> \
  <TC>/bin/tantular-coder.mjs propose --workspace <WS> --evidence-dir <EV> \
  --provider openai-compatible --profile zaya-1.5-8b-diffusion-bifrost --base-url <BASE_URL> \
  --api-key-env <NAME> --allow-remote-inference \
  --max-steps 4 --max-tool-calls 6 --timeout-seconds 120 --goal "<goal>"

# 3. Verify the evidence
node <TC>/bin/tantular-coder.mjs verify-evidence <EV>
```

The two added flags need no extra filesystem grant. Keep `NODE_OPTIONS` free of permission options.
Do not use `--allow-unconfined` for a live run unless the owner authorizes that exception.

## What to expect

- Without `--allow-remote-inference` the run stops with `consent_required` before any request, with
  or without `--declare-local`.
- A `--model` other than the pinned ID is refused (`PROFILE_MODEL_PINNED`); nothing is sent or written.
- If the gateway rejects the key, the run fails with a provider `HTTP_ERROR` and no proposal.
- Proposals are written to `<EV>/proposals/` only. They are never applied to `<WS>`.
- The key is not written to the evidence, the manifest or the output.

## Open items

- Maximum context, output budget, model revision, reasoning controls and decoding mode have no
  deployment evidence. Treat the values above as defaults.
- A gateway that requires its own key header instead of `Authorization: Bearer` is not supported by
  the client.
