# Paste into Claude Code
Act as the lead implementation engineer for the experimental Tantular Coder initiative. Read docs/PLAN.md and .claude/skills/tantular-coder/SKILL.md from this handoff. If these are outside the repository, read them from the supplied extracted directory. Follow existing CLAUDE.md instructions and do not overwrite unrelated files.

Execute Phase 0 only now. Inspect the current repository, agent_service, model adapters, deployment configuration, git state and tests. Identify the correct integration point and whether our hosted GPU supports the upstream accelerated runtime. Do not assume access to the hosted GPU; request read-only inventory if unavailable. Do not download weights, install dependencies, modify remote infrastructure, create paid resources, push, merge or deploy.

Return: (1) repository inventory and proposed file-level changes, (2) GPU readiness matrix with observed SKU/VRAM/free capacity and compatibility evidence, (3) isolated staging deployment proposal with exact version pins or unresolved pins, (4) evaluation design and proposed acceptance thresholds, (5) risks and rollback, (6) approval request for Phase 1 including estimated compute/storage costs or unknowns. Save a discovery report only if local file changes are authorized; otherwise present it in chat. Stop at the approval gate.

After approval, execute one phase at a time following the plan and skill. Never claim a test passed without output. Maintain a decision log and evidence manifest. Keep the existing Tantular services untouched. Ask before changing scope.
