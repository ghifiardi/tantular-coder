// @ts-check
import os from 'node:os';

export const TANTULAR_CODER_VERSION = '0.2.0-alpha.1';

/**
 * Build the run manifest (everything needed to reproduce or audit a run).
 * Paths are recorded only as names, never as absolute local paths.
 * @param {{ runId: string, mode: string, provider: object, budgets: object, policyHash: string,
 *           consent: object[], permissionModel: boolean, outcome?: object, telemetry?: object, workspaceName: string,
 *           deterministic?: boolean, confinement?: { mode: string, source: string } }} p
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
    workspace_name: p.workspaceName,
    provider: p.provider,
    budgets: p.budgets,
    policy_sha256: p.policyHash,
    consent: p.consent,
    outcome: p.outcome ?? null,
    telemetry: p.telemetry ?? null,
  };
}
