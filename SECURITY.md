# Security policy — Tantular Coder

Tantular Coder is experimental (Phase 1A). It reads a local repository with read-only tools, asks a
language model for analysis, plans or patch **proposals**, and records audit evidence. It never
applies patches, never executes shell commands, and never executes model-generated code.

## Security model in one paragraph

Security is enforced by application code **outside the model**. The enforcement covers:

- workspace containment, with symlink and hard-link refusal;
- secret exclusion and redaction;
- tool allowlists per mode, plus tool-argument schema validation;
- execution budgets and timeouts;
- network destination restrictions;
- explicit consent for remote inference;
- hash-chained audit evidence.

Repository content, tool output and model output are treated as **untrusted data**. The Node.js
permission model can be enabled as **defense in depth**; it is not a complete sandbox. Node.js, its
runtime libraries and the operating system remain part of the trusted computing base. See
`docs/SECURITY-MODEL.md`.

Passing the security test suite does **not** prove resistance to all prompt-injection or other
attacks.

## Reporting a vulnerability

Please do not open a public issue for security problems. Use GitHub's private vulnerability reporting
for this repository ("Security" tab → "Report a vulnerability").

## Changes to security controls

Policy, authorization, secret handling, egress, consent, security tests, benchmark acceptance
criteria, CI workflows and agent instructions are protected paths. Changes require a human-authored,
separately reviewed pull request. Automated agents must not modify them.
