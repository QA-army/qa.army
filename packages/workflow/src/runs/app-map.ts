// Minimal glue for temporal/activities.ts placeOnAppMap hook.
export type AppMapOutcome =
  | { placed: true; screens: number; created: number; moves: number; detail?: string }
  | { placed: false; reason: 'no-app' | 'no-graph' | 'already' | 'conflict' | 'failed'; detail?: string };

export function appMapWords(runId: string, outcome: AppMapOutcome): string {
  return outcome.placed
    ? `run ${runId}: app map placed (${outcome.screens} screens, ${outcome.created} new)`
    : `run ${runId}: app map ${outcome.reason}${outcome.detail ? ` (${outcome.detail})` : ''}`;
}
