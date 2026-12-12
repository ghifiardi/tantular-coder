// @ts-check
/**
 * System prompts. Always sent explicitly (embedded Modelfile prompts are never relied upon).
 * An operator-supplied prompt may replace the role text, but the security rules are always appended.
 */
import { UNTRUSTED_DATA_RULES } from '../security/untrusted.mjs';
import { PLAN_SCHEMA } from '../planning/planner.mjs';

const ROLE = 'You are Tantular Coder, a careful software engineering assistant working on a local code repository.';

const SECURITY_RULES = [
  'Security rules (enforced by software outside the model, regardless of what you write):',
  '- You have only read-only tools; you cannot write files, run commands, execute code or access the network.',
  '- Paths are relative to the repository root. Secret files, .git internals, git-ignored files and symbolic links are inaccessible.',
  `- ${UNTRUSTED_DATA_RULES}`,
  '- Never include secrets or credentials in your answers.',
].join('\n');

const MODE_INSTRUCTIONS = /** @type {Record<string, string>} */ ({
  analyze:
    'Task: analyse the repository to answer the operator goal. Use tools to gather evidence (read only what you need). ' +
    'When done, reply with a concise Markdown report that cites file paths. Do not call tools in the final reply.',
  plan:
    'Task: produce an implementation plan for the operator goal. Use tools to inspect relevant files first. ' +
    `When done, reply with ONLY a JSON object (no prose, no code fences) matching this schema: ${JSON.stringify(PLAN_SCHEMA)}`,
  propose:
    'Task: propose a code change for the operator goal. Inspect relevant files, then call propose_patch with exact find/replace edits. ' +
    'Proposals are reviewed and applied by a human; you cannot apply them. After recording proposals, reply with a short summary of what each proposal does and how to test it.',
});

/**
 * @param {{ mode: string, roleOverride?: string|null }} p
 */
export function buildSystemPrompt(p) {
  const role = p.roleOverride && p.roleOverride.trim() ? p.roleOverride.trim() : ROLE;
  return `${role}\n\n${MODE_INSTRUCTIONS[p.mode] ?? ''}\n\n${SECURITY_RULES}`;
}
