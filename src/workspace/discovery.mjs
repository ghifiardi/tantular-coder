// @ts-check
/**
 * Deterministic repository discovery: directory listing and repository summary.
 * Never follows symbolic links; never lists denylisted or git-ignored entries.
 */
import { readdirSync, lstatSync } from 'node:fs';
import path from 'node:path';

const LANGUAGE_BY_EXT = /** @type {Record<string, string>} */ ({
  '.py': 'Python', '.js': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript', '.jsx': 'JavaScript',
  '.ts': 'TypeScript', '.tsx': 'TypeScript', '.sql': 'SQL', '.go': 'Go', '.rs': 'Rust', '.java': 'Java',
  '.kt': 'Kotlin', '.rb': 'Ruby', '.php': 'PHP', '.cs': 'C#', '.c': 'C', '.h': 'C', '.cpp': 'C++', '.hpp': 'C++',
  '.swift': 'Swift', '.sh': 'Shell', '.md': 'Markdown', '.json': 'JSON', '.yml': 'YAML', '.yaml': 'YAML',
  '.toml': 'TOML', '.html': 'HTML', '.css': 'CSS',
});

const MANIFESTS = new Set([
  'package.json', 'pyproject.toml', 'requirements.txt', 'setup.py', 'setup.cfg', 'Pipfile', 'go.mod', 'Cargo.toml',
  'pom.xml', 'build.gradle', 'build.gradle.kts', 'Gemfile', 'composer.json', 'Makefile', 'Dockerfile', 'tsconfig.json',
]);

/**
 * @typedef {{ path: string, type: 'file'|'dir'|'symlink'|'other', size?: number }} Entry
 */

/**
 * List entries below a directory, breadth-first, sorted, depth- and count-limited.
 * @param {import('./containment.mjs').Workspace} ws
 * @param {string} relDir already validated via ws.resolve(..., {expect:'dir'})
 * @param {{ depth: number, maxEntries: number }} limits
 */
export function listEntries(ws, relDir, limits) {
  /** @type {Entry[]} */
  const entries = [];
  let hidden = 0;
  let truncated = false;
  /** @type {{ rel: string, depth: number }[]} */
  const queue = [{ rel: relDir, depth: 0 }];
  while (queue.length > 0) {
    const { rel, depth } = /** @type {{ rel: string, depth: number }} */ (queue.shift());
    let names;
    try {
      names = readdirSync(path.join(ws.root, rel)).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const childRel = rel ? `${rel}/${name}` : name;
      let st;
      try {
        st = lstatSync(path.join(ws.root, childRel));
      } catch {
        continue;
      }
      const isDir = st.isDirectory();
      if (!ws.isVisible(childRel, isDir)) {
        hidden += 1;
        continue;
      }
      if (entries.length >= limits.maxEntries) {
        truncated = true;
        break;
      }
      if (st.isSymbolicLink()) entries.push({ path: childRel, type: 'symlink' });
      else if (isDir) {
        entries.push({ path: childRel, type: 'dir' });
        if (depth + 1 < limits.depth) queue.push({ rel: childRel, depth: depth + 1 });
      } else if (st.isFile()) entries.push({ path: childRel, type: 'file', size: st.size });
      else entries.push({ path: childRel, type: 'other' });
    }
    if (truncated) break;
  }
  return { entries, hidden, truncated };
}

/**
 * Deterministic repository summary (no model involved).
 * @param {import('./containment.mjs').Workspace} ws
 */
export function summarizeRepository(ws) {
  const { entries, hidden, truncated } = listEntries(ws, '', { depth: 12, maxEntries: 5000 });
  /** @type {Record<string, number>} */
  const languages = {};
  const manifests = [];
  let files = 0;
  let bytes = 0;
  let symlinks = 0;
  for (const e of entries) {
    if (e.type === 'symlink') symlinks += 1;
    if (e.type !== 'file') continue;
    files += 1;
    bytes += e.size ?? 0;
    const base = e.path.split('/').pop() ?? '';
    if (MANIFESTS.has(base)) manifests.push(e.path);
    const lang = LANGUAGE_BY_EXT[path.extname(base).toLowerCase()];
    if (lang) languages[lang] = (languages[lang] ?? 0) + 1;
  }
  let isGitRepo = false;
  try {
    isGitRepo = lstatSync(path.join(ws.root, '.git')).isDirectory();
  } catch {
    /* not a git repo */
  }
  return {
    workspace: ws.name,
    git_repository: isGitRepo,
    files,
    total_bytes: bytes,
    symlinks_not_followed: symlinks,
    hidden_entries: hidden,
    truncated,
    languages: Object.fromEntries(Object.entries(languages).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))),
    manifests: manifests.sort(),
    top_level: entries.filter((e) => !e.path.includes('/')).map((e) => (e.type === 'dir' ? `${e.path}/` : e.path)),
  };
}
