// @ts-check
/**
 * Coding-task plan schema and task-level verification of model-produced plans.
 */
import { validate } from '../validation/schema-lite.mjs';
import { normalizeContent } from '../validation/output-normalizer.mjs';
import { normalizeRelPath } from '../workspace/containment.mjs';

export const PLAN_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'steps'],
  properties: {
    summary: { type: 'string', minLength: 1, maxLength: 2000 },
    steps: {
      type: 'array',
      minItems: 1,
      maxItems: 30,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'description'],
        properties: {
          id: { type: 'integer', minimum: 1, maximum: 30 },
          description: { type: 'string', minLength: 1, maxLength: 2000 },
          files: { type: 'array', maxItems: 30, items: { type: 'string', minLength: 1, maxLength: 1024 } },
          risk: { type: 'string', enum: ['low', 'medium', 'high'] },
        },
      },
    },
    risks: { type: 'array', maxItems: 30, items: { type: 'string', minLength: 1, maxLength: 1000 } },
    tests: { type: 'array', maxItems: 30, items: { type: 'string', minLength: 1, maxLength: 1000 } },
  },
});

/**
 * Parse and verify a plan. File references must be syntactically valid workspace-relative paths
 * (existence is not required: plans may create files).
 * @param {string} text
 * @returns {{ ok: true, plan: any } | { ok: false, errors: string[] }}
 */
export function parsePlan(text) {
  const { text: body } = normalizeContent(text, { stripFences: true });
  let plan;
  try {
    plan = JSON.parse(body);
  } catch {
    return { ok: false, errors: ['plan is not valid JSON'] };
  }
  const errors = validate(PLAN_SCHEMA, plan);
  if (errors.length) return { ok: false, errors };
  const ids = plan.steps.map((/** @type {any} */ s) => s.id);
  if (new Set(ids).size !== ids.length) return { ok: false, errors: ['step ids must be unique'] };
  for (const s of plan.steps) {
    for (const f of s.files ?? []) {
      try {
        normalizeRelPath(f);
      } catch (e) {
        return { ok: false, errors: [`step ${s.id}: invalid file path ${JSON.stringify(f)} (${/** @type {any} */ (e).rule})`] };
      }
    }
  }
  return { ok: true, plan };
}
