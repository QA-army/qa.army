// Minimal glue for temporal/activities.ts previewRecording hook.
export type PreviewOutcome =
  | { kept: true; bytes: number; ms?: number }
  | { kept: false; reason: 'no-recording' | 'current' | 'failed' | string; detail?: string };

export function previewWords(runId: string, outcome: PreviewOutcome): string {
  return outcome.kept
    ? `run ${runId}: preview kept (${outcome.bytes} bytes)`
    : `run ${runId}: preview ${outcome.reason}${outcome.detail ? ` (${outcome.detail})` : ''}`;
}
