// @ts-check
/**
 * Minimal .gitignore semantics (root .gitignore only, plus built-in noise directories).
 * Supported: comments, blank lines, negation (!), directory-only (trailing /), anchoring (leading or
 * embedded /), *, **, ?, and simple [] classes. Nested .gitignore files are NOT read (documented limit).
 */

const BUILTIN = ['node_modules/', '__pycache__/', '.venv/', 'venv/', '.pytest_cache/', '.mypy_cache/', '.ruff_cache/'];

/**
 * @param {string} glob
 * @returns {string}
 */
function globToRegexSource(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        const prevSlash = i === 0 || glob[i - 1] === '/';
        const nextSlash = glob[i + 2] === '/';
        if (prevSlash && nextSlash) {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '[') {
      const end = glob.indexOf(']', i + 1);
      if (end > i + 1) {
        let cls = glob.slice(i + 1, end).replace(/\\/g, '\\\\');
        if (cls.startsWith('!')) cls = `^${cls.slice(1)}`;
        re += `[${cls}]`;
        i = end;
      } else re += '\\[';
    } else if (c === '\\' && i + 1 < glob.length) {
      re += glob[i + 1].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
      i += 1;
    } else re += c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }
  return re;
}

/**
 * @typedef {{ negate: boolean, dirOnly: boolean, re: RegExp, source: string }} IgnoreRule
 */

/**
 * @param {string} text contents of a .gitignore
 * @param {{ builtin?: boolean }} [opts]
 * @returns {IgnoreRule[]}
 */
export function parseIgnore(text, opts = { builtin: true }) {
  const lines = [...(opts.builtin === false ? [] : BUILTIN), ...String(text ?? '').split(/\r?\n/)];
  /** @type {IgnoreRule[]} */
  const rules = [];
  for (let raw of lines) {
    raw = raw.replace(/(?<!\\)\s+$/, '');
    if (!raw || raw.startsWith('#')) continue;
    let negate = false;
    if (raw.startsWith('!')) {
      negate = true;
      raw = raw.slice(1);
    } else if (raw.startsWith('\\!') || raw.startsWith('\\#')) raw = raw.slice(1);
    let dirOnly = false;
    if (raw.endsWith('/')) {
      dirOnly = true;
      raw = raw.slice(0, -1);
    }
    if (!raw) continue;
    const anchored = raw.includes('/');
    if (raw.startsWith('/')) raw = raw.slice(1);
    const body = globToRegexSource(raw);
    const re = new RegExp(anchored ? `^${body}$` : `^(?:.*/)?${body}$`);
    rules.push({ negate, dirOnly, re, source: raw });
  }
  return rules;
}

/**
 * @param {IgnoreRule[]} rules
 * @param {string} rel POSIX relative path
 * @param {boolean} isDir
 */
function matchOne(rules, rel, isDir) {
  let ignored = false;
  for (const r of rules) {
    if (r.dirOnly && !isDir) continue;
    if (r.re.test(rel)) ignored = !r.negate;
  }
  return ignored;
}

/**
 * Whether a path is ignored. If any ancestor directory is ignored, the path is ignored
 * (git cannot re-include files below an excluded directory).
 * @param {IgnoreRule[]} rules
 * @param {string} rel
 * @param {boolean} isDir
 */
export function isIgnored(rules, rel, isDir) {
  if (!rel) return false;
  const parts = rel.split('/');
  for (let i = 1; i < parts.length; i += 1) {
    if (matchOne(rules, parts.slice(0, i).join('/'), true)) return true;
  }
  return matchOne(rules, rel, isDir);
}
