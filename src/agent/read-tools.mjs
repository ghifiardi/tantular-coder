// @ts-check
/**
 * Read tools as the agent offers them. Models page through files by line, because that is what search
 * results and diffs give them, so read_file here takes line numbers; the read-only commands keep their
 * byte offsets. All access still goes through Workspace.
 */
import { BudgetError } from '../core/errors.mjs';
import { MAX_FILE_BYTES } from '../workspace/containment.mjs';
import { searchCode } from '../tools/search-code.mjs';

/** Below the pipeline's result cap, so the header and the notes below always survive it. */
const MAX_TEXT_BYTES = 18_000;

/** @type {import('../tools/registry.mjs').Tool} */
export const readLines = {
  name: 'read_file',
  capability: 'read',
  description: 'Read a UTF-8 text file. Without start_line it reads from the top. Long files are returned in parts; the result says which start_line to use for the next part. Secrets are redacted.',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['path'],
    properties: {
      path: { type: 'string', minLength: 1, maxLength: 1024, description: 'File path relative to the workspace root.' },
      start_line: { type: 'integer', minimum: 1, maximum: 1048576, description: 'First line to read, counting from 1, as in search_code results.' },
      line_count: { type: 'integer', minimum: 1, maximum: 1048576, description: 'Number of lines to read. Omit to read as much as fits.' },
    },
  },
  authorize: (args, ctx) => {
    const target = ctx.workspace.resolve(args.path, { expect: 'file' });
    if (ctx.budget.readRemaining <= 0) throw new BudgetError('READ_BUDGET_EXHAUSTED', 'read budget exhausted');
    return { rel: target.rel, start: Number(args.start_line ?? 1), count: Number(args.line_count ?? Infinity) };
  },
  run: (p, ctx) => {
    const { text } = ctx.workspace.readText(p.rel, { limit: MAX_FILE_BYTES + 1 });
    const lines = text.split('\n');
    if (lines.at(-1) === '') lines.pop();
    const total = lines.length;
    if (p.start > total) return { text: `file: ${p.rel} has only ${total} lines; start_line ${p.start} is past the end`, data: { bytes: 0, truncated: false } };
    const room = Math.min(MAX_TEXT_BYTES, ctx.budget.readRemaining);
    /** @type {string[]} */
    const out = [];
    let bytes = 0;
    let cut = false;
    for (let i = p.start - 1; i < total && out.length < p.count; i += 1) {
      const n = Buffer.byteLength(lines[i], 'utf8') + 1;
      if (bytes + n > room) {
        if (!out.length) {
          out.push(Buffer.from(lines[i], 'utf8').subarray(0, room).toString('utf8'));
          bytes = room;
          cut = true;
        }
        break;
      }
      out.push(lines[i]);
      bytes += n;
    }
    ctx.budget.addBytesRead(Math.min(bytes, ctx.budget.readRemaining));
    const last = p.start + out.length - 1;
    const more = last < total;
    const note = `${cut ? `\n[line ${last} is too long and was cut]` : ''}${more ? `\n[more: ${total - last} lines follow; continue with start_line ${last + 1}]` : ''}`;
    return { text: `file: ${p.rel} (lines ${p.start}-${last} of ${total})\n${out.join('\n')}${note}`, data: { bytes, truncated: more || cut } };
  },
};

/** @type {import('../tools/registry.mjs').Tool} search_code, where "a|b" finds either text without the regex flag */
const alternatives = (/** @type {string} */ q) => {
  // Models often escape as if it were a regular expression: "foo\\(|bar" means foo( or bar.
  const parts = q.split('|').map((p) => p.replace(/\\(.)/g, '$1'));
  return parts.length > 1 && parts.every((p) => p.trim()) ? parts.map((p) => p.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|') : null;
};

/** @type {import('../tools/registry.mjs').Tool} */
export const searchAny = {
  ...searchCode,
  description: 'Search text files. The query is literal text, or several alternatives separated by "|"; set regex for a restricted regular expression. path may be a directory or one file. Returns file:line matches (secrets redacted).',
  authorize: (args, ctx) => {
    const query = args.regex === undefined ? alternatives(String(args.query)) : null;
    return searchCode.authorize(query === null ? args : { ...args, query, regex: true }, ctx);
  },
};
