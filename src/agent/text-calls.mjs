// @ts-check
/**
 * Some servers return a model's tool calls as text instead of structured calls, for example when
 * Qwen3-Coder leaves out the opening tag its server looks for. This reads two such formats:
 *   <function=NAME> <parameter=KEY> VALUE </parameter> </function>      and
 *   <tool_call> {"name": ..., "arguments": {...}} </tool_call>
 * Only calls that end the reply count, so an answer that merely quotes the format stays an answer.
 * The result is ordinary untrusted input: it passes the same validation, authorization and operator
 * approval as a structured call.
 */

/** @param {string} raw @param {any} schema the parameter's schema: text values become what it asks for */
function typed(raw, schema) {
  if (schema?.type === 'integer' && /^\s*-?\d+\s*$/.test(raw)) return Number(raw);
  if (schema?.type === 'boolean' && /^\s*(true|false)\s*$/i.test(raw)) return /true/i.test(raw);
  return raw;
}

/**
 * @param {string} content
 * @param {import('../providers/provider.mjs').ToolSpec[]} tools
 * @returns {{ content: string, calls: { name: string, argumentsRaw: string }[] } | null}
 */
export function parseTextCalls(content, tools) {
  const start = /^[ \t]*(?:<tool_call>\s*(?:<function=|\{)|<function=\w+>)/m.exec(content);
  if (!start) return null;
  const tail = content.slice(start.index);
  const call = /\s*(?:<tool_call>\s*)?(?:<function=(\w+)>([\s\S]*?)<\/function>(?:\s*<\/tool_call>)?|(\{[\s\S]*?\})\s*<\/tool_call>)\s*(?=(?:<tool_call>|<function=)|$)/y;
  /** @type {{ name: string, argumentsRaw: string }[]} */
  const calls = [];
  while (call.lastIndex < tail.length) {
    const m = call.exec(tail);
    if (!m) return null;
    if (m[3] !== undefined) {
      try {
        const j = JSON.parse(m[3]);
        calls.push({ name: String(j.name ?? ''), argumentsRaw: typeof j.arguments === 'string' ? j.arguments : JSON.stringify(j.arguments ?? {}) });
      } catch {
        return null;
      }
      continue;
    }
    const properties = /** @type {any} */ (tools.find((t) => t.name === m[1])?.parameters)?.properties ?? {};
    /** @type {[string, unknown][]} */
    const args = [];
    const param = /\s*<parameter=(\w+)>\n?([\s\S]*?)\n?<\/parameter>\s*(?=<parameter=|$)/y;
    while (param.lastIndex < m[2].length) {
      if (!m[2].slice(param.lastIndex).trim()) break;
      const p = param.exec(m[2]);
      if (!p) return null;
      args.push([p[1], typed(p[2], properties[p[1]])]);
    }
    calls.push({ name: m[1], argumentsRaw: JSON.stringify(Object.fromEntries(args)) });
  }
  return { content: content.slice(0, start.index).trim(), calls };
}

/**
 * Wrap a provider so that text calls arrive as structured ones.
 * @template {import('../providers/provider.mjs').Provider} P
 * @param {P} provider @returns {P}
 */
export function withTextCalls(provider) {
  const chat = provider.chat.bind(provider);
  let n = 0;
  provider.chat = async (req, opts) => {
    const r = await chat(req, opts);
    if (r.toolCalls.length || r.finishReason !== 'stop' || !req.tools?.length) return r;
    const parsed = parseTextCalls(r.content, req.tools);
    if (!parsed) return r;
    r.content = parsed.content;
    r.toolCalls = parsed.calls.map((c) => ({ id: `text_${(n += 1)}`, ...c }));
    r.finishReason = 'tool_calls';
    return r;
  };
  return provider;
}
