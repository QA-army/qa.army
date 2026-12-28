// Durable group/project batch fan-out workflow (ADR-003 / ADR-005 / ADR-007).
// Executes 1..50 child testRunWorkflow runs bounded strictly by `maxConcurrentRuns`
// (clamped to [1, 50]) and propagates parent cancellation cleanly to in-flight children.
import {
  CancellationScope,
  isCancellation,
  ParentClosePolicy,
  startChild,
  WorkflowIdReusePolicy,
} from '@temporalio/workflow';
import { CONTROL_QUEUE, SOLDIER_QUEUE, type TestRunInput, WORKFLOW_TYPE, dedicatedSoldierQueue } from './shared.ts';
import type { testRunWorkflow } from './workflows.ts';

export const MAX_BATCH_PARALLELISM = 50;

export interface GroupBatchInput {
  readonly batchId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly dedicatedSoldier?: boolean;
  readonly maxConcurrentRuns: number;
  readonly intentConfig?: Readonly<Record<string, unknown>>;
  readonly runs: readonly TestRunInput[];
}

export interface GroupBatchItemOutcome {
  readonly runId: string;
  readonly childWorkflowId: string;
  readonly outcome: 'completed' | 'cancelled' | 'failed';
  readonly detail?: string;
}

export interface GroupBatchSummary {
  readonly batchId: string;
  readonly total: number;
  readonly completed: number;
  readonly cancelled: number;
  readonly failed: number;
  readonly items: readonly GroupBatchItemOutcome[];
}

export async function ExecuteGroupBatchWorkflow(input: GroupBatchInput): Promise<GroupBatchSummary> {
  const rawMax = input.maxConcurrentRuns ?? (input as { maxConcurrent?: number }).maxConcurrent;
  const concurrency = Math.max(1, Math.min(MAX_BATCH_PARALLELISM, Math.floor(rawMax || 1)));
  // Soldier activity routing target (dedicated per-workspace vs shared SOLDIER_QUEUE);
  // child `testRunWorkflow` executions start on CONTROL_QUEUE where workflows are registered.
  const _soldierQueue = input.dedicatedSoldier ? dedicatedSoldierQueue(input.workspaceId) : SOLDIER_QUEUE;
  void _soldierQueue;
  const results: GroupBatchItemOutcome[] = new Array(input.runs.length);
  let cursor = 0;

  async function workerSlot(): Promise<void> {
    while (cursor < input.runs.length) {
      const idx = cursor++;
      const rawRunInput = input.runs[idx]!;
      const dedicated = Boolean(input.dedicatedSoldier ?? rawRunInput.dedicatedSoldier ?? rawRunInput.job?.dedicatedSoldier);
      const runInput: TestRunInput = dedicated
        ? {
            ...rawRunInput,
            dedicatedSoldier: true,
            job: { ...rawRunInput.job, dedicatedSoldier: true },
          }
        : rawRunInput;
      const childWorkflowId = `batch:${input.batchId}:run:${runInput.runId}`;
      try {
        await CancellationScope.cancellable(async () => {
          const handle = await startChild<typeof testRunWorkflow>(WORKFLOW_TYPE, {
            workflowId: childWorkflowId,
            taskQueue: CONTROL_QUEUE,
            args: [runInput],
            parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
            workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
          });
          await handle.result();
        });
        results[idx] = { runId: runInput.runId, childWorkflowId, outcome: 'completed' };
      } catch (err) {
        if (isCancellation(err)) {
          results[idx] = { runId: runInput.runId, childWorkflowId, outcome: 'cancelled' };
          throw err;
        }
        results[idx] = {
          runId: runInput.runId,
          childWorkflowId,
          outcome: 'failed',
          detail: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
        };
      }
    }
  }

  const slotCount = Math.min(concurrency, input.runs.length);
  try {
    await Promise.all(Array.from({ length: slotCount }, () => workerSlot()));
  } catch (err) {
    if (!isCancellation(err)) throw err;
    for (let i = 0; i < input.runs.length; i++) {
      if (!results[i]) {
        const runInput = input.runs[i]!;
        results[i] = {
          runId: runInput.runId,
          childWorkflowId: `batch:${input.batchId}:run:${runInput.runId}`,
          outcome: 'cancelled',
        };
      }
    }
  }

  const finalized = results.filter((r): r is GroupBatchItemOutcome => r !== undefined);
  return {
    batchId: input.batchId,
    total: input.runs.length,
    completed: finalized.filter((r) => r.outcome === 'completed').length,
    cancelled: finalized.filter((r) => r.outcome === 'cancelled').length,
    failed: finalized.filter((r) => r.outcome === 'failed').length,
    items: finalized,
  };
}
