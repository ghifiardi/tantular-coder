// @ts-check
import os from 'node:os';

export const TANTULAR_CODER_VERSION = '0.1.0-phase1a';

/**
 * Build the run manifest (everything needed to reproduce or audit a run).
 * Paths are recorded only as names, never as absolute local paths.
 * @param {{ runId: string, mode: string, provider: object, budgets: object, policyHash: string,
 *           consent: object[], permissionModel: boolean, outcome?: object, telemetry?: object, workspaceName: string,
 *           deterministic?: boolean }} p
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
    workspace_name: p.workspaceName,
    provider: p.provider,
    budgets: p.budgets,
    policy_sha256: p.policyHash,
    consent: p.consent,
    outcome: p.outcome ?? null,
    telemetry: p.telemetry ?? null,
  };
}
