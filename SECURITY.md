# Security policy — Tantular Coder

Tantular Coder is experimental. It consists of two programs with different abilities:

- **`tantular-coder`** (`analyze`, `plan`, `propose`) reads a local repository with read-only tools, asks
  a language model for analysis, plans or patch **proposals**, and records audit evidence. It never
  applies patches, never executes shell commands, and never executes model-generated code.
- **`tantular`**, the interactive coding agent, can also change files in the folder it is opened on and,
  on macOS, run commands. It can therefore execute model-generated code, within the limits below.

## Security model in brief

Security is enforced by application code **outside the model**. The enforcement covers:

- workspace containment, with symlink and hard-link refusal;
- secret exclusion and redaction;
- tool allowlists per mode, plus tool-argument schema validation;
- execution budgets and timeouts;
- network destination restrictions;
- explicit consent for remote inference;
- hash-chained audit evidence.

The coding agent adds:

- operator approval of each edit, bound to the exact change. The operator can switch to automatic
  approval of ordinary edits with `/auto`; sensitive files are still asked about;
- operator approval of each command. The operator can allow one exact command for the rest of a session;
- the macOS sandbox for every command: no network, no changes to workspace files, and no reading of other
  user data or of files matching known secret names. The limits are tested at the start of each session,
  and commands are refused if a test fails, or on any other operating system.

An approved edit can still be harmful, and the operator may later run that code outside the sandbox.
Review every change. The agent has not had an independent security review.

Repository content, tool output and model output are treated as **untrusted data**. The Node.js
permission model can be enabled as **defense in depth**; it is not a complete sandbox. Node.js, its
runtime libraries and the operating system remain part of the trusted computing base. See
`docs/SECURITY-MODEL.md`, section 4c for the coding agent.

Passing the security test suite does **not** prove resistance to all prompt-injection or other
attacks.

## Reporting a vulnerability

Please do not open a public issue for security problems. Use GitHub's private vulnerability reporting
for this repository ("Security" tab → "Report a vulnerability").

## Changes to security controls

Policy, authorization, secret handling, egress, consent, security tests, benchmark acceptance
criteria, CI workflows and agent instructions are protected paths. Changes require a human-authored,
separately reviewed pull request. Automated agents must not modify them.
