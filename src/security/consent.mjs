// @ts-check
/**
 * Explicit user consent and human approval boundaries.
 * PROTECTED PATH: changes require human review.
 *
 * Consent is granted only by the human operator (CLI flags or trusted configuration), never by
 * model output or repository content. Grants are narrow (kind + exact scope) and recorded in evidence.
 *
 * Human approval boundaries (Phase 1A):
 *  - remote / unverified inference requires 'remote-inference' consent for the exact endpoint+model;
 *  - retaining reasoning text in evidence requires 'retain-reasoning' consent;
 *  - patch application is NEVER performed by Tantular Coder (no consent can enable it).
 */
import { ConsentError } from '../core/errors.mjs';

/** @typedef {{ kind: 'remote-inference'|'retain-reasoning', scope: Record<string, string>, source: string, grantedAt: string }} Grant */

export class ConsentLedger {
  /** @param {{ nowIso(): string }} clock */
  constructor(clock) {
    this.clock = clock;
    /** @type {Grant[]} */
    this.grants = [];
  }

  /**
   * @param {Grant['kind']} kind
   * @param {Record<string, string>} scope
   * @param {string} source e.g. "cli:--allow-remote-inference"
   */
  grant(kind, scope, source) {
    if (!source.startsWith('cli:') && !source.startsWith('config:') && !source.startsWith('test:')) {
      throw new ConsentError('consent may only be granted by the operator (cli/config)', { source });
    }
    const g = { kind, scope: { ...scope }, source, grantedAt: this.clock.nowIso() };
    this.grants.push(g);
    return g;
  }

  /**
   * @param {Grant['kind']} kind
   * @param {Record<string, string>} scope every key must match exactly
   */
  has(kind, scope) {
    return this.grants.some((g) => g.kind === kind && Object.entries(scope).every(([k, v]) => g.scope[k] === v));
  }

  /**
   * Enforce consent for non-local inference BEFORE any request is sent.
   * @param {import('../providers/provider.mjs').ProviderDescriptor} d
   */
  requireInferenceAuthorized(d) {
    if (d.locality === 'local') return { required: false };
    if (this.has('remote-inference', { endpointHost: d.endpointHost, model: d.model })) return { required: true, granted: true };
    throw new ConsentError(
      `inference via ${d.kind} at ${d.endpointHost} with model ${d.model} is ${d.locality} (${d.localityReason}); ` +
        'repository content would leave this machine. Re-run with --allow-remote-inference to authorize this endpoint and model.',
      { locality: d.locality, endpointHost: d.endpointHost, model: d.model },
    );
  }

  toJSON() {
    return this.grants;
  }
}

/** Patch application is outside Tantular Coder's capabilities by design. */
export const PATCH_APPLICATION_NOTICE =
  'Patch proposals are NOT applied. Review each proposal and apply it yourself (for example with `git apply --check` then `git apply`) only after human review.';
