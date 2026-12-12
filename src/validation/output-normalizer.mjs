// @ts-check
/**
 * Content-channel normalisation. Never applied to tool arguments. Every transform is reported so it
 * can be recorded in evidence.
 * @param {string} text
 * @param {{ stripFences?: boolean }} [opts]
 * @returns {{ text: string, transforms: string[] }}
 */
export function normalizeContent(text, opts = {}) {
  /** @type {string[]} */
  const transforms = [];
  let out = typeof text === 'string' ? text : '';
  const trimmed = out.trim();
  if (trimmed !== out) transforms.push('trim-whitespace');
  out = trimmed;
  if (opts.stripFences) {
    const m = /^```[A-Za-z0-9_+-]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/.exec(out);
    if (m) {
      out = m[1];
      transforms.push('strip-code-fence');
    }
  }
  return { text: out, transforms };
}
