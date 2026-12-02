// Minimal glue for temporal/activities.ts keepScreengraph hook.
export type ScreengraphOutcome =
  | { kept: true; screens: number; moves: number }
  | { kept: false; reason: 'no-reads' | 'current' | 'failed' | string; detail?: string };

export function screengraphWords(runId: string, outcome: ScreengraphOutcome): string {
  return outcome.kept
    ? `run ${runId}: screengraph kept (${outcome.screens} screens, ${outcome.moves} moves)`
    : `run ${runId}: screengraph ${outcome.reason}${outcome.detail ? ` (${outcome.detail})` : ''}`;
}
