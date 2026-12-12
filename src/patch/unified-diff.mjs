// @ts-check
/**
 * Unified diff generation and IN-MEMORY validation. Tantular Coder never applies a diff to the
 * workspace; `applyUnifiedDiff` exists only to verify that a proposal reproduces the intended text.
 */

const NO_EOL = '\\ No newline at end of file';
const MAX_DP_CELLS = 4_000_000;

/**
 * Split into line tokens that keep their '\n' (the last token may lack it).
 * @param {string} text
 * @returns {string[]}
 */
export function toLineTokens(text) {
  if (text === '') return [];
  const tokens = text.split(/(?<=\n)/);
  return tokens;
}

/**
 * Line-level edit script via LCS on the region between common prefix and suffix.
 * @param {string[]} a
 * @param {string[]} b
 * @returns {{ op: ' '|'-'|'+', line: string }[]}
 */
function diffTokens(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  /** @type {{ op: ' '|'-'|'+', line: string }[]} */
  const ops = a.slice(0, start).map((line) => ({ op: /** @type {' '} */ (' '), line }));
  const ma = a.slice(start, endA);
  const mb = b.slice(start, endB);
  if (ma.length * mb.length > MAX_DP_CELLS) {
    for (const line of ma) ops.push({ op: '-', line });
    for (const line of mb) ops.push({ op: '+', line });
  } else {
    const n = ma.length;
    const m = mb.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i][j] = ma[i] === mb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (ma[i] === mb[j]) {
        ops.push({ op: ' ', line: ma[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ op: '-', line: ma[i] });
        i += 1;
      } else {
        ops.push({ op: '+', line: mb[j] });
        j += 1;
      }
    }
    while (i < n) ops.push({ op: '-', line: ma[i++] });
    while (j < m) ops.push({ op: '+', line: mb[j++] });
  }
  for (const line of a.slice(endA)) ops.push({ op: ' ', line });
  return ops;
}

/**
 * @param {string} line token possibly ending with '\n'
 * @param {string} prefix
 */
function emit(line, prefix) {
  return line.endsWith('\n') ? `${prefix}${line}` : `${prefix}${line}\n${NO_EOL}\n`;
}

/**
 * Create a unified diff (git-style a/ b/ headers). Returns '' when texts are identical.
 * @param {string} relPath
 * @param {string} oldText
 * @param {string} newText
 * @param {number} [context]
 */
export function createUnifiedDiff(relPath, oldText, newText, context = 3) {
  if (oldText === newText) return '';
  const ops = diffTokens(toLineTokens(oldText), toLineTokens(newText));
  /** @type {number[]} */
  const changeIdx = [];
  ops.forEach((o, i) => {
    if (o.op !== ' ') changeIdx.push(i);
  });
  /** @type {[number, number][]} */
  const ranges = [];
  for (const i of changeIdx) {
    const lo = Math.max(0, i - context);
    const hi = Math.min(ops.length - 1, i + context);
    const last = ranges[ranges.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else ranges.push([lo, hi]);
  }
  let out = `--- a/${relPath}\n+++ b/${relPath}\n`;
  for (const [lo, hi] of ranges) {
    let oldStart = 1;
    let newStart = 1;
    for (let k = 0; k < lo; k += 1) {
      if (ops[k].op !== '+') oldStart += 1;
      if (ops[k].op !== '-') newStart += 1;
    }
    let oldLen = 0;
    let newLen = 0;
    let body = '';
    for (let k = lo; k <= hi; k += 1) {
      const o = ops[k];
      if (o.op !== '+') oldLen += 1;
      if (o.op !== '-') newLen += 1;
      body += emit(o.line, o.op);
    }
    const os = oldLen === 0 ? oldStart - 1 : oldStart;
    const ns = newLen === 0 ? newStart - 1 : newStart;
    out += `@@ -${os},${oldLen} +${ns},${newLen} @@\n${body}`;
  }
  return out;
}

/**
 * Apply a single-file unified diff to text IN MEMORY (validation only). Throws on any mismatch.
 * @param {string} oldText
 * @param {string} diff
 * @returns {string}
 */
export function applyUnifiedDiff(oldText, diff) {
  const lines = diff.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const src = toLineTokens(oldText);
  /** @type {string[]} */
  const result = [];
  let srcPos = 0;
  let i = 0;
  while (i < lines.length && !lines[i].startsWith('@@')) i += 1;
  while (i < lines.length) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[i]);
    if (!h) throw new Error(`invalid hunk header at line ${i + 1}`);
    const oldStart = Number(h[1]);
    const oldLen = h[2] === undefined ? 1 : Number(h[2]);
    const target = oldLen === 0 ? oldStart : oldStart - 1;
    if (target < srcPos) throw new Error('overlapping hunks');
    while (srcPos < target) result.push(src[srcPos++]);
    i += 1;
    while (i < lines.length && !lines[i].startsWith('@@')) {
      const l = lines[i];
      const noEol = lines[i + 1] === NO_EOL;
      const token = l.slice(1) + (noEol ? '' : '\n');
      if (l.startsWith(' ') || l.startsWith('-')) {
        if (src[srcPos] !== token) throw new Error(`context mismatch at source line ${srcPos + 1}`);
        if (l.startsWith(' ')) result.push(token);
        srcPos += 1;
      } else if (l.startsWith('+')) {
        result.push(token);
      } else if (l !== NO_EOL) {
        throw new Error(`invalid diff line ${i + 1}`);
      }
      i += noEol ? 2 : 1;
    }
  }
  while (srcPos < src.length) result.push(src[srcPos++]);
  return result.join('');
}

/**
 * @param {string} diff
 * @returns {{ added: number, removed: number }}
 */
export function diffStat(diff) {
  let added = 0;
  let removed = 0;
  let inHunk = false;
  for (const l of diff.split('\n')) {
    if (l.startsWith('@@')) inHunk = true;
    else if (inHunk && l.startsWith('+')) added += 1;
    else if (inHunk && l.startsWith('-')) removed += 1;
  }
  return { added, removed };
}
