// @ts-check
/**
 * propose_patch: turns exact find/replace edits on ONE existing workspace file into a unified diff,
 * validates it in memory and records it as an evidence artefact. The workspace is never written.
 */
import { createUnifiedDiff, applyUnifiedDiff, diffStat } from '../patch/unified-diff.mjs';
import { PolicyError, TantularError } from '../core/errors.mjs';
import { sensitivePathFlags } from '../patch/sensitive-paths.mjs';

/** @type {import('./registry.mjs').Tool} */
export const proposePatch = {
  name: 'propose_patch',
  capability: 'propose',
  description:
    'Propose (never apply) a change to one existing text file. Each edit replaces an exact snippet that must occur exactly once in the current file. A human reviews and applies proposals outside Tantular Coder.',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['path', 'edits', 'rationale'],
    properties: {
      path: { type: 'string', minLength: 1, maxLength: 1024 },
      rationale: { type: 'string', minLength: 1, maxLength: 2000 },
      edits: {
        type: 'array',
        minItems: 1,
        maxItems: 20,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['find', 'replace'],
          properties: { find: { type: 'string', minLength: 1, maxLength: 20000 }, replace: { type: 'string', maxLength: 20000 } },
        },
      },
    },
  },
  authorize: (args, ctx) => {
    const lim = ctx.policy.tools.propose_patch;
    if (ctx.proposals.length >= lim.maxProposals) throw new PolicyError('proposal-limit', `at most ${lim.maxProposals} proposals per run`);
    if (args.edits.length > lim.maxEdits) throw new PolicyError('proposal-too-many-edits', `at most ${lim.maxEdits} edits`);
    const target = ctx.workspace.resolve(args.path, { expect: 'file' });
    if (target.size > lim.maxFileBytes) throw new PolicyError('file-too-large', `file larger than ${lim.maxFileBytes} bytes`);
    return { rel: target.rel, size: target.size, edits: args.edits, rationale: args.rationale };
  },
  run: (p, ctx) => {
    const original = ctx.workspace.readText(p.rel, { limit: p.size + 1 }).text;
    let updated = original;
    p.edits.forEach((/** @type {{find: string, replace: string}} */ e, /** @type {number} */ i) => {
      const first = updated.indexOf(e.find);
      if (first === -1) throw new TantularError('PROPOSAL_INVALID', `edit ${i + 1}: find text not present in ${p.rel}`);
      if (updated.indexOf(e.find, first + 1) !== -1) throw new TantularError('PROPOSAL_INVALID', `edit ${i + 1}: find text occurs more than once in ${p.rel}`);
      updated = updated.slice(0, first) + e.replace + updated.slice(first + e.find.length);
    });
    if (updated === original) throw new TantularError('PROPOSAL_INVALID', 'edits produce no change');
    const diff = createUnifiedDiff(p.rel, original, updated);
    if (applyUnifiedDiff(original, diff) !== updated) throw new TantularError('PROPOSAL_INVALID', 'internal diff validation failed');
    const n = ctx.proposals.length + 1;
    const artifact = ctx.evidence.writeArtifact(`proposals/${String(n).padStart(4, '0')}.diff`, diff);
    const stat = diffStat(diff);
    const sensitive = sensitivePathFlags(p.rel);
    const proposal = { id: n, path: p.rel, rationale: p.rationale, artifact: artifact.name, sha256: artifact.sha256, ...stat, sensitive, diff: artifact.content, applied: false };
    ctx.proposals.push(proposal);
    return {
      text: `proposal #${n} recorded for ${p.rel} (+${stat.added} -${stat.removed}). It has NOT been applied; a human will review it.${sensitive.length ? ` Flagged for extra review: ${sensitive.join(', ')}.` : ''}`,
      data: { proposal: n, path: p.rel, added: stat.added, removed: stat.removed, sha256: artifact.sha256, sensitive },
    };
  },
};
