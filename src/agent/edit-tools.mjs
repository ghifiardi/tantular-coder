// @ts-check
/**
 * The interactive agent's edit tools. They are the only code that writes to a workspace, and they are
 * not in the registry of the read-only commands.
 *
 * Controls:
 *  - a change is planned in memory and shown to the operator as a diff; approval is bound to the exact
 *    path, original content and new content, is used once, and is checked in authorize(), so a call
 *    that skipped the question is denied;
 *  - every path goes through Workspace (containment, secret denylist, .gitignore, no symbolic links);
 *  - the file is re-read immediately before writing, and replaced by an atomic rename;
 *  - every applied change can be undone, unless the file has changed since.
 * Residual risk: as for reads, a hostile local process can still race these checks.
 */
import { randomBytes } from 'node:crypto';
import { openSync, writeSync, fchmodSync, closeSync, lstatSync, mkdirSync, renameSync, unlinkSync, constants as FS } from 'node:fs';
import path from 'node:path';
import { PolicyError, TantularError } from '../core/errors.mjs';
import { sha256, canonicalJson } from '../audit/evidence.mjs';
import { normalizeRelPath, MAX_FILE_BYTES } from '../workspace/containment.mjs';
import { deniedPathRule } from '../security/redaction/path-denylist.mjs';
import { createUnifiedDiff, diffStat } from '../patch/unified-diff.mjs';
import { sensitivePathFlags } from '../patch/sensitive-paths.mjs';

/** Files that other tools execute or load automatically: always asked about, even in auto mode. */
const AUTORUN = /(^|\/)(\.vscode|\.idea|\.husky|\.devcontainer|\.envrc|\.tool-versions|\.mise\.toml|\.zed|\.windsurf|tantular\.md)(\/|$)/i;
const REDACTION_MARK = /\[REDACTED:[a-z0-9_-]+\]/gi;

/** @typedef {{ kind: 'edit'|'create'|'move'|'delete', rel: string, to?: string, id?: string, mode?: number, before: string|null, after: string, key: string, diff: string, added: number, removed: number, flags: string[] }} Change */

/** @param {string} rel */
export function reviewFlags(rel) {
  const flags = sensitivePathFlags(rel);
  if (AUTORUN.test(rel)) flags.push('auto-run-config');
  return flags;
}

/** @param {'edit'|'create'} kind @param {string} rel @param {string|null} before @param {string} after @returns {Change} */
function change(kind, rel, before, after) {
  if (before === after) throw new TantularError('EDIT_INVALID', 'the edit changes nothing');
  if (Buffer.byteLength(after, 'utf8') > MAX_FILE_BYTES) throw new PolicyError('file-too-large', `the result is larger than ${MAX_FILE_BYTES} bytes`);
  if (after.includes('\0')) throw new TantularError('EDIT_INVALID', 'binary content is not written');
  // The model sees secrets as [REDACTED:...]; writing that marker back would destroy the real value.
  const marks = (/** @type {string} */ s) => (s.match(REDACTION_MARK) ?? []).length;
  if (marks(after) > marks(before ?? '')) throw new TantularError('EDIT_INVALID', 'the new text contains a [REDACTED:...] marker; leave redacted lines out of the edit');
  const key = sha256(canonicalJson({ kind, rel, before: before === null ? null : sha256(before), after: sha256(after) }));
  const diff = createUnifiedDiff(rel, before ?? '', after);
  return { kind, rel, before, after, key, diff, ...diffStat(diff), flags: reviewFlags(rel) };
}

/** @param {any} ctx @param {string} rel */
function currentText(ctx, rel) {
  const r = ctx.workspace.readText(rel, { limit: MAX_FILE_BYTES + 1 });
  if (r.text.includes('\uFFFD')) throw new TantularError('EDIT_INVALID', `${r.rel} is not plain UTF-8 text`);
  return r;
}

