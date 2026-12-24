// @ts-check
/**
 * search_code: literal (default) or restricted-regex search over visible workspace text files.
 *
 * Regex safety: JavaScript regexes cannot be interrupted, and worker threads are deliberately not
 * available. Regex mode therefore rejects constructs associated with catastrophic backtracking
 * (nested quantifiers, backreferences, lookbehind) and bounds line length. This is a heuristic
 * mitigation, not a proof of linear-time matching (documented limitation).
 */
import { listEntries } from '../workspace/discovery.mjs';
import { PolicyError } from '../core/errors.mjs';

/**
 * @param {string} q
 * @param {boolean} caseSensitive
 * @returns {RegExp}
 */
export function compileSafeRegex(q, caseSensitive) {
  if (/\\[1-9]|\\k</.test(q)) throw new PolicyError('regex-unsafe', 'backreferences are not allowed');
  if (/\(\?<[=!]/.test(q)) throw new PolicyError('regex-unsafe', 'lookbehind is not allowed');
  if (/\([^()]*[+*][^()]*\)\s*[+*{]/.test(q) || /\([^()]*\{\d+,?\d*\}[^()]*\)\s*[+*{]/.test(q)) {
    throw new PolicyError('regex-unsafe', 'nested quantifiers are not allowed');
  }
  if ((q.match(/[+*]|\{\d/g) ?? []).length > 6) throw new PolicyError('regex-unsafe', 'too many quantifiers');
  try {
    return new RegExp(q, caseSensitive ? '' : 'i');
  } catch {
    throw new PolicyError('regex-invalid', 'invalid regular expression');
  }
}

/** @type {import('./registry.mjs').Tool} */
export const searchCode = {
  name: 'search_code',
  capability: 'read',
  description: 'Search visible text files for a literal string (default) or a restricted regular expression. Returns file:line matches (secrets redacted).',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['query'],
    properties: {
      query: { type: 'string', minLength: 1, maxLength: 200 },
      regex: { type: 'boolean' },
      case_sensitive: { type: 'boolean' },
      path: { type: 'string', minLength: 1, maxLength: 1024 },
      max_results: { type: 'integer', minimum: 1, maximum: 200 },
    },
  },
  authorize: (args, ctx) => {
    const lim = ctx.policy.tools.search_code;
    const at = ctx.workspace.resolve(args.path ?? '.'); // a directory, or one file
    const caseSensitive = Boolean(args.case_sensitive);
    const query = String(args.query);
    if (query.length > lim.maxQueryLength) throw new PolicyError('query-too-long', 'query too long');
    const matcher = args.regex
      ? compileSafeRegex(query, caseSensitive)
      : { test: caseSensitive ? (/** @type {string} */ l) => l.includes(query) : (/** @type {string} */ l) => l.toLowerCase().includes(query.toLowerCase()) };
    return { rel: at.rel, file: at.isDir ? null : { type: 'file', path: at.rel, size: at.size }, matcher, maxResults: Math.min(Number(args.max_results ?? 50), lim.maxResults), lim };
  },
  run: (p, ctx) => {
    const entries = p.file ? [p.file] : listEntries(ctx.workspace, p.rel, { depth: 12, maxEntries: p.lim.maxFiles }).entries;
    /** @type {string[]} */
    const hits = [];
    let skipped = 0;
    let scanned = 0;
    for (const e of entries) {
      if (e.type !== 'file') continue;
      if ((e.size ?? 0) > p.lim.maxFileBytes) {
        skipped += 1;
        continue;
      }
      if (ctx.budget.signal?.aborted) break;
      let text;
      try {
        text = ctx.workspace.readText(e.path, { limit: p.lim.maxFileBytes }).text;
      } catch {
        skipped += 1; // denied (hard link, binary, race) or unreadable: never surfaced
        continue;
      }
      scanned += 1;
      const lines = text.split('\n');
      for (let i = 0; i < lines.length && hits.length < p.maxResults; i += 1) {
        const line = lines[i].length > p.lim.maxLineLength ? lines[i].slice(0, p.lim.maxLineLength) : lines[i];
        if (p.matcher.test(line)) hits.push(`${e.path}:${i + 1}: ${line.trim().slice(0, 300)}`);
      }
      if (hits.length >= p.maxResults) break;
    }
    const text = hits.length ? hits.join('\n') : '(no matches)';
    return { text: `${text}\n[scanned ${scanned} files, skipped ${skipped}]`, data: { hits: hits.length, scanned, skipped } };
  },
};
