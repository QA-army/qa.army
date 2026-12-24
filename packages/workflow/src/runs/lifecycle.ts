// A run's lifecycle writes, for callers that hold nothing in memory between steps: the Temporal
// activities, which may each run on a different worker. Every read comes from the store, so the
// facts a run ends with are the ones its engine recorded, wherever that happened.
// LocalDispatcher keeps its own in-process copy of the same rules (dispatcher.ts).
import type { StepResult, TestOutput } from '@qa-army-platform/contracts';
import { type Confirmation, stampRun } from '../status/run-status.ts';
import type { PatchRunOptions, RunRecord, RunRecordPatch, Store } from '../store/store.ts';
import { EngineError, type RunPatch } from './engine.ts';

/** Every write from a run in progress is skipped once the run is cancelled, so a cancel sticks. */
export const UNLESS_CANCELLED: PatchRunOptions = { unlessStatus: ['cancelled'] };

export type RunError = NonNullable<RunRecord['error']>;

/**
 * How a run ended: a verdict from its engine, or an error that left no verdict. `confirmation` is set
 * when the first execution FAILED, and says how its one rerun ended.
 */
export type RunOutcome = (
  | { kind: 'verdict'; output: TestOutput; stepResults: StepResult[] }
  | { kind: 'error'; error: RunError }
) & { confirmation?: Confirmation };

/** Moves a queued run to running. False when it's gone, already started or cancelled. */
export async function markRunning(store: Store, teamId: string, id: string, now: Date): Promise<boolean> {
  const run = await store.getRun(teamId, id);
  if (!run || run.status !== 'queued') return false;
  return (await store.patchRun(teamId, id, { status: 'running', startedAt: now.toISOString(), stepResults: [] }, UNLESS_CANCELLED)) !== null;
}

/** Upserts one step's result by its index, so progress shows while the run is in flight. */
export async function saveStepResult(store: Store, teamId: string, id: string, step: StepResult): Promise<void> {
  const run = await store.getRun(teamId, id);
  if (!run || run.status === 'cancelled') return;
  const stepResults = [...(run.stepResults ?? []).filter((s) => s.stepIndex !== step.stepIndex), step].sort((a, b) => a.stepIndex - b.stepIndex);
  await store.patchRun(teamId, id, { stepResults }, UNLESS_CANCELLED);
}

/** EngineContext.record: merges `input` and `externalRef` key by key, and replaces the facts. */
export async function recordPatch(store: Store, teamId: string, id: string, patch: RunPatch): Promise<void> {
  const run = await store.getRun(teamId, id);
  if (!run || run.status === 'cancelled') return;
  const merged: RunRecordPatch = {};
  if (patch.input) merged.input = { ...run.input, ...patch.input };
  if (patch.externalRef) merged.externalRef = { ...run.externalRef, ...patch.externalRef };
  if (patch.facts) merged.evidenceFacts = structuredClone(patch.facts);
  await store.patchRun(teamId, id, merged, UNLESS_CANCELLED);
}

/**
 * Ends a run: its outcome, and its status stamped once from the facts in the store. A cancelled
 * run keeps its cancellation. Returns false when there was nothing to end.
 */
export async function finishRun(store: Store, teamId: string, id: string, outcome: RunOutcome, now: Date): Promise<boolean> {
  const run = await store.getRun(teamId, id);
  if (!run || run.status === 'cancelled' || run.status === 'completed' || run.status === 'failed') return false;
  const patch: RunRecordPatch =
    outcome.kind === 'verdict'
      ? { status: 'completed', output: outcome.output, stepResults: outcome.stepResults }
      : { status: 'failed', error: outcome.error };
  const statusStamp = stampRun({ status: patch.status!, output: patch.output ?? null }, run.evidenceFacts ?? null, outcome.confirmation);
  const startedAt = run.startedAt ? Date.parse(run.startedAt) : now.getTime();
  const done = await store.patchRun(
    teamId,
    id,
    { ...patch, statusStamp, completedAt: now.toISOString(), durationMs: Math.max(0, now.getTime() - startedAt) },
    UNLESS_CANCELLED,
  );
  return done !== null;
}

export function runError(error: unknown): RunError {
  if (error instanceof EngineError) {
    return { code: error.code, message: error.message, stage: error.stage, retryable: error.retryable };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { code: 'ENGINE_ERROR', message, stage: 'execute', retryable: false };
}
