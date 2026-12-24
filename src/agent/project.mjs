// @ts-check
/**
 * What the agent knows about a project between sessions:
 *  - TANTULAR.md in the workspace: the operator's notes for the agent. A repository can come from anyone,
 *    so its text is used only after the operator approved exactly this content;
 *  - approvals: the hash of the approved notes and the approved test command, per project. They are read
 *    from and written to the session directory only; bin/tantular carries them to the next session.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sha256 } from '../audit/evidence.mjs';
import { PolicyError } from '../core/errors.mjs';

export const NOTES_FILE = 'TANTULAR.md';
export const NOTES_MAX_BYTES = 8000;

/** @param {string} rel */
export const isNotes = (rel) => rel.toLowerCase() === NOTES_FILE.toLowerCase();

/** The line that names the tests, for example: Test command: `node --test` @param {string} text @returns {string|null} */
export const testCommandIn = (text) => /^[ \t]*(?:[-*][ \t]*)?(?:\*\*)?test command:?(?:\*\*)?:?[ \t]*`([^`\n]{1,500})`/im.exec(text)?.[1].trim() || null;

/** @param {import('../workspace/containment.mjs').Workspace} ws @returns {{ text: string, sha: string } | { problem: string } | null} */
export function readNotes(ws) {
  try {
    const r = ws.readText(NOTES_FILE, { limit: NOTES_MAX_BYTES + 1 });
    if (r.totalBytes > NOTES_MAX_BYTES) return { problem: `${NOTES_FILE} is larger than ${NOTES_MAX_BYTES} bytes, so it is not used` };
    return r.text.trim() ? { text: r.text, sha: sha256(r.text) } : null;
  } catch (e) {
    if (e instanceof PolicyError) return e.rule === 'path-not-found' ? null : { problem: `${NOTES_FILE} is not used (${e.rule})` };
    throw e;
  }
}

export class ProjectApprovals {
  /** @param {string} dir session directory @param {string} root workspace */
  constructor(dir, root) {
    this.file = path.join(dir, 'approvals.json');
    this.root = root;
    /** @type {Record<string, { notes?: string, test?: string, refused_test?: string }>} */
    this.projects = {};
    const before = path.join(dir, 'approvals-in.json');
    if (existsSync(before)) {
      try {
        const j = JSON.parse(readFileSync(before, 'utf8'));
        for (const [k, p] of Object.entries(j.projects ?? {})) {
          const str = (/** @type {unknown} */ x) => (typeof x === 'string' && x.length <= 2000 ? x : undefined);
          this.projects[k] = { notes: str(/** @type {any} */ (p).notes), test: str(/** @type {any} */ (p).test), refused_test: str(/** @type {any} */ (p).refused_test) };
        }
      } catch {
        this.projects = {}; // unreadable: ask again
      }
    }
  }

  get mine() {
    return Object.hasOwn(this.projects, this.root) ? this.projects[this.root] : {};
  }

  /** @param {{ notes?: string, test?: string|undefined, refused_test?: string|undefined }} change */
  set(change) {
    this.projects = { ...this.projects, [this.root]: { ...this.mine, ...change } };
    writeFileSync(this.file, `${JSON.stringify({ projects: this.projects }, null, 1)}\n`, { mode: 0o600 });
  }
}
