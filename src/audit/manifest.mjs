// @ts-check
import os from 'node:os';

export const TANTULAR_CODER_VERSION = '0.3.0-alpha.3';

/**
 * The manifest's `evidence_location` record (Phase 1B H02), shared by every manifest writer (model
 * commands and `search`) so the scope, count and caller attribution are identical. As reported by
 * the caller (the CLI checks the location before any provider work). 'scoped': checks outside the
 * permission-model grants were out of scope and are listed; they are not claimed as passed. No paths
 * are recorded.
 * @param {{ verification: string, out_of_scope: string[], unverified_ancestors: number }|null|undefined} loc
 */
export function evidenceLocationRecord(loc) {
  return loc
    ? { verification: loc.verification, out_of_scope: loc.out_of_scope, unverified_ancestors: loc.unverified_ancestors, declared_by: 'caller' }
    : { verification: 'not-asserted', out_of_scope: [], unverified_ancestors: 0, declared_by: null };
}

/**
 * Build the run manifest (everything needed to reproduce or audit a run).
 * Paths are recorded only as names, never as absolute local paths.
 * @param {{ runId: string, mode: string, provider: object, budgets: object, policyHash: string,
 *           consent: object[], permissionModel: boolean, outcome?: object, telemetry?: object, workspaceName: string,
 *           deterministic?: boolean, confinement?: { mode: string, source: string },
 *           evidenceLocation?: { verification: string, out_of_scope: string[], unverified_ancestors: number } }} p
 */
export function buildManifest(p) {
  return {
    schema: 'tantular-coder.run-manifest/1',
    tantular_coder_version: TANTULAR_CODER_VERSION,
    run_id: p.runId,
    mode: p.mode,
    runtime: p.deterministic
      ? { node: 'deterministic', platform: 'deterministic', arch: 'deterministic' }
      : { node: process.version, platform: process.platform, arch: process.arch, os_release: os.release() },
    permission_model_active: p.permissionModel,
    // A caller DECLARATION (Phase 1B H01), recorded as supplied and not verified by the engine. The CLI
    // enforces the default and always declares; a direct engine caller may omit it ("not-asserted") or
    // supply any value. security_exception=false only means no exception was declared: it does not prove
    // confinement. Compare permission_model_active, which reports what the caller passed as well.
    execution_confinement: p.confinement
      ? { mode: p.confinement.mode, source: p.confinement.source, security_exception: p.confinement.mode === 'unconfined-exception', declared_by: 'caller', verified_by_engine: false }
      : { mode: 'not-asserted', source: 'no confinement declaration was supplied by the caller', security_exception: false, declared_by: null, verified_by_engine: false },
    evidence_location: evidenceLocationRecord(p.evidenceLocation),
    workspace_name: p.workspaceName,
    provider: p.provider,
    budgets: p.budgets,
    policy_sha256: p.policyHash,
    consent: p.consent,
    outcome: p.outcome ?? null,
    // H06: the sealed chain binds the manifest digest, so in a deterministic run (the offline
    // benchmark) the wall-clock duration measured by the engine is recorded as null, as the runtime
    // fields above are; otherwise the chain head would vary between identical runs.
    telemetry: p.telemetry && p.deterministic ? { .../** @type {Record<string, unknown>} */ (p.telemetry), wall_ms: null } : p.telemetry ?? null,
  };
}
