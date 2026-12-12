// @ts-check
/**
 * Read-only tools: repo_summary, list_files, read_file.
 * Each tool has: schema (validated before authorization), authorize(args, ctx) (semantic policy
 * checks; throws PolicyError; NO data is read) and run(prepared, ctx) (performs the read).
 */
import { summarizeRepository, listEntries } from '../workspace/discovery.mjs';
import { BudgetError } from '../core/errors.mjs';

const PATH = { type: 'string', minLength: 1, maxLength: 1024, description: 'Path relative to the workspace root (POSIX separators).' };

/** @type {import('./registry.mjs').Tool} */
export const repoSummary = {
  name: 'repo_summary',
  capability: 'read',
  description: 'Deterministic summary of the repository: languages, manifests, top-level entries. Takes no arguments.',
  schema: { type: 'object', additionalProperties: false, properties: {} },
  authorize: () => ({}),
  run: (_p, ctx) => {
    const s = summarizeRepository(ctx.workspace);
    return { text: JSON.stringify(s, null, 2), data: { files: s.files } };
  },
};

/** @type {import('./registry.mjs').Tool} */
export const listFiles = {
  name: 'list_files',
  capability: 'read',
  description: 'List files and directories below a workspace directory (symbolic links are shown but never followed; secret and git-ignored paths are hidden).',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      path: { ...PATH, description: 'Directory relative to the workspace root; "." for the root.' },
      depth: { type: 'integer', minimum: 1, maximum: 6 },
      max_entries: { type: 'integer', minimum: 1, maximum: 2000 },
    },
  },
  authorize: (args, ctx) => {
    const lim = ctx.policy.tools.list_files;
    const dir = ctx.workspace.resolve(args.path ?? '.', { expect: 'dir' });
    return { rel: dir.rel, depth: Math.min(Number(args.depth ?? 2), lim.maxDepth), maxEntries: Math.min(Number(args.max_entries ?? 500), lim.maxEntries) };
  },
  run: (p, ctx) => {
    const r = listEntries(ctx.workspace, p.rel, { depth: p.depth, maxEntries: p.maxEntries });
    const lines = r.entries.map((e) => (e.type === 'dir' ? `${e.path}/` : e.type === 'symlink' ? `${e.path} -> (symlink, not followed)` : e.path));
    const footer = `${r.truncated ? '\n[truncated]' : ''}${r.hidden ? `\n[${r.hidden} entries hidden by policy]` : ''}`;
    return { text: lines.join('\n') + footer, data: { entries: r.entries.length, hidden: r.hidden, truncated: r.truncated } };
  },
};

/** @type {import('./registry.mjs').Tool} */
export const readFile = {
  name: 'read_file',
  capability: 'read',
  description: 'Read a window of a UTF-8 text file in the workspace (max 20000 bytes per call). Secrets are redacted.',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['path'],
    properties: {
      path: PATH,
      offset: { type: 'integer', minimum: 0, maximum: 1048576 },
      limit: { type: 'integer', minimum: 1, maximum: 20000 },
    },
  },
  authorize: (args, ctx) => {
    const target = ctx.workspace.resolve(args.path, { expect: 'file' });
    const limit = Math.min(Number(args.limit ?? ctx.policy.tools.read_file.maxBytes), ctx.policy.tools.read_file.maxBytes);
    if (ctx.budget.readRemaining <= 0) throw new BudgetError('READ_BUDGET_EXHAUSTED', 'read budget exhausted');
    return { rel: target.rel, offset: Number(args.offset ?? 0), limit: Math.min(limit, ctx.budget.readRemaining) };
  },
  run: (p, ctx) => {
    const r = ctx.workspace.readText(p.rel, { offset: p.offset, limit: p.limit });
    ctx.budget.addBytesRead(r.bytes);
    const header = `file: ${r.rel} (bytes ${p.offset}-${p.offset + r.bytes} of ${r.totalBytes}${r.truncated ? ', truncated' : ''})`;
    return { text: `${header}\n${r.text}`, data: { bytes: r.bytes, truncated: r.truncated } };
  },
};
