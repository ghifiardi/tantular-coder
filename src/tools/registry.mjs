// @ts-check
/**
 * Tool registry of the read-only commands. None of these tools writes the workspace, spawns processes
 * or uses the network. (The interactive agent adds its approval-gated edit tools in src/agent/.)
 *
 * @typedef {{ workspace: import('../workspace/containment.mjs').Workspace, policy: any,
 *             budget: import('../core/budgets.mjs').BudgetTracker, evidence: import('../audit/evidence.mjs').EvidenceLog,
 *             proposals: any[] }} ToolContext
 * @typedef {{ name: string, capability: 'read'|'propose'|'write'|'execute', description: string, schema: any,
 *             requiresConsent?: string,
 *             authorize: (args: any, ctx: ToolContext) => any,
 *             run: (prepared: any, ctx: ToolContext) => { text: string, data?: Record<string, unknown> } }} Tool
 */
import { assertSupportedSchema } from '../validation/schema-lite.mjs';
import { repoSummary, listFiles, readFile } from './read-tools.mjs';
import { searchCode } from './search-code.mjs';
import { proposePatch } from './propose-patch.mjs';

/** @returns {Map<string, Tool>} */
export function createToolRegistry() {
  const tools = [repoSummary, listFiles, readFile, searchCode, proposePatch];
  /** @type {Map<string, Tool>} */
  const map = new Map();
  for (const t of tools) {
    assertSupportedSchema(t.schema);
    map.set(t.name, Object.freeze(t));
  }
  return map;
}

/**
 * Tool specs offered to the model for a mode (sorted for deterministic requests).
 * @param {Map<string, Tool>} registry
 * @param {Set<string>} allowed
 * @returns {import('../providers/provider.mjs').ToolSpec[]}
 */
export function toolSpecs(registry, allowed) {
  return [...allowed]
    .sort()
    .map((name) => registry.get(name))
    .filter((t) => t !== undefined)
    .map((t) => ({ name: t.name, description: t.description, parameters: t.schema }));
}