/** Identity of a file on disk, content changes included. @param {string} abs */
function fileId(abs) {
  const st = lstatSync(abs, { bigint: true });
  return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}`;
}

/**
 * Plan a call without writing anything.
 * @param {string} name @param {any} args @param {any} ctx @returns {Change}
 */
export function planChange(name, args, ctx) {
  if (name === 'edit_file') {
    const { rel, text } = currentText(ctx, args.path);
    const first = text.indexOf(args.find);
    if (first === -1) throw new TantularError('EDIT_INVALID', `the find text is not in ${rel}; read the file and copy it exactly`);
    if (text.indexOf(args.find, first + 1) !== -1) throw new TantularError('EDIT_INVALID', `the find text occurs more than once in ${rel}; include more surrounding lines`);
    return change('edit', rel, text, text.slice(0, first) + args.replace + text.slice(first + args.find.length));
  }
  if (name === 'delete_file') {
    // Text only, and read in full: this is what /undo restores.
    const { rel, text } = currentText(ctx, args.path);
    const { abs } = ctx.workspace.resolve(rel, { expect: 'file' });
    const diff = createUnifiedDiff(rel, text, '');
    return { kind: 'delete', rel, before: text, after: '', mode: lstatSync(abs).mode & 0o777, key: sha256(canonicalJson({ kind: 'delete', rel, before: sha256(text) })), diff, ...diffStat(diff), flags: reviewFlags(rel) };
  }
  if (name === 'move_file') {
    const from = ctx.workspace.resolve(args.from, { expect: 'file' });
    const to = normalizeRelPath(args.to);
    if (!to) throw new PolicyError('path-type', 'a new file path is required');
    checkNewPath(ctx.workspace, to);
    const id = fileId(from.abs);
    return { kind: 'move', rel: from.rel, to, id, before: null, after: '', key: sha256(canonicalJson({ kind: 'move', rel: from.rel, to, id })), diff: '', added: 0, removed: 0, flags: [...new Set([...reviewFlags(from.rel), ...reviewFlags(to)])] };
  }
  const rel = normalizeRelPath(args.path);
  if (!rel) throw new PolicyError('path-type', 'a file path is required');
  checkNewPath(ctx.workspace, rel);
  return change('create', rel, null, args.content);
}

/**
 * A new file may be created only below real, visible directories of the workspace.
 * @param {import('../workspace/containment.mjs').Workspace} ws @param {string} rel
 */
function checkNewPath(ws, rel) {
  const parts = rel.split('/');
  for (let i = 1; i <= parts.length; i += 1) {
    const p = parts.slice(0, i).join('/');
    const denied = deniedPathRule(p);
    if (denied) throw new PolicyError(denied, 'path is on the secret/sensitive denylist', { path: rel });
    if (!ws.isVisible(p, i < parts.length)) throw new PolicyError('gitignored', 'path is excluded by .gitignore', { path: rel });
  }
  for (let i = 1; i < parts.length; i += 1) {
    try {
      ws.resolve(parts.slice(0, i).join('/'), { expect: 'dir' });
    } catch (e) {
      if (e instanceof PolicyError && e.rule === 'path-not-found') break;
      throw e;
    }
  }
  let exists = true;
  try {
    lstatSync(path.join(ws.root, rel));
  } catch (e) {
    const code = /** @type {any} */ (e)?.code;
    if (code !== 'ENOENT') throw new PolicyError('path-not-found', `cannot create ${rel} (${code ?? 'error'})`);
    exists = false;
  }
  if (exists) throw new TantularError('EDIT_INVALID', `${rel} already exists; use edit_file`);
}

/** @param {string} abs @param {string} text @param {number} mode */
function writeNew(abs, text, mode) {
  // O_SYNC: on the disk before the file replaces another. Node.js 22.24.0 refuses fsync under its permission model.
  const fd = openSync(abs, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL | FS.O_NOFOLLOW | FS.O_SYNC, mode);
  try {
    const buf = Buffer.from(text, 'utf8');
    for (let off = 0; off < buf.length; ) off += writeSync(fd, buf, off);
  } catch (e) {
    unlinkSync(abs);
    throw e;
  } finally {
    closeSync(fd);
  }
}

/** Replace an existing file whose content must still be `expected`. @param {any} ctx @param {string} rel @param {string} expected @param {string} text */
function replaceFile(ctx, rel, expected, text) {
  const target = ctx.workspace.resolve(rel, { expect: 'file' });
  if (currentText(ctx, rel).text !== expected) throw new TantularError('EDIT_CONFLICT', `${rel} changed on disk; read it again`);
  const tmp = path.join(path.dirname(target.abs), `.tantular-${randomBytes(8).toString('hex')}.tmp`);
  const mode = lstatSync(target.abs).mode & 0o777;
  writeNew(tmp, text, mode);
  try {
    const fd = openSync(tmp, FS.O_RDONLY | FS.O_NOFOLLOW);
    try {
      fchmodSync(fd, mode); // the umask may have removed bits, e.g. group write
    } catch {
      /* not permitted under some permission models: the file keeps the umask-limited mode */
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, target.abs);
  } catch (e) {
    unlinkSync(tmp);
    throw e;
  }
}

/** Check a new path and create its directories. @param {any} ctx @param {string} rel */
function makeParents(ctx, rel) {
  checkNewPath(ctx.workspace, rel);
  const parts = rel.split('/');
  // One level at a time, re-checking each: a directory swapped for a link is refused.
  for (let i = 1; i < parts.length; i += 1) {
    const dir = parts.slice(0, i).join('/');
    try {
      mkdirSync(path.join(ctx.workspace.root, dir));
    } catch (e) {
      if (/** @type {any} */ (e)?.code !== 'EEXIST') throw e;
    }
    ctx.workspace.resolve(dir, { expect: 'dir' });
  }
}

/** Move a file that must still be the one with this identity. @param {any} ctx @param {string} from @param {string} to @param {string|undefined} id */
function moveFile(ctx, from, to, id) {
  makeParents(ctx, to);
  const { abs } = ctx.workspace.resolve(from, { expect: 'file' });
  if (fileId(abs) !== id) throw new TantularError('EDIT_CONFLICT', `${from} changed on disk; not moved`);
  renameSync(abs, path.join(ctx.workspace.root, to));
}

/** @param {any} ctx @param {Change} c */
export function applyChange(ctx, c) {
  if (c.kind === 'move') return moveFile(ctx, c.rel, /** @type {string} */ (c.to), c.id);
  if (c.kind === 'delete') {
    const { abs } = ctx.workspace.resolve(c.rel, { expect: 'file' });
    if (currentText(ctx, c.rel).text !== c.before) throw new TantularError('EDIT_CONFLICT', `${c.rel} changed on disk; not deleted`);
    return unlinkSync(abs);
  }
  if (c.kind === 'edit') replaceFile(ctx, c.rel, /** @type {string} */ (c.before), c.after);
  else {
    makeParents(ctx, c.rel);
    writeNew(path.join(ctx.workspace.root, c.rel), c.after, 0o644);
  }
}

/** Undo one applied change; refuses if the file is no longer what the agent wrote. @param {any} ctx @param {Change} c */
export function undoChange(ctx, c) {
  if (c.kind === 'move') return moveFile(ctx, /** @type {string} */ (c.to), c.rel, c.id);
  if (c.kind === 'delete') {
    makeParents(ctx, c.rel);
    return writeNew(path.join(ctx.workspace.root, c.rel), /** @type {string} */ (c.before), c.mode ?? 0o644);
  }
  if (c.kind === 'edit') return replaceFile(ctx, c.rel, c.after, /** @type {string} */ (c.before));
  const target = ctx.workspace.resolve(c.rel, { expect: 'file' });
  if (currentText(ctx, c.rel).text !== c.after) throw new TantularError('EDIT_CONFLICT', `${c.rel} changed since the agent created it; not deleted`);
  unlinkSync(target.abs);
}

/** @param {string} name @param {string} description @param {any} schema @returns {import('../tools/registry.mjs').Tool} */
const editTool = (name, description, schema) => ({
  name,
  capability: 'write',
  description,
  schema,
  authorize: (args, /** @type {any} */ ctx) => {
    const c = planChange(name, args, ctx);
    if (!ctx.approvals?.delete(c.key)) throw new PolicyError('approval-required', 'the operator has not approved this exact change');
    return c;
  },
  run: (/** @type {Change} */ c, /** @type {any} */ ctx) => {
    applyChange(ctx, c);
    ctx.changes.push(c);
    if (c.kind === 'move') return { text: `moved ${c.rel} to ${c.to}. Other files that refer to it are not updated by this.`, data: { path: c.rel, applied: true } };
    if (c.kind === 'delete') return { text: `deleted ${c.rel}`, data: { path: c.rel, applied: true } };
    return { text: `${c.kind === 'create' ? 'created' : 'edited'} ${c.rel} (+${c.added} -${c.removed}). The file now contains exactly this change; no need to check it.`, data: { path: c.rel, added: c.added, removed: c.removed, sha256: sha256(c.after), applied: true } };
  },
});

const PATH = { type: 'string', minLength: 1, maxLength: 1024, description: 'File path relative to the workspace root.' };

export const EDIT_TOOLS = [
  editTool('edit_file', 'Change one existing text file by replacing an exact snippet. The find text must occur exactly once; copy it exactly from read_file, including indentation. The operator approves every change.', {
    type: 'object',
    additionalProperties: false,
    required: ['path', 'find', 'replace'],
    properties: { path: PATH, find: { type: 'string', minLength: 1, maxLength: 20000 }, replace: { type: 'string', maxLength: 20000 } },
  }),
  editTool('create_file', 'Create one new text file with the given content. Missing directories are created. Fails if the file exists. The operator approves every change.', {
    type: 'object',
    additionalProperties: false,
    required: ['path', 'content'],
    properties: { path: PATH, content: { type: 'string', maxLength: 20000 } },
  }),
  editTool('move_file', 'Move or rename one file. Missing directories are created. Fails if the new path exists. The operator approves every change.', {
    type: 'object',
    additionalProperties: false,
    required: ['from', 'to'],
    properties: { from: PATH, to: { ...PATH, description: 'New file path relative to the workspace root.' } },
  }),
  editTool('delete_file', 'Delete one text file. The operator approves every change.', {
    type: 'object',
    additionalProperties: false,
    required: ['path'],
    properties: { path: PATH },
  }),
];
export const EDIT_TOOL_NAMES = new Set(EDIT_TOOLS.map((t) => t.name));
