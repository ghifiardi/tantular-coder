// @ts-check
/**
 * Export a Tantular Coder run summary in a shape compatible with the Software Factory session
 * record schema v1 (metrics only; no transcript, no repository content). Research hook for the
 * long-term "Tantular Coder as factory engine" objective; not used by the factory today.
 * @param {{ runId: string, mode: string, outcome: { status: string }, usage: { steps: number, tool_calls: number, policy_denials: number },
 *           telemetry: { wall_ms: number|null }, provider: { kind: string, model: string } , startedAt: string, recordedAt: string, toolsUsed: Record<string, number>, toolErrors: number }} run
 */
export function toFactorySessionRecord(run) {
  return {
    schema: 1,
    session_id: run.runId,
    workflow: `tantular-coder:${run.mode}`,
    repo: null,
    issue: null,
    pr_url: null,
    branch: null,
    conclusion: run.outcome.status === 'completed' ? 'success' : 'failure',
    policy_violations: [],
    model: run.provider.model,
    provider: `tantular-coder/${run.provider.kind}`,
    run_url: null,
    started_at: run.startedAt,
    recorded_at: run.recordedAt,
    metrics: {
      cost_usd: null,
      num_turns: run.usage.steps,
      duration_ms: run.telemetry.wall_ms,
      tool_calls: run.usage.tool_calls,
      tool_errors: run.toolErrors,
      is_error: run.outcome.status !== 'completed',
      tools_used: run.toolsUsed,
      permission_denials: run.usage.policy_denials,
    },
    diff_stat: '',
    transcript: [],
  };
}
