// Minimal glue for temporal/activities.ts keepDeviceLogs hook.
export type DeviceLogsOutcome =
  | { kept: true; lines: number }
  | { kept: false; reason: 'no-session' | 'current' | 'failed' | string; detail?: string };

export function deviceLogsWords(runId: string, outcome: DeviceLogsOutcome): string {
  return outcome.kept
    ? `run ${runId}: device logs kept (${outcome.lines} lines)`
    : `run ${runId}: device logs ${outcome.reason}${outcome.detail ? ` (${outcome.detail})` : ''}`;
}
